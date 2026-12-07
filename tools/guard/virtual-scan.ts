import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { hasExecutableCommand } from "./fs-binary.ts";
import { spawnGitleaksProcess } from "./gitleaks-runner.ts";
import { BLOCK_SEPARATOR_LINES, buildScanPayload } from "./payload.ts";
import type {
  GitleaksFinding,
  GitleaksScanOutcome,
  LinesScanResult,
  ScanSourceLine,
  ScanVirtualFile,
} from "./types.ts";

interface MaterializedFile {
  readonly safeRel: string;
  readonly locationPrefix: string;
  readonly lines: ScanSourceLine[];
}

interface ScanBatch {
  readonly usedPaths: Set<string>;
  readonly items: MaterializedFile[];
}

interface MappedFileMeta {
  readonly locationPrefix: string;
  readonly locate: (line: number | undefined) => string;
}

function toSafeRelPath(relPath: string): string {
  const parts = relPath.split(/[/\\]+/).filter((p) => p.length > 0 && p !== "." && p !== "..");
  return parts.length > 0 ? parts.join("/") : "__unnamed__";
}

function isGitleaksControlRelPath(safeRel: string): boolean {
  const base = safeRel.split("/").at(-1);
  return safeRel === ".gitleaksignore" || safeRel === ".gitleaks.toml" || base === ".gitleaksignore";
}

function hasPathConflict(existing: ReadonlySet<string>, candidate: string): boolean {
  if (existing.has(candidate)) return true;
  for (const p of existing) {
    if (candidate.startsWith(`${p}/`) || p.startsWith(`${candidate}/`)) return true;
  }
  return false;
}

function appendGroupedLines(
  existing: MaterializedFile,
  incoming: readonly ScanSourceLine[],
): void {
  if (incoming.length === 0) return;
  if (existing.lines.length > 0) {
    for (let k = 0; k < BLOCK_SEPARATOR_LINES; k += 1) {
      existing.lines.push({ location: "位置未知", text: "" });
    }
  }
  existing.lines.push(...incoming);
}

function groupMaterializedFiles(files: readonly ScanVirtualFile[]): readonly MaterializedFile[] {
  const groupedByRel = new Map<string, MaterializedFile>();
  const metaFiles: MaterializedFile[] = [];
  const pathMetaLines: ScanSourceLine[] = [];

  for (const entry of files) {
    if (entry.relPath !== undefined) {
      pathMetaLines.push({ location: `${entry.locationPrefix}（文件名）`, text: entry.relPath });
    }
    const rawSafeRel = entry.relPath !== undefined ? toSafeRelPath(entry.relPath) : null;
    if (rawSafeRel === null || isGitleaksControlRelPath(rawSafeRel)) {
      metaFiles.push({
        safeRel: `__orca_meta__/m-${String(metaFiles.length)}.txt`,
        locationPrefix: entry.locationPrefix,
        lines: [...entry.lines],
      });
      continue;
    }
    const existing = groupedByRel.get(rawSafeRel);
    if (existing === undefined) {
      groupedByRel.set(rawSafeRel, {
        safeRel: rawSafeRel,
        locationPrefix: entry.locationPrefix,
        lines: [...entry.lines],
      });
    } else {
      appendGroupedLines(existing, entry.lines);
    }
  }

  if (pathMetaLines.length > 0) {
    metaFiles.push({
      safeRel: `__orca_meta__/paths-${String(metaFiles.length)}.txt`,
      locationPrefix: "文件路径清单",
      lines: pathMetaLines,
    });
  }
  return [...groupedByRel.values(), ...metaFiles];
}

function partitionIntoBatches(allFiles: readonly MaterializedFile[]): readonly ScanBatch[] {
  const batches: ScanBatch[] = [];
  for (const file of allFiles) {
    let targetBatch = batches.find((b) => !hasPathConflict(b.usedPaths, file.safeRel));
    if (targetBatch === undefined) {
      targetBatch = { usedPaths: new Set<string>(), items: [] };
      batches.push(targetBatch);
    }
    targetBatch.usedPaths.add(file.safeRel);
    targetBatch.items.push(file);
  }
  return batches;
}

