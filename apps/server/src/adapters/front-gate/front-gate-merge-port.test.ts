import { GithubRepoSlugSchema } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import {
  createFrontGateMergePort,
  parseGhIncludeHttpResponse,
  type FrontGateMergeApiRequest,
  type FrontGateMergeApiResponse,
} from "./front-gate-merge-port.ts";

const REPO = GithubRepoSlugSchema.parse("acme/demo");
const HEAD_SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

function makePort(handler: (req: FrontGateMergeApiRequest) => FrontGateMergeApiResponse) {
  const calls: FrontGateMergeApiRequest[] = [];
  const port = createFrontGateMergePort({
    runApi: (req) => {
      calls.push(req);
      return Promise.resolve(handler(req));
    },
  });
  return { port, calls };
}

describe("FrontGateMergePort input and 200 validation", () => {
  it("rejects invalid prNumber or non-40-hex expectedHeadSha without invoking runApi", async () => {
    const { port, calls } = makePort(() => ({
      kind: "response", status: 200, headers: {}, body: { merged: true },
    }));
    const badPr = await port.rebaseMerge({ repo: REPO, prNumber: 0, expectedHeadSha: HEAD_SHA });
    const badSha = await port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: "short-sha" });
    expect(badPr).toMatchObject({ kind: "hard_reject", reason: "invalid_pr_number" });
    expect(badSha).toMatchObject({ kind: "hard_reject", reason: "invalid_expected_head_sha" });
    expect(calls).toEqual([]);
  });

  it("extracts mergedSha on 200 and rejects explicit merged=false on 200", async () => {
    const ok = makePort(() => ({
      kind: "response", status: 200, headers: {}, body: { merged: true, sha: OTHER_SHA },
    }));
    expect(await ok.port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA })).toEqual({
      kind: "merged", mergedSha: OTHER_SHA,
    });

    const notConfirmed = makePort(() => ({
      kind: "response", status: 200, headers: {}, body: { merged: false },
    }));
    expect(
      await notConfirmed.port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA }),
    ).toMatchObject({ kind: "hard_reject", reason: "merge_not_confirmed" });
  });
});

describe("FrontGateMergePort rate limits and 405 follow-up failures", () => {

  it("classifies 403 primary/secondary rate limits (header or message) and bare 429 as transient", async () => {
    const primaryLimit = makePort(() => ({
      kind: "response",
      status: 403,
      headers: { "X-RateLimit-Remaining": "0" },
      body: { message: "API rate limit exceeded" },
    }));
    expect(
      await primaryLimit.port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA }),
    ).toMatchObject({ kind: "transient", status: 403 });

    const secondaryMsgOnly = makePort(() => ({
      kind: "response",
      status: 403,
      headers: {},
      body: { message: "You have exceeded a secondary rate limit." },
    }));
    expect(
      await secondaryMsgOnly.port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA }),
    ).toMatchObject({ kind: "transient", status: 403 });

    const bare429 = makePort(() => ({
      kind: "response",
      status: 429,
      headers: { "Retry-After": "30" },
      body: {},
    }));
    expect(
      await bare429.port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA }),
    ).toMatchObject({ kind: "transient", status: 429, retryAfterSeconds: 30 });
  });

  it("handles 405 follow-up GET failures (network_error, 503, 403 rate limit, 404, malformed body)", async () => {
    const cases: ReadonlyArray<{
      readonly pullRes: FrontGateMergeApiResponse;
      readonly expectedKind: "transient" | "hard_reject";
    }> = [
      { pullRes: { kind: "network_error", reason: "socket_reset" }, expectedKind: "transient" },
      { pullRes: { kind: "response", status: 503, headers: {}, body: "unavailable" }, expectedKind: "transient" },
      {
        pullRes: { kind: "response", status: 403, headers: { "retry-after": "15" }, body: { message: "secondary rate limit" } },
        expectedKind: "transient",
      },
      { pullRes: { kind: "response", status: 404, headers: {}, body: { message: "Not Found" } }, expectedKind: "hard_reject" },
      { pullRes: { kind: "response", status: 200, headers: {}, body: { unexpected: true } }, expectedKind: "hard_reject" },
    ];
    for (const item of cases) {
      const { port, calls } = makePort((req) =>
        req.method === "PUT"
          ? { kind: "response", status: 405, headers: {}, body: { message: "Not mergeable" } }
          : item.pullRes,
      );
      const outcome = await port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA });
      expect(outcome.kind).toBe(item.expectedKind);
      expect(calls).toHaveLength(2);
    }
  });
});

describe("parseGhIncludeHttpResponse", () => {
  it("parses HTTP/2 JSON, skips HTTP/1.1 100 Continue, tolerates non-JSON 502 HTML, and returns null on non-HTTP output", () => {
    const ok200 = parseGhIncludeHttpResponse(
      'HTTP/2 200 OK\r\nContent-Type: application/json\r\nRetry-After: 5\r\n\r\n{"merged":true}\n',
    );
    expect(ok200).toEqual({
      kind: "response",
      status: 200,
      headers: { "content-type": "application/json", "retry-after": "5" },
      body: { merged: true },
    });

    const with100 = parseGhIncludeHttpResponse(
      'HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 405 Method Not Allowed\r\nContent-Type: application/json\r\n\r\n{"message":"not mergeable"}',
    );
    expect(with100).toEqual({
      kind: "response",
      status: 405,
      headers: { "content-type": "application/json" },
      body: { message: "not mergeable" },
    });

    const html502 = parseGhIncludeHttpResponse(
      "HTTP/2 502 Bad Gateway\ncontent-type: text/html\n\n<html>502</html>",
    );
    expect(html502).toEqual({
      kind: "response",
      status: 502,
      headers: { "content-type": "text/html" },
      body: "<html>502</html>",
    });

    expect(parseGhIncludeHttpResponse("gh: network unreachable")).toBeNull();
  });
});
