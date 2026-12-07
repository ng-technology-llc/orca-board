import { createHash } from "node:crypto";
import { z } from "zod";

export const DEFAULT_GITLEAKS_CONFIG_TOML = "[extend]\nuseDefault = true\n";
export const GITLEAKS_LEAK_EXIT_CODE = 2;
export const DEFAULT_GITLEAKS_TIMEOUT_MS = 20_000;
export const DEFAULT_GIT_GITLEAKS_TIMEOUT_MS = 60_000;
export const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 30_000;

const IGNORABLE_FS_CODES: ReadonlySet<string> = new Set([
  "ENOENT",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "ELOOP",
  "ENAMETOOLONG",
]);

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
  readonly isPath?: boolean;
}

export interface ScanVirtualFile {
  readonly relPath?: string;
  readonly locationPrefix: string;
  readonly safeLocationPrefix?: string;
  readonly lines: readonly ScanSourceLine[];
}

export type LeakCategory = "secret" | "private_word";

export interface LeakFinding {
  readonly category: LeakCategory;
  readonly ruleId: string;
  readonly description?: string;
  readonly location: string;
  readonly isPathMatch: boolean;
}

export type LeakScanResult =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly findings: readonly LeakFinding[] }
  | { readonly kind: "missing_binary" }
  | {
      readonly kind: "error";
      readonly category?: LeakCategory;
      readonly message: string;
    };

export function shortContentHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

export function formatPathToken(relPath: string): string {
  return `path[sha256:${shortContentHash(relPath)}]`;
}

export function formatRefToken(refName: string): string {
  return `ref[sha256:${shortContentHash(refName)}]`;
}

export function compareCodeUnitOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function formatUnknownError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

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

export function parsePrePushUpdates(stdinText: string): readonly PrePushUpdate[] {
  const updates: PrePushUpdate[] = [];
  for (const rawLine of stdinText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const parts = line.split(/\s+/);
    if (parts.length !== 4) {
      throw new Error(
        `Invalid pre-push input line (expected 4 columns, got ${String(parts.length)})`,
      );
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
