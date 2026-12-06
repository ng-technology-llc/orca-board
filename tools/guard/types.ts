import { spawn } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import { formatUnknownError } from "../check-shared.ts";

export { formatUnknownError };

export const DEFAULT_GITLEAKS_CONFIG_TOML = "[extend]\nuseDefault = true\n";
export const GITLEAKS_LEAK_EXIT_CODE = 2;
export const DEFAULT_GITLEAKS_TIMEOUT_MS = 20_000;
export const DEFAULT_GIT_GITLEAKS_TIMEOUT_MS = 60_000;
export const MAX_WRAPPER_DEPTH = 4;

const IGNORABLE_FS_CODES: ReadonlySet<string> = new Set([
  "ENOENT",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "ELOOP",
  "ENAMETOOLONG",
]);

export const ArgvSchema = z.array(z.string());

const GitleaksFindingSchema = z.object({
  RuleID: z.string().min(1),
  Description: z.string().optional(),
  StartLine: z.number().int().nonnegative().optional(),
  File: z.string().optional(),
  Commit: z.string().optional(),
  Match: z.string().optional(),
  Secret: z.string().optional(),
});

export const GitleaksReportSchema = z.array(GitleaksFindingSchema);
export type GitleaksFinding = z.infer<typeof GitleaksFindingSchema>;

export type GitleaksScanOutcome =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly findings: readonly GitleaksFinding[] }
  | { readonly kind: "missing_binary" }
  | { readonly kind: "error"; readonly message: string };

const GitShaSchema = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/i);

export const PrePushUpdateSchema = z.object({
  localRef: z.string().min(1),
  localSha: GitShaSchema,
  remoteRef: z.string().min(1),
  remoteSha: GitShaSchema,
});

export type PrePushUpdate = z.infer<typeof PrePushUpdateSchema>;

export interface ScanSourceLine {
  readonly location: string;
  readonly text: string;
}

export interface ScanVirtualFile {
  readonly relPath?: string;
  readonly locationPrefix: string;
  readonly lines: readonly ScanSourceLine[];
}

export type LinesScanResult =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly findings: readonly string[] }
  | { readonly kind: "missing_binary" }
  | { readonly kind: "error"; readonly message: string };

export function isZeroSha(sha: string): boolean {
  return /^0+$/.test(sha);
}

export function getErrorCode(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    return typeof err.code === "string" ? err.code : undefined;
  }
  return undefined;
}

export function isIgnorableFsProbeError(err: unknown): boolean {
  const code = getErrorCode(err);
  return code !== undefined && IGNORABLE_FS_CODES.has(code);
}

export function redactHomePrefix(filePath: string, homeDir: string): string {
  const home = homeDir.endsWith("/") ? homeDir.slice(0, -1) : homeDir;
  if (home.length === 0) return filePath;
  if (filePath === home) return "~";
  return filePath.startsWith(`${home}/`)
    ? `~/${filePath.slice(home.length + 1)}`
    : filePath;
}

export function resolvePrivateConfigPath(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): string {
  const fromEnv = env["ORCA_BOARD_PRIVATE_GITLEAKS"]?.trim();
  return fromEnv !== undefined && fromEnv.length > 0
    ? fromEnv
    : join(homeDir, ".config", "orca-board", "gitleaks-private.toml");
}

export function parsePrePushUpdates(stdinText: string): readonly PrePushUpdate[] {
  const updates: PrePushUpdate[] = [];
  for (const rawLine of stdinText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 4) {
      throw new Error(`pre-push 输入行格式无效（期望 4 列，实际 ${String(parts.length)} 列）`);
    }
    updates.push(
      PrePushUpdateSchema.parse({
        localRef: parts[0],
        localSha: parts[1],
        remoteRef: parts[2],
        remoteSha: parts[3],
      }),
    );
  }
  return updates;
}

export function captureCommand(
  bin: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
    child.on("error", (err: unknown) => {
      resolvePromise({ exitCode: 1, stdout: "", stderr: formatUnknownError(err) });
    });
    child.on("close", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

export function formatGitFailure(cmd: string, exitCode: number, stderr: string): string {
  const detail = stderr.trim().replace(/\r?\n/g, " | ").slice(0, 300);
  return detail.length > 0
    ? `${cmd} 执行失败（${detail}）`
    : `${cmd} 执行失败（退出码 ${String(exitCode)}）`;
}

export async function readStreamToBuffer(
  stream: NodeJS.ReadableStream,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
