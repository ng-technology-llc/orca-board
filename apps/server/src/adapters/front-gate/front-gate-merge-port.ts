import { spawn } from "node:child_process";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import type {
  FrontGateMergeApiRequest,
  FrontGateMergeApiResponse,
  FrontGateMergeApiRunner,
  FrontGateMergePort,
  RebaseMergeInput,
  RebaseMergeOutcome,
} from "./outbound-types.ts";

export type { FrontGateMergeApiRequest, FrontGateMergeApiResponse, FrontGateMergePort };

export type CreateFrontGateMergePortOptions =
  | { readonly runApi: FrontGateMergeApiRunner }
  | {
      readonly runApi?: undefined;
      readonly ghBin: string;
      readonly env?: Readonly<Record<string, string | undefined>>;
      readonly timeoutMs?: number;
    };

const DEFAULT_MERGE_TIMEOUT_MS = 30_000;
const MAX_STDERR_BYTES = 4_096;
const GIT_FULL_SHA_RE = /^[0-9a-f]{40}$/iu;
const RATE_LIMIT_MESSAGE_RE = /secondary rate limit|abuse detection|rate limit exceeded/iu;
const GH_CLIENT_ERROR_STDERR_RE =
  /gh auth login|not logged into any github|authentication required|unknown flag|unknown command/iu;
const PERMANENT_SPAWN_ERROR_CODES: ReadonlySet<string> = new Set([
  "ENOENT", "EACCES", "EPERM", "ENOEXEC", "EISDIR", "ENOTDIR", "ELOOP", "EINVAL",
]);
const HTTP_STATUS_LINE_RE = /^HTTP\/\S+\s+(\d{3})\b/u;
const HEADER_BODY_SPLIT_RE = /\r?\n\r?\n/u;
const UnknownJsonSchema = z.unknown();
const MergeConfirmedBodySchema = z.object({ sha: z.string().trim().min(1), merged: z.literal(true) });
const MergeRejectedBodySchema = z.object({ merged: z.literal(false) });
const ErrorMessageBodySchema = z.object({ message: z.string() });
const PullAfter405Schema = z.object({
  merged: z.boolean(),
  state: z.string(),
  mergeable: z.boolean().nullable().optional(),
  mergeable_state: z.string().optional(),
  head: z.object({ sha: z.string().min(1) }),
});

function lookupHeader(headers: Readonly<Record<string, string>>, lowerName: string): string | undefined {
  if (lowerName in headers) return headers[lowerName];
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lowerName) return v;
  }
  return undefined;
}

function parseRetryAfterSeconds(headers: Readonly<Record<string, string>>): number | null {
  const raw = lookupHeader(headers, "retry-after")?.trim();
  if (raw === undefined || !/^\d+$/u.test(raw)) return null;
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function isRateLimitResponse(status: number, headers: Readonly<Record<string, string>>, body: unknown): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  const retryAfter = lookupHeader(headers, "retry-after");
  if (retryAfter !== undefined && retryAfter.trim().length > 0) return true;
  if (lookupHeader(headers, "x-ratelimit-remaining")?.trim() === "0") return true;
  const parsed = ErrorMessageBodySchema.safeParse(body);
  return parsed.success && RATE_LIMIT_MESSAGE_RE.test(parsed.data.message);
}

function classifyNonHttpOrRateLimit(res: FrontGateMergeApiResponse): RebaseMergeOutcome | null {
  if (res.kind === "client_error") return { kind: "hard_reject", reason: res.reason, status: null };
  if (res.kind === "network_error") {
    return { kind: "transient", reason: res.reason, status: null, retryAfterSeconds: null };
  }
  if (res.status >= 500 && res.status <= 599) {
    return {
      kind: "transient", reason: `github_http_${String(res.status)}`,
      status: res.status, retryAfterSeconds: parseRetryAfterSeconds(res.headers),
    };
  }
  if (isRateLimitResponse(res.status, res.headers, res.body)) {
    return {
      kind: "transient", reason: "github_rate_limited",
      status: res.status, retryAfterSeconds: parseRetryAfterSeconds(res.headers),
    };
  }
  return null;
}

