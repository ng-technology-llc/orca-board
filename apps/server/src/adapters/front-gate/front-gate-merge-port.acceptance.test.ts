// #242 验收预写：4a③。只替最底层的 GitHub 调用 runApi，按工单逐类断言 FrontGateMergePort 的结果分类。
// 不认内部怎么写，只看：发了哪些请求（方法、路径、请求体）、最后落在哪一类。
import { GithubRepoSlugSchema, parseJson } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createFrontGateMergePort } from "./front-gate-merge-port.ts";

const REPO = GithubRepoSlugSchema.parse("acme/demo");
const PR_NUMBER = 7;
const EXPECTED_HEAD_SHA = "a".repeat(40);
const OTHER_HEAD_SHA = "b".repeat(40);
const MERGE_PATH_RE = /^\/?repos\/acme\/demo\/pulls\/7\/merge$/u;
const PULL_PATH_RE = /^\/?repos\/acme\/demo\/pulls\/7$/u;

interface RecordedCall {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

type FakeApiResponse =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: unknown;
    }
  | { readonly kind: "network_error"; readonly reason: string };

function httpResponse(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): FakeApiResponse {
  return { kind: "response", status, headers: { "content-type": "application/json; charset=utf-8", ...headers }, body };
}

function normalizeBody(body: unknown): unknown {
  return typeof body === "string" ? parseJson(body, z.unknown()) : body;
}

/**
 * 假的最底层 runApi：PUT .../merge 回 mergeResponse；GET pulls/{pr} 回 pullResponse；其余请求一律 404 并记下来。
 */
function createFakeRunApi(params: {
  readonly mergeResponse: FakeApiResponse;
  readonly pullResponse?: FakeApiResponse;
}) {
  const calls: RecordedCall[] = [];
  const runApi = (request: { readonly method: string; readonly path: string; readonly body?: unknown }): Promise<FakeApiResponse> => {
    calls.push({ method: request.method.toUpperCase(), path: request.path, body: normalizeBody(request.body) });
    if (request.method.toUpperCase() === "PUT" && MERGE_PATH_RE.test(request.path)) {
      return Promise.resolve(params.mergeResponse);
    }
    if (request.method.toUpperCase() === "GET" && PULL_PATH_RE.test(request.path) && params.pullResponse !== undefined) {
      return Promise.resolve(params.pullResponse);
    }
    return Promise.resolve(httpResponse(404, { message: "Not Found" }));
  };
  return { runApi, calls };
}

function pullState(fields: {
  readonly merged: boolean;
  readonly state: "open" | "closed";
  readonly mergeable: boolean | null;
  readonly mergeable_state: string;
  readonly headSha?: string;
}): FakeApiResponse {
  return httpResponse(200, {
    number: PR_NUMBER,
    state: fields.state,
    merged: fields.merged,
    mergeable: fields.mergeable,
    mergeable_state: fields.mergeable_state,
    head: { sha: fields.headSha ?? EXPECTED_HEAD_SHA, ref: "feat/x" },
    base: { sha: "c".repeat(40), ref: "main" },
  });
}

const NOT_ALLOWED_405 = httpResponse(405, {
  message: "Pull Request is not mergeable",
  documentation_url: "https://docs.github.com/rest/pulls/pulls#merge-a-pull-request",
  status: "405",
});

async function runMerge(params: { readonly mergeResponse: FakeApiResponse; readonly pullResponse?: FakeApiResponse }) {
  const fake = createFakeRunApi(params);
  const port = createFrontGateMergePort({ runApi: fake.runApi });
  const outcome = await port.rebaseMerge({ repo: REPO, prNumber: PR_NUMBER, expectedHeadSha: EXPECTED_HEAD_SHA });
  return { outcome, calls: fake.calls };
}

const ONLY_THE_MERGE_CALL: readonly RecordedCall[] = [
  { method: "PUT", path: "repos/acme/demo/pulls/7/merge", body: { merge_method: "rebase", sha: EXPECTED_HEAD_SHA } },
];
const MERGE_THEN_ONE_PULL_READ: readonly RecordedCall[] = [
  ...ONLY_THE_MERGE_CALL,
  { method: "GET", path: "repos/acme/demo/pulls/7" },
];

