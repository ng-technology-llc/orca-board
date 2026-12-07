import { spawn } from "node:child_process";
import {
  DEFAULT_GIT_GITLEAKS_TIMEOUT_MS,
  PrePushUpdateSchema,
  formatUnknownError,
  isIgnorableFsProbeError,
  isZeroSha,
  parsePrePushUpdates,
  resolvePrivateConfigPath,
  type GitleaksFinding,
  type GitleaksScanOutcome,
  type PrePushUpdate,
  type ScanSourceLine,
} from "@orca-board/leak-scan";
import { z } from "zod";

export {
  DEFAULT_GIT_GITLEAKS_TIMEOUT_MS,
  PrePushUpdateSchema,
  formatUnknownError,
  isIgnorableFsProbeError,
  isZeroSha,
  parsePrePushUpdates,
  resolvePrivateConfigPath,
  type GitleaksFinding,
  type GitleaksScanOutcome,
  type PrePushUpdate,
  type ScanSourceLine,
};

export const MAX_WRAPPER_DEPTH = 4;
export const ArgvSchema = z.array(z.string());

export type LinesScanResult =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly findings: readonly string[] }
  | { readonly kind: "missing_binary" }
  | { readonly kind: "error"; readonly message: string };

export function redactHomePrefix(filePath: string, homeDir: string): string {
  const home = homeDir.endsWith("/") ? homeDir.slice(0, -1) : homeDir;
  if (home.length === 0) return filePath;
  if (filePath === home) return "~";
  return filePath.startsWith(`${home}/`)
    ? `~/${filePath.slice(home.length + 1)}`
    : filePath;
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

export async function readStreamToBuffer(
  stream: NodeJS.ReadableStream,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
