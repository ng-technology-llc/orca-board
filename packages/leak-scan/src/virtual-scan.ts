import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { decodeBytesToScanLines } from "./binary-text.ts";
import { hasExecutableCommand } from "./fs-utils.ts";
import { spawnGitleaksProcess } from "./gitleaks-runner.ts";
import { buildScanPayload } from "./payload.ts";
import type {
  GitleaksScanOutcome,
  LeakCategory,
  LeakFinding,
  LeakScanResult,
  ScanSourceLine,
  ScanVirtualFile,
} from "./types.ts";
import {
  collectBatchResults,
  finalizeRedactedFindings,
  groupMaterializedFiles,
  partitionIntoBatches,
  type MappedFileMeta,
  type MaterializedFile,
  type PathMatchTracker,
} from "./virtual-scan-helpers.ts";

export interface ScanContentItem {
  readonly locationPrefix: string;
  readonly safeLocationPrefix?: string;
  readonly relPath?: string;
  readonly text?: string;
  readonly bytes?: Uint8Array;
  readonly lines?: readonly ScanSourceLine[];
}

async function scanSingleBatch(params: {
  readonly batchDir: string;
  readonly items: readonly MaterializedFile[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
  readonly tracker: PathMatchTracker;
  readonly findings: LeakFinding[];
}): Promise<LeakScanResult | null> {
  await mkdir(params.batchDir, { recursive: true, mode: 0o700 });
  const fileMap = new Map<string, MappedFileMeta>();

  for (const item of params.items) {
    const targetPath = resolve(params.batchDir, item.safeRel);
    if (!targetPath.startsWith(`${params.batchDir}${sep}`)) {
      return { kind: "error", message: `invalid virtual scan path: ${item.safeRel}` };
    }
    const payload = buildScanPayload(item.lines);
    await mkdir(dirname(targetPath), { recursive: true, mode: 0o700 });
    await writeFile(targetPath, payload.buffer, { mode: 0o600 });
    fileMap.set(item.safeRel, {
      ...(item.originalRelPath !== undefined ? { originalRelPath: item.originalRelPath } : {}),
      safePathLocation: item.safePathLocation,
      locateMeta: payload.locateMeta,
    });
  }

  const common = {
    subcommand: "dir" as const,
    targetDir: params.batchDir,
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  };
  const tasks: Array<
    Promise<{ readonly category: LeakCategory; readonly outcome: GitleaksScanOutcome }>
  > = [
    spawnGitleaksProcess({
      ...common,
      mode: "default",
      ...(params.defaultConfigPath !== undefined ? { configPath: params.defaultConfigPath } : {}),
    }).then((outcome) => ({ category: "secret" as const, outcome })),
  ];
  if (params.privateConfigPath !== undefined) {
    tasks.push(
      spawnGitleaksProcess({
        ...common,
        mode: "private",
        configPath: params.privateConfigPath,
      }).then((outcome) => ({ category: "private_word" as const, outcome })),
    );
  }
  return collectBatchResults(await Promise.all(tasks), fileMap, params.tracker, params.findings);
}

async function probeEmptyScanDir(params: {
  readonly scanRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LeakScanResult> {
  const probeDir = join(params.scanRoot, "empty");
  await mkdir(probeDir, { recursive: true, mode: 0o700 });
  const probe = await spawnGitleaksProcess({
    subcommand: "dir",
    targetDir: probeDir,
    mode: "default",
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.defaultConfigPath !== undefined ? { configPath: params.defaultConfigPath } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  });
  if (probe.kind === "missing_binary") return { kind: "missing_binary" };
  if (probe.kind === "error") return { kind: "error", category: "secret", message: probe.message };
  return { kind: "clean" };
}

export async function scanVirtualFiles(params: {
  readonly files: readonly ScanVirtualFile[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LeakScanResult> {
  if (!(await hasExecutableCommand(params.gitleaksBin, params.env))) {
    return { kind: "missing_binary" };
  }
  const scanRoot = await mkdtemp(join(tmpdir(), "orca-gl-scan-"));
  await chmod(scanRoot, 0o700);
  const sharedOpts = {
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.defaultConfigPath !== undefined ? { defaultConfigPath: params.defaultConfigPath } : {}),
    ...(params.privateConfigPath !== undefined ? { privateConfigPath: params.privateConfigPath } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  };

  try {
    const tracker: PathMatchTracker = {
      pathTokenBySafeLocation: new Map(),
      hitRelPaths: new Map(),
    };
    const allFiles = groupMaterializedFiles(params.files, tracker);
    if (allFiles.length === 0) {
      return await probeEmptyScanDir({ scanRoot, ...sharedOpts });
    }
    const batches = partitionIntoBatches(allFiles);
    const rawFindings: LeakFinding[] = [];
    for (const [batchIdx, batch] of batches.entries()) {
      const failure = await scanSingleBatch({
        batchDir: join(scanRoot, `b${String(batchIdx)}`),
        items: batch.items,
        ...sharedOpts,
        tracker,
        findings: rawFindings,
      });
      if (failure !== null) return failure;
    }
    const redacted = finalizeRedactedFindings(rawFindings, tracker.hitRelPaths);
    return redacted.length > 0 ? { kind: "leaks", findings: redacted } : { kind: "clean" };
  } finally {
    await rm(scanRoot, { recursive: true, force: true });
  }
}

function contentItemToVirtualFile(item: ScanContentItem): ScanVirtualFile {
  const lines: ScanSourceLine[] = [];
  if (item.lines !== undefined) {
    lines.push(...item.lines);
  }
  if (item.text !== undefined && item.text.length > 0) {
    const trimmed = item.text.endsWith("\n") ? item.text.slice(0, -1) : item.text;
    for (const [idx, text] of trimmed.split("\n").entries()) {
      lines.push({ location: `${item.locationPrefix} line ${String(idx + 1)}`, text });
    }
  }
  if (item.bytes !== undefined && item.bytes.length > 0) {
    lines.push(...decodeBytesToScanLines(item.bytes, item.locationPrefix));
  }
  return {
    ...(item.relPath !== undefined ? { relPath: item.relPath } : {}),
    locationPrefix: item.locationPrefix,
    ...(item.safeLocationPrefix !== undefined
      ? { safeLocationPrefix: item.safeLocationPrefix }
      : {}),
    lines,
  };
}

/**
 * High-level scan entry: accepts arbitrary text, raw bytes (UTF-8/UTF-16/binary),
 * or pre-split lines with optional file paths, and returns redacted category + location findings.
 */
export function scanContentItems(params: {
  readonly items: readonly ScanContentItem[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LeakScanResult> {
  return scanVirtualFiles({
    files: params.items.map(contentItemToVirtualFile),
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.defaultConfigPath !== undefined ? { defaultConfigPath: params.defaultConfigPath } : {}),
    ...(params.privateConfigPath !== undefined ? { privateConfigPath: params.privateConfigPath } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  });
}

export function scanLines(params: {
  readonly lines: readonly ScanSourceLine[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LeakScanResult> {
  return scanVirtualFiles({
    files: params.lines.length > 0 ? [{ locationPrefix: "text", lines: params.lines }] : [],
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.defaultConfigPath !== undefined ? { defaultConfigPath: params.defaultConfigPath } : {}),
    ...(params.privateConfigPath !== undefined ? { privateConfigPath: params.privateConfigPath } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  });
}