// 路径前导斜杠可有可无；GET 不看请求体（undefined / null 都行）。
function comparableCalls(calls: readonly RecordedCall[]): readonly RecordedCall[] {
  return calls.map((call) => {
    const path = call.path.replace(/^\//u, "");
    return call.method === "GET" ? { method: call.method, path } : { method: call.method, path, body: call.body };
  });
}

describe("#242 4a③ FrontGateMergePort 只调同步 PUT /pulls/{pr}/merge，请求体恒为 rebase + expectedHeadSha", () => {
  it("#242 4a③ 200 → 合成；只发一次 PUT .../merge，请求体恰为 { merge_method: 'rebase', sha: expectedHeadSha }", async () => {
    const res = await runMerge({
      mergeResponse: httpResponse(200, { sha: "d".repeat(40), merged: true, message: "Pull Request successfully merged" }),
    });
    expect(comparableCalls(res.calls)).toEqual(ONLY_THE_MERGE_CALL);
    expect(res.outcome).toMatchObject({ kind: "merged" });
  });
});

describe("#242 4a③ 409 → PR 头已变 → 冲突返工", () => {
  it("#242 4a③ 409（sha 跟 PR 头对不上）→ conflict_rework，不再发别的请求", async () => {
    const res = await runMerge({
      mergeResponse: httpResponse(409, { message: "Head branch was modified. Review and try the merge again." }),
    });
    expect(comparableCalls(res.calls)).toEqual(ONLY_THE_MERGE_CALL);
    expect(res.outcome).toMatchObject({ kind: "conflict_rework" });
  });
});

describe("#242 4a③ 405 → 立刻读一次 GET pulls/{pr} 再分类", () => {
  it("#242 4a③ 405 + 已合 → already_merged，带上 GET 读到的 PR 头交给调用方按头对不对判", async () => {
    const res = await runMerge({
      mergeResponse: NOT_ALLOWED_405,
      pullResponse: pullState({ merged: true, state: "closed", mergeable: null, mergeable_state: "unknown", headSha: OTHER_HEAD_SHA }),
    });
    expect(comparableCalls(res.calls)).toEqual(MERGE_THEN_ONE_PULL_READ);
    expect(res.outcome).toMatchObject({ kind: "already_merged", headSha: OTHER_HEAD_SHA });
  });

  it("#242 4a③ 405 + 已关（未合）→ hard_reject（已关先于冲突判断）", async () => {
    const res = await runMerge({
      mergeResponse: NOT_ALLOWED_405,
      pullResponse: pullState({ merged: false, state: "closed", mergeable: false, mergeable_state: "dirty" }),
    });
    expect(comparableCalls(res.calls)).toEqual(MERGE_THEN_ONE_PULL_READ);
    expect(res.outcome).toMatchObject({ kind: "hard_reject" });
  });

  it("#242 4a③ 必须：405 + mergeable_state 'dirty' → conflict_rework", async () => {
    const res = await runMerge({
      mergeResponse: NOT_ALLOWED_405,
      pullResponse: pullState({ merged: false, state: "open", mergeable: false, mergeable_state: "dirty" }),
    });
    expect(comparableCalls(res.calls)).toEqual(MERGE_THEN_ONE_PULL_READ);
    expect(res.outcome).toMatchObject({ kind: "conflict_rework" });
  });

  it("#242 4a③ 405 + mergeable_state 'dirty'（mergeable 还在算、为 null）→ conflict_rework", async () => {
    const res = await runMerge({
      mergeResponse: NOT_ALLOWED_405,
      pullResponse: pullState({ merged: false, state: "open", mergeable: null, mergeable_state: "dirty" }),
    });
    expect(comparableCalls(res.calls)).toEqual(MERGE_THEN_ONE_PULL_READ);
    expect(res.outcome).toMatchObject({ kind: "conflict_rework" });
  });

  it("#242 4a③ 405 + mergeable === false（mergeable_state 非 dirty）→ conflict_rework", async () => {
    const res = await runMerge({
      mergeResponse: NOT_ALLOWED_405,
      pullResponse: pullState({ merged: false, state: "open", mergeable: false, mergeable_state: "unknown" }),
    });
    expect(comparableCalls(res.calls)).toEqual(MERGE_THEN_ONE_PULL_READ);
    expect(res.outcome).toMatchObject({ kind: "conflict_rework" });
  });

  it("#242 4a③ 必须：405 + mergeable_state 'blocked'（分支保护）→ hard_reject", async () => {
    const res = await runMerge({
      mergeResponse: NOT_ALLOWED_405,
      pullResponse: pullState({ merged: false, state: "open", mergeable: true, mergeable_state: "blocked" }),
    });
    expect(comparableCalls(res.calls)).toEqual(MERGE_THEN_ONE_PULL_READ);
    expect(res.outcome).toMatchObject({ kind: "hard_reject" });
  });

  it("#242 4a③ 405 + mergeable_state 'behind' → hard_reject", async () => {
    const res = await runMerge({
      mergeResponse: NOT_ALLOWED_405,
      pullResponse: pullState({ merged: false, state: "open", mergeable: true, mergeable_state: "behind" }),
    });
    expect(comparableCalls(res.calls)).toEqual(MERGE_THEN_ONE_PULL_READ);
    expect(res.outcome).toMatchObject({ kind: "hard_reject" });
  });
});

describe("#242 4a③ 403、404、422 → 硬拒", () => {
  it.each([
    { status: 403, body: { message: "Resource not accessible by integration", documentation_url: "https://docs.github.com/rest" } },
    { status: 404, body: { message: "Not Found", documentation_url: "https://docs.github.com/rest" } },
    { status: 422, body: { message: "Validation Failed", errors: [{ resource: "PullRequest", code: "invalid" }] } },
  ])("#242 4a③ $status → hard_reject，只发一次 PUT .../merge", async ({ status, body }) => {
    const res = await runMerge({ mergeResponse: httpResponse(status, body) });
    expect(comparableCalls(res.calls)).toEqual(ONLY_THE_MERGE_CALL);
    expect(res.outcome).toMatchObject({ kind: "hard_reject" });
  });
});

describe("#242 4a③ 5xx、网络错误、二级限流 → 瞬时（交给调用方有界重试，自己不重试）", () => {
  it.each([500, 502, 503])("#242 4a③ %i → transient，只发一次 PUT .../merge", async (status) => {
    const res = await runMerge({ mergeResponse: httpResponse(status, { message: "Server Error" }) });
    expect(comparableCalls(res.calls)).toEqual(ONLY_THE_MERGE_CALL);
    expect(res.outcome).toMatchObject({ kind: "transient" });
  });

  it("#242 4a③ 网络错误 → transient，只发一次 PUT .../merge", async () => {
    const res = await runMerge({ mergeResponse: { kind: "network_error", reason: "connect_timeout" } });
    expect(comparableCalls(res.calls)).toEqual(ONLY_THE_MERGE_CALL);
    expect(res.outcome).toMatchObject({ kind: "transient" });
  });

  it.each([403, 429])("#242 4a③ 二级限流（%i + secondary rate limit + retry-after）→ transient", async (status) => {
    const res = await runMerge({
      mergeResponse: httpResponse(
        status,
        {
          message: "You have exceeded a secondary rate limit. Please wait a few minutes before you try again.",
          documentation_url: "https://docs.github.com/rest/overview/rate-limits-for-the-rest-api#about-secondary-rate-limits",
        },
        { "retry-after": "60", "x-ratelimit-remaining": "4821" },
      ),
    });
    expect(comparableCalls(res.calls)).toEqual(ONLY_THE_MERGE_CALL);
    expect(res.outcome).toMatchObject({ kind: "transient" });
  });
});