function classifyPullAfter405(pullRes: FrontGateMergeApiResponse): RebaseMergeOutcome {
  const early = classifyNonHttpOrRateLimit(pullRes);
  if (early !== null) return early;
  if (pullRes.kind !== "response" || pullRes.status !== 200) {
    const status = pullRes.kind === "response" ? pullRes.status : null;
    return { kind: "hard_reject", reason: `pull_read_http_${String(status ?? "unknown")}`, status };
  }
  const parsed = PullAfter405Schema.safeParse(pullRes.body);
  if (!parsed.success) return { kind: "hard_reject", reason: "invalid_pull_response", status: 200 };
  const pr = parsed.data;
  if (pr.merged) return { kind: "already_merged", headSha: pr.head.sha };
  if (pr.state !== "open") return { kind: "hard_reject", reason: `pull_state_${pr.state}`, status: 405 };
  if (pr.mergeable === false || pr.mergeable_state === "dirty") {
    return { kind: "conflict_rework", reason: "merge_conflict", status: 405 };
  }
  const stateLabel = pr.mergeable_state !== undefined && pr.mergeable_state.length > 0
    ? `merge_blocked_${pr.mergeable_state}`
    : "merge_not_allowed";
  return { kind: "hard_reject", reason: stateLabel, status: 405 };
}

function parseHeaderLines(lines: readonly string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key.length > 0) headers[key] = val;
  }
  return headers;
}

function decodeBodyPayload(rawBody: string): unknown {
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) return null;
  try {
    return parseJson(trimmed, UnknownJsonSchema);
  } catch (err: unknown) {
    return err instanceof Error ? trimmed : trimmed;
  }
}

export function parseGhIncludeHttpResponse(
  stdoutText: string,
): Extract<FrontGateMergeApiResponse, { readonly kind: "response" }> | null {
  let cursor = stdoutText;
  while (cursor.length > 0) {
    const splitMatch = HEADER_BODY_SPLIT_RE.exec(cursor);
    const headerBlock = splitMatch === null ? cursor : cursor.slice(0, splitMatch.index);
    const rest = splitMatch === null ? "" : cursor.slice(splitMatch.index + splitMatch[0].length);
    const headerLines = headerBlock.split(/\r?\n/u);
    const statusMatch = HTTP_STATUS_LINE_RE.exec(headerLines[0] ?? "");
    if (statusMatch?.[1] === undefined) return null;
    const status = Number(statusMatch[1]);
    if (status >= 100 && status < 200 && HTTP_STATUS_LINE_RE.test(rest)) {
      cursor = rest;
      continue;
    }
    return {
      kind: "response", status,
      headers: parseHeaderLines(headerLines.slice(1)),
      body: decodeBodyPayload(rest),
    };
  }
  return null;
}

function serializeRequestBody(body: unknown): string | null {
  if (body === undefined) return null;
  return typeof body === "string" ? body : JSON.stringify(body);
}

function classifyGhCloseWithoutHttp(exitCode: number | null, stderrText: string): FrontGateMergeApiResponse {
  if (exitCode === 4 || GH_CLIENT_ERROR_STDERR_RE.test(stderrText)) {
    return { kind: "client_error", reason: exitCode === 4 ? "gh_auth_required" : "gh_client_error" };
  }
  if (exitCode === 2) return { kind: "client_error", reason: "gh_cli_usage_error" };
  return { kind: "network_error", reason: `gh_exit_${String(exitCode ?? "signal")}` };
}

function classifyGhSpawnError(err: unknown): FrontGateMergeApiResponse {
  const errCode = err instanceof Error && "code" in err && typeof err.code === "string"
    ? err.code
    : "spawn_error";
  return PERMANENT_SPAWN_ERROR_CODES.has(errCode)
    ? { kind: "client_error", reason: `gh_${errCode}` }
    : { kind: "network_error", reason: `gh_${errCode}` };
}

