import { spawn } from "node:child_process";
import { parseJson, type GithubProxyOperation, type GithubRepoSlug } from "@orca-board/contract";
import { z } from "zod";
import type { GithubCliPort, GithubExecuteResult } from "./outbound-types.ts";

export interface CreateGithubCliAdapterOptions {
  readonly ghBin: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

const DEFAULT_GH_TIMEOUT_MS = 30_000;
const UnknownJsonSchema = z.unknown();
const GithubLabelsResponseSchema = z.array(z.object({ name: z.string() }));

interface GhInvocationSpec {
  readonly args: readonly string[];
  readonly stdinJson?: Record<string, unknown>;
  readonly rawTextOutput?: boolean;
}

interface GhExecCtx {
  readonly ghBin: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs: number;
}

function buildQuerySuffix(params: Readonly<Record<string, string | undefined>>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v.length > 0) qs.set(k, v);
  }
  const encoded = qs.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

function isSafeLabelName(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length === 0 || trimmed !== label) return false;
  if (trimmed === "." || trimmed === "..") return false;
  if (/[\\/?#]/u.test(trimmed)) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function buildGhReadSpec(
  repo: GithubRepoSlug,
  op: Extract<
    GithubProxyOperation,
    { readonly action: "repo_view" | "issue_list" | "issue_view" | "pr_list" | "pr_view" | "pr_checks" | "pr_diff" }
  >,
): GhInvocationSpec {
  switch (op.action) {
    case "repo_view":
      return { args: ["api", `repos/${repo}`] };
    case "issue_list":
      return {
        args: [
          "api",
          `repos/${repo}/issues${buildQuerySuffix({
            state: op.state,
            per_page: op.limit !== undefined ? String(op.limit) : undefined,
            labels: op.labels !== undefined ? op.labels.join(",") : undefined,
          })}`,
        ],
      };
    case "issue_view":
      return { args: ["api", `repos/${repo}/issues/${String(op.issueNumber)}`] };
    case "pr_list":
      return {
        args: [
          "api",
          `repos/${repo}/pulls${buildQuerySuffix({
            state: op.state !== undefined && op.state !== "merged" ? op.state : undefined,
            per_page: op.limit !== undefined ? String(op.limit) : undefined,
          })}`,
        ],
      };
    case "pr_view":
      return { args: ["api", `repos/${repo}/pulls/${String(op.prNumber)}`] };
    case "pr_checks":
      return { args: ["pr", "checks", String(op.prNumber), "--repo", repo, "--json", "name,state,bucket,link"] };
    case "pr_diff":
      return { args: ["pr", "diff", String(op.prNumber), "--repo", repo], rawTextOutput: true };
  }
}

function buildGhWriteSpec(
  repo: GithubRepoSlug,
  op: Extract<
    GithubProxyOperation,
    { readonly action: "issue_create" | "issue_comment" | "issue_edit" | "pr_create" | "pr_comment" | "pr_edit" | "pr_review" }
  >,
): GhInvocationSpec {
  switch (op.action) {
    case "issue_create":
      return {
        args: ["api", `repos/${repo}/issues`, "--method", "POST", "--input", "-"],
        stdinJson: { title: op.title, body: op.body, ...(op.labels !== undefined ? { labels: op.labels } : {}) },
      };
    case "issue_comment":
      return {
        args: ["api", `repos/${repo}/issues/${String(op.issueNumber)}/comments`, "--method", "POST", "--input", "-"],
        stdinJson: { body: op.body },
      };
    case "issue_edit":
      return {
        args: ["api", `repos/${repo}/issues/${String(op.issueNumber)}`, "--method", "PATCH", "--input", "-"],
        stdinJson: { ...(op.title !== undefined ? { title: op.title } : {}), ...(op.body !== undefined ? { body: op.body } : {}) },
      };
    case "pr_create":
      return {
        args: ["api", `repos/${repo}/pulls`, "--method", "POST", "--input", "-"],
        stdinJson: {
          title: op.title,
          body: op.body,
          head: op.head,
          ...(op.base !== undefined ? { base: op.base } : {}),
          ...(op.draft !== undefined ? { draft: op.draft } : {}),
        },
      };
    case "pr_comment":
      return {
        args: ["api", `repos/${repo}/issues/${String(op.prNumber)}/comments`, "--method", "POST", "--input", "-"],
        stdinJson: { body: op.body },
      };
    case "pr_edit":
      return {
        args: ["api", `repos/${repo}/pulls/${String(op.prNumber)}`, "--method", "PATCH", "--input", "-"],
        stdinJson: { ...(op.title !== undefined ? { title: op.title } : {}), ...(op.body !== undefined ? { body: op.body } : {}) },
      };
    case "pr_review":
      return {
        args: ["api", `repos/${repo}/pulls/${String(op.prNumber)}/reviews`, "--method", "POST", "--input", "-"],
        stdinJson: { event: op.event, body: op.body },
      };
  }
}

function buildGhSpec(repo: GithubRepoSlug, op: GithubProxyOperation): GhInvocationSpec {
  switch (op.action) {
    case "repo_view":
    case "issue_list":
    case "issue_view":
    case "pr_list":
    case "pr_view":
    case "pr_checks":
    case "pr_diff":
      return buildGhReadSpec(repo, op);
    case "issue_create":
    case "issue_comment":
    case "issue_edit":
    case "pr_create":
    case "pr_comment":
    case "pr_edit":
    case "pr_review":
      return buildGhWriteSpec(repo, op);
  }
}

function parseGhCloseResult(
  code: number | null,
  stdoutText: string,
  rawTextOutput: boolean,
): GithubExecuteResult {
  if (code !== 0) {
    // Fixed error code only — never forward raw stderr to callers.
    return { ok: false, reason: `gh_exit_${String(code ?? "signal")}` };
  }
  if (rawTextOutput) return { ok: true, data: stdoutText };
  if (stdoutText.length === 0) return { ok: true, data: null };
  try {
    return { ok: true, data: parseJson(stdoutText, UnknownJsonSchema) };
  } catch (err: unknown) {
    return { ok: false, reason: err instanceof SyntaxError ? "gh_invalid_json" : "gh_parse_error" };
  }
}

function runGhChild(ctx: GhExecCtx, spec: GhInvocationSpec): Promise<GithubExecuteResult> {
  return new Promise<GithubExecuteResult>((resolvePromise) => {
    let settled = false;
    const finish = (res: GithubExecuteResult): void => {
      if (!settled) {
        settled = true;
        resolvePromise(res);
      }
    };
    const child = spawn(ctx.ghBin, spec.args, {
      env: ctx.env,
      stdio: [spec.stdinJson !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ ok: false, reason: "gh_timeout" });
    }, ctx.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.resume();
    child.on("error", (err: unknown) => {
      clearTimeout(timer);
      const code = err instanceof Error && "code" in err && typeof err.code === "string" ? err.code : "spawn_error";
      finish({ ok: false, reason: `gh_${code}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish(
        parseGhCloseResult(
          code,
          Buffer.concat(stdoutChunks).toString("utf8").trim(),
          spec.rawTextOutput === true,
        ),
      );
    });
    if (spec.stdinJson !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => {
        // Ignore EPIPE; close handler reports status.
      });
      child.stdin.end(JSON.stringify(spec.stdinJson));
    }
  });
}

function mergeNextLabels(
  existing: readonly { readonly name: string }[],
  adds: readonly string[],
  removes: readonly string[],
): readonly string[] {
  const removeSet = new Set(removes.map((l) => l.toLowerCase()));
  const next: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (name: string): void => {
    const lower = name.toLowerCase();
    if (!seen.has(lower)) { seen.add(lower); next.push(name); }
  };
  for (const item of existing) {
    if (!removeSet.has(item.name.toLowerCase())) pushUnique(item.name);
  }
  for (const label of adds) pushUnique(label);
  return next;
}

async function applyLabelMutations(
  ctx: GhExecCtx,
  repo: GithubRepoSlug,
  issueNumber: number,
  addLabels: readonly string[] | undefined,
  removeLabels: readonly string[] | undefined,
): Promise<GithubExecuteResult | null> {
  const adds = addLabels ?? [];
  const removes = removeLabels ?? [];
  if (adds.length === 0 && removes.length === 0) return null;
  if (!adds.every(isSafeLabelName) || !removes.every(isSafeLabelName)) {
    return { ok: false, reason: "gh_invalid_label" };
  }
  const labelsEndpoint = `repos/${repo}/issues/${String(issueNumber)}/labels`;
  if (removes.length === 0) {
    const addRes = await runGhChild(ctx, {
      args: ["api", labelsEndpoint, "--method", "POST", "--input", "-"],
      stdinJson: { labels: adds },
    });
    return addRes.ok ? null : addRes;
  }
  const currentRes = await runGhChild(ctx, { args: ["api", labelsEndpoint] });
  if (!currentRes.ok) return currentRes;
  const parsed = GithubLabelsResponseSchema.safeParse(currentRes.data);
  if (!parsed.success) return { ok: false, reason: "gh_invalid_json" };
  const putRes = await runGhChild(ctx, {
    args: ["api", labelsEndpoint, "--method", "PUT", "--input", "-"],
    stdinJson: { labels: mergeNextLabels(parsed.data, adds, removes) },
  });
  return putRes.ok ? null : putRes;
}

async function executeGhOperation(
  ctx: GhExecCtx,
  repo: GithubRepoSlug,
  operation: GithubProxyOperation,
): Promise<GithubExecuteResult> {
  const isEdit = operation.action === "issue_edit" || operation.action === "pr_edit";
  const needsPrimary = !isEdit || operation.title !== undefined || operation.body !== undefined;
  let primary: GithubExecuteResult = { ok: true, data: null };
  if (needsPrimary) {
    primary = await runGhChild(ctx, buildGhSpec(repo, operation));
    if (!primary.ok) return primary;
  }
  if ((operation.action === "issue_view" || operation.action === "pr_view") && operation.includeComments === true) {
    const num = operation.action === "issue_view" ? operation.issueNumber : operation.prNumber;
    const commentsRes = await runGhChild(ctx, { args: ["api", `repos/${repo}/issues/${String(num)}/comments`] });
    return commentsRes.ok ? { ok: true, data: { item: primary.data, comments: commentsRes.data } } : commentsRes;
  }
  if (isEdit) {
    const num = operation.action === "issue_edit" ? operation.issueNumber : operation.prNumber;
    const labelErr = await applyLabelMutations(ctx, repo, num, operation.addLabels, operation.removeLabels);
    if (labelErr !== null) return labelErr;
  }
  return primary;
}

export function createGithubCliAdapter(options: CreateGithubCliAdapterOptions): GithubCliPort {
  const ctx: GhExecCtx = { ghBin: options.ghBin, env: options.env ?? process.env, timeoutMs: options.timeoutMs ?? DEFAULT_GH_TIMEOUT_MS };
  return { execute: ({ repo, operation }) => executeGhOperation(ctx, repo, operation) };
}

export function createGithubApiRunner(options: CreateGithubCliAdapterOptions): (args: readonly string[], stdinJson?: Record<string, unknown>) => Promise<GithubExecuteResult> {
  const ctx: GhExecCtx = { ghBin: options.ghBin, env: options.env ?? process.env, timeoutMs: options.timeoutMs ?? DEFAULT_GH_TIMEOUT_MS };
  return (args, stdinJson) => runGhChild(ctx, stdinJson !== undefined ? { args, stdinJson } : { args });
}