function formatBatchFinding(
  source: string,
  finding: GitleaksFinding,
  fileMap: ReadonlyMap<string, MappedFileMeta>,
): string {
  const trimmedDesc = finding.Description?.trim() ?? "";
  const desc = trimmedDesc.length > 0 ? `（${trimmedDesc}）` : "";
  const normFile = finding.File !== undefined ? finding.File.replace(/^\.\//, "") : undefined;
  const mapped = normFile !== undefined ? fileMap.get(normFile) : undefined;
  const loc =
    mapped !== undefined
      ? finding.StartLine !== undefined && finding.StartLine > 0
        ? mapped.locate(finding.StartLine)
        : `${mapped.locationPrefix}（路径命中）`
      : "位置未知";
  return `- [${source}] 规则 ${finding.RuleID}${desc}，位置：${loc}（匹配内容已打码）`;
}

function collectBatchResults(
  results: ReadonlyArray<{ readonly source: string; readonly outcome: GitleaksScanOutcome }>,
  fileMap: ReadonlyMap<string, MappedFileMeta>,
  seen: Set<string>,
  findings: string[],
): LinesScanResult | null {
  for (const { source, outcome } of results) {
    if (outcome.kind === "clean") continue;
    if (outcome.kind === "missing_binary") return { kind: "missing_binary" };
    if (outcome.kind === "error") {
      return { kind: "error", message: `${source}扫描失败（${outcome.message}）` };
    }
    for (const finding of outcome.findings) {
      const line = formatBatchFinding(source, finding, fileMap);
      if (!seen.has(line)) {
        seen.add(line);
        findings.push(line);
      }
    }
  }
  return null;
}

async function scanSingleBatch(params: {
  readonly batchDir: string;
  readonly items: readonly MaterializedFile[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
  readonly seen: Set<string>;
  readonly findings: string[];
}): Promise<LinesScanResult | null> {
  await mkdir(params.batchDir, { recursive: true });
  const fileMap = new Map<string, MappedFileMeta>();

  for (const item of params.items) {
    const targetPath = resolve(params.batchDir, item.safeRel);
    if (!targetPath.startsWith(`${params.batchDir}${sep}`)) {
      return { kind: "error", message: `非法扫描路径：${item.safeRel}` };
    }
    const payload = buildScanPayload(item.lines);
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, payload.buffer);
    fileMap.set(item.safeRel, { locationPrefix: item.locationPrefix, locate: payload.locate });
  }

  const common = {
    subcommand: "dir" as const,
    targetDir: params.batchDir,
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  };
  const tasks: Array<Promise<{ readonly source: string; readonly outcome: GitleaksScanOutcome }>> = [
    spawnGitleaksProcess({
      ...common,
      mode: "default",
      ...(params.defaultConfigPath !== undefined ? { configPath: params.defaultConfigPath } : {}),
    }).then((outcome) => ({ source: "默认密钥规则", outcome })),
  ];
  if (params.privateConfigPath !== undefined) {
    tasks.push(
      spawnGitleaksProcess({ ...common, mode: "private", configPath: params.privateConfigPath }).then(
        (outcome) => ({ source: "本机私人词规则", outcome }),
      ),
    );
  }
  return collectBatchResults(await Promise.all(tasks), fileMap, params.seen, params.findings);
}

async function probeEmptyScanDir(params: {
  readonly scanRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  const probeDir = join(params.scanRoot, "empty");
  await mkdir(probeDir, { recursive: true });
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
  if (probe.kind === "error") return { kind: "error", message: probe.message };
  return { kind: "clean" };
}

/**
 * 统一通过受控临时批次目录 + `gitleaks dir .` 扫描一批虚拟文件。
 */
export async function scanVirtualFilesWithGitleaks(params: {
  readonly files: readonly ScanVirtualFile[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  if (!(await hasExecutableCommand(params.gitleaksBin, params.env))) {
    return { kind: "missing_binary" };
  }
  const scanRoot = await mkdtemp(join(tmpdir(), "orca-gl-scan-"));
  const sharedOpts = {
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.defaultConfigPath !== undefined ? { defaultConfigPath: params.defaultConfigPath } : {}),
    ...(params.privateConfigPath !== undefined ? { privateConfigPath: params.privateConfigPath } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  };

  try {
    const allFiles = groupMaterializedFiles(params.files);
    if (allFiles.length === 0) {
      return await probeEmptyScanDir({ scanRoot, ...sharedOpts });
    }
    const batches = partitionIntoBatches(allFiles);
    const findings: string[] = [];
    const seen = new Set<string>();
    for (const [batchIdx, batch] of batches.entries()) {
      const failure = await scanSingleBatch({
        batchDir: join(scanRoot, `b${String(batchIdx)}`),
        items: batch.items,
        ...sharedOpts,
        seen,
        findings,
      });
      if (failure !== null) return failure;
    }
    return findings.length > 0 ? { kind: "leaks", findings } : { kind: "clean" };
  } finally {
    await rm(scanRoot, { recursive: true, force: true });
  }
}

export function scanLinesWithGitleaks(params: {
  readonly lines: readonly ScanSourceLine[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath?: string;
  readonly timeoutMs?: number;
}): Promise<LinesScanResult> {
  return scanVirtualFilesWithGitleaks({
    files: params.lines.length > 0 ? [{ locationPrefix: "文本", lines: params.lines }] : [],
    env: params.env,
    gitleaksBin: params.gitleaksBin,
    ...(params.defaultConfigPath !== undefined ? { defaultConfigPath: params.defaultConfigPath } : {}),
    ...(params.privateConfigPath !== undefined ? { privateConfigPath: params.privateConfigPath } : {}),
    ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
  });
}