export function createGhMergeApiRunner(options: {
  readonly ghBin: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
}): FrontGateMergeApiRunner {
  return (request: FrontGateMergeApiRequest): Promise<FrontGateMergeApiResponse> =>
    new Promise<FrontGateMergeApiResponse>((resolve) => {
      const payload = serializeRequestBody(request.body);
      const endpoint = request.path.replace(/^\/+/u, "");
      const args = [
        "api", endpoint, "--method", request.method, "--include",
        ...(payload !== null ? ["--input", "-"] : []),
      ];
      const proc = spawn(options.ghBin, args, {
        env: options.env,
        stdio: [payload !== null ? "pipe" : "ignore", "pipe", "pipe"],
      });
      let done = false;
      const settle = (value: FrontGateMergeApiResponse): void => {
        if (done) return;
        done = true;
        resolve(value);
      };
      const chunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let errBytes = 0;
      const timer = setTimeout(() => {
        proc.kill("SIGKILL");
        settle({ kind: "network_error", reason: "gh_timeout" });
      }, options.timeoutMs);
      proc.stdout?.on("data", (buf: Buffer) => chunks.push(buf));
      proc.stderr?.on("data", (buf: Buffer) => {
        if (errBytes < MAX_STDERR_BYTES) { errChunks.push(buf); errBytes += buf.length; }
      });
      proc.once("error", (err: unknown) => { clearTimeout(timer); settle(classifyGhSpawnError(err)); });
      proc.once("close", (exitCode) => {
        clearTimeout(timer);
        const parsed = parseGhIncludeHttpResponse(Buffer.concat(chunks).toString("utf8"));
        settle(parsed ?? classifyGhCloseWithoutHttp(exitCode, Buffer.concat(errChunks).toString("utf8")));
      });
      if (payload !== null && proc.stdin !== null) {
        proc.stdin.on("error", () => undefined);
        proc.stdin.end(payload);
      }
    });
}

function classifyMerge200Body(body: unknown): RebaseMergeOutcome {
  if (MergeRejectedBodySchema.safeParse(body).success) {
    return { kind: "hard_reject", reason: "merge_not_confirmed", status: 200 };
  }
  const confirmed = MergeConfirmedBodySchema.safeParse(body);
  if (confirmed.success) return { kind: "merged", mergedSha: confirmed.data.sha };
  return { kind: "transient", reason: "invalid_merge_response", status: 200, retryAfterSeconds: null };
}

async function executeRebaseMerge(
  runApi: FrontGateMergeApiRunner,
  params: RebaseMergeInput,
): Promise<RebaseMergeOutcome> {
  if (!Number.isSafeInteger(params.prNumber) || params.prNumber <= 0) {
    return { kind: "hard_reject", reason: "invalid_pr_number", status: null };
  }
  if (!GIT_FULL_SHA_RE.test(params.expectedHeadSha)) {
    return { kind: "hard_reject", reason: "invalid_expected_head_sha", status: null };
  }
  const pullPath = `repos/${params.repo}/pulls/${String(params.prNumber)}`;
  const mergeRes = await runApi({
    method: "PUT",
    path: `${pullPath}/merge`,
    body: { merge_method: "rebase", sha: params.expectedHeadSha },
  });
  const early = classifyNonHttpOrRateLimit(mergeRes);
  if (early !== null) return early;
  if (mergeRes.kind !== "response") {
    return { kind: "transient", reason: mergeRes.reason, status: null, retryAfterSeconds: null };
  }
  if (mergeRes.status === 200) return classifyMerge200Body(mergeRes.body);
  if (mergeRes.status === 409) return { kind: "conflict_rework", reason: "head_sha_mismatch", status: 409 };
  if (mergeRes.status === 405) return classifyPullAfter405(await runApi({ method: "GET", path: pullPath }));
  return { kind: "hard_reject", reason: `github_http_${String(mergeRes.status)}`, status: mergeRes.status };
}

export function createFrontGateMergePort(options: CreateFrontGateMergePortOptions): FrontGateMergePort {
  const runApi: FrontGateMergeApiRunner =
    options.runApi ??
    createGhMergeApiRunner({
      ghBin: options.ghBin,
      env: options.env ?? process.env,
      timeoutMs: options.timeoutMs ?? DEFAULT_MERGE_TIMEOUT_MS,
    });
  return { rebaseMerge: (params) => executeRebaseMerge(runApi, params) };
}
