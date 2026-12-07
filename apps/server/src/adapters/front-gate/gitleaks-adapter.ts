import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseJson, sha256Hex } from "@orca-board/contract";
import { z } from "zod";
import type {
  GitleaksLeakHit,
  GitleaksScannerPort,
  GitleaksTextScanOutcome,
  ScanLabeledLine,
} from "./outbound-types.ts";

export interface CreateGitleaksAdapterOptions {
  readonly gitleaksBin: string;
  readonly defaultConfigPath?: string;
  readonly privateConfigPath: string;
  readonly privateTempRoot: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

const GITLEAKS_LEAK_EXIT_CODE = 2;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_GITLEAKS_CONFIG_TOML = "[extend]\nuseDefault = true\n";
const NON_WORD_PUNCT_RE = /[^\p{L}\p{N}_./:@+-]+/gu;

const GitleaksFindingSchema = z.object({
  File: z.string().optional(),
  StartLine: z.number().int().optional(),
  Commit: z.string().optional(),
});
const GitleaksReportSchema = z.array(GitleaksFindingSchema);

interface BuiltScanBuffer {
  readonly buffer: Buffer;
  readonly lineToLocation: ReadonlyMap<number, string>;
}

function normalizeForBoundaryScan(text: string): string {
  return text.replace(NON_WORD_PUNCT_RE, " ").trim();
}

function buildStdinScanBuffer(lines: readonly ScanLabeledLine[]): BuiltScanBuffer {
  const chunks: string[] = [];
  const lineToLocation = new Map<number, string>();
  let currentLine = 1;

  for (const entry of lines) {
    const clean = entry.text.replace(/\r?\n/gu, " ");
    chunks.push(clean);
    lineToLocation.set(currentLine, entry.location);
    currentLine += 1;

    const normalized = normalizeForBoundaryScan(clean);
    if (normalized.length > 0 && normalized !== clean) {
      chunks.push(normalized);
      lineToLocation.set(currentLine, entry.location);
      currentLine += 1;
    }
  }
  return {
    buffer: Buffer.from(chunks.length > 0 ? `${chunks.join("\n")}\n` : "", "utf8"),
    lineToLocation,
  };
}

async function verifyPrivateConfigReadable(
  configPath: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  try {
    const content = await readFile(configPath, "utf8");
    if (!/\[\[\s*rules\s*\]\]/u.test(content)) {
      return { ok: false, reason: "private_gitleaks_config_missing_rules" };
    }
    return { ok: true };
  } catch (err: unknown) {
    const code =
      err instanceof Error && "code" in err && typeof err.code === "string"
        ? err.code
        : "unreadable";
    return { ok: false, reason: `private_gitleaks_config_${code}` };
  }
}

interface SpawnOutcome {
  readonly kind: "clean" | "leaks" | "unavailable";
  readonly findings?: readonly z.infer<typeof GitleaksFindingSchema>[];
  readonly reason?: string;
}

function parseGitleaksJsonReport(
  stdoutText: string,
  errorPrefix: string,
): { readonly ok: true; readonly findings: readonly z.infer<typeof GitleaksFindingSchema>[] } | { readonly ok: false; readonly reason: string } {
  try {
    return { ok: true, findings: parseJson(stdoutText, GitleaksReportSchema) };
  } catch (err: unknown) {
    return {
      ok: false,
      reason: err instanceof SyntaxError ? `${errorPrefix}_syntax` : errorPrefix,
    };
  }
}

function parseGitleaksOutput(
  code: number | null,
  signal: NodeJS.Signals | null,
  stdoutText: string,
): SpawnOutcome {
  if (code === 0) {
    const parsed = parseGitleaksJsonReport(stdoutText, "gitleaks_invalid_clean_report");
    if (!parsed.ok) return { kind: "unavailable", reason: parsed.reason };
    return parsed.findings.length === 0 ? { kind: "clean" } : { kind: "leaks", findings: parsed.findings };
  }
  if (code === GITLEAKS_LEAK_EXIT_CODE) {
    const parsed = parseGitleaksJsonReport(stdoutText, "gitleaks_invalid_leak_report");
    if (!parsed.ok) return { kind: "unavailable", reason: parsed.reason };
    return parsed.findings.length > 0
      ? { kind: "leaks", findings: parsed.findings }
      : { kind: "unavailable", reason: "gitleaks_empty_leak_report" };
  }
  return {
    kind: "unavailable",
    reason: signal !== null ? `gitleaks_signal_${signal}` : `gitleaks_exit_${String(code)}`,
  };
}

function runGitleaksChild(params: {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdinBuffer?: Buffer;
  readonly timeoutMs: number;
}): Promise<SpawnOutcome> {
  return new Promise<SpawnOutcome>((resolvePromise) => {
    let settled = false;
    const finish = (outcome: SpawnOutcome): void => {
      if (!settled) {
        settled = true;
        resolvePromise(outcome);
      }
    };
    const child = spawn(params.bin, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdio: [params.stdinBuffer !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ kind: "unavailable", reason: "gitleaks_timeout" });
    }, params.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.on("error", (err: unknown) => {
      clearTimeout(timer);
      const code =
        err instanceof Error && "code" in err && typeof err.code === "string"
          ? err.code
          : "spawn_error";
      finish({ kind: "unavailable", reason: `gitleaks_${code}` });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const stdoutText = Buffer.concat(stdoutChunks).toString("utf8").trim();
      finish(parseGitleaksOutput(code, signal, stdoutText));
    });
    if (params.stdinBuffer !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => {
        // Ignore EPIPE if gitleaks exits early; close event settles outcome.
      });
      child.stdin.end(params.stdinBuffer);
    }
  });
}

function buildConfigArgsAndEnv(
  mode: "secret" | "private_word",
  options: CreateGitleaksAdapterOptions,
): { readonly configArgs: readonly string[]; readonly childEnv: Record<string, string | undefined> } {
  const childEnv: Record<string, string | undefined> = { ...(options.env ?? process.env) };
  delete childEnv["GITLEAKS_CONFIG"];
  delete childEnv["GITLEAKS_CONFIG_TOML"];

  if (mode === "private_word") {
    return { configArgs: ["--config", resolve(options.privateConfigPath)], childEnv };
  }
  if (options.defaultConfigPath !== undefined && options.defaultConfigPath.length > 0) {
    return { configArgs: ["--config", resolve(options.defaultConfigPath)], childEnv };
  }
  childEnv["GITLEAKS_CONFIG_TOML"] = DEFAULT_GITLEAKS_CONFIG_TOML;
  return { configArgs: [], childEnv };
}

async function createPrivateWorkDir(rootDir: string): Promise<string> {
  await mkdir(rootDir, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(rootDir, "gl-"));
  await chmod(dir, 0o700);
  return dir;
}

function formatBareRepoHitLocation(finding: z.infer<typeof GitleaksFindingSchema>): string {
  const sha = finding.Commit !== undefined && finding.Commit.length >= 7
    ? finding.Commit.slice(0, 7)
    : "unknown";
  const file = finding.File !== undefined && finding.File.length > 0
    ? `path#${sha256Hex(finding.File).slice(0, 12)}`
    : "unknown";
  const line = finding.StartLine !== undefined && finding.StartLine > 0
    ? `:${String(finding.StartLine)}`
    : "";
  return `commit:${sha}:${file}${line}`;
}

async function runStdinScan(
  options: CreateGitleaksAdapterOptions,
  timeoutMs: number,
  lines: readonly ScanLabeledLine[],
  mode: "secret" | "private_word",
): Promise<GitleaksTextScanOutcome> {
  if (mode === "private_word") {
    const verified = await verifyPrivateConfigReadable(options.privateConfigPath);
    if (!verified.ok) return { kind: "unavailable", reason: verified.reason };
  }
  const workDir = await createPrivateWorkDir(options.privateTempRoot);
  try {
    const built = buildStdinScanBuffer(lines);
    const { configArgs, childEnv } = buildConfigArgsAndEnv(mode, options);
    const args = [
      "stdin", "--redact", "--no-banner", "--ignore-gitleaks-allow",
      "--exit-code", String(GITLEAKS_LEAK_EXIT_CODE),
      "--report-format", "json", "--report-path", "-",
      ...configArgs,
    ];
    const outcome = await runGitleaksChild({
      bin: options.gitleaksBin, args, cwd: workDir, env: childEnv,
      stdinBuffer: built.buffer, timeoutMs,
    });
    if (outcome.kind === "unavailable") {
      return { kind: "unavailable", reason: outcome.reason ?? "gitleaks_unavailable" };
    }
    if (outcome.kind === "clean") return { kind: "clean" };
    const hits: GitleaksLeakHit[] = (outcome.findings ?? []).map((f) => ({
      location: f.StartLine !== undefined ? (built.lineToLocation.get(f.StartLine) ?? "payload") : "payload",
    }));
    return { kind: "leaks", hits };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

async function runBareRepoScan(
  options: CreateGitleaksAdapterOptions,
  timeoutMs: number,
  bareRepoDir: string,
  stagingRef: string,
  mode: "secret" | "private_word",
): Promise<GitleaksTextScanOutcome> {
  if (mode === "private_word") {
    const verified = await verifyPrivateConfigReadable(options.privateConfigPath);
    if (!verified.ok) return { kind: "unavailable", reason: verified.reason };
  }
  const { configArgs, childEnv } = buildConfigArgsAndEnv(mode, options);
  const args = [
    "git", "--redact", "--no-banner", "--ignore-gitleaks-allow",
    "--exit-code", String(GITLEAKS_LEAK_EXIT_CODE),
    "--report-format", "json", "--report-path", "-",
    `--log-opts=-m ${stagingRef} --not --remotes=origin`,
    ...configArgs,
    bareRepoDir,
  ];
  const outcome = await runGitleaksChild({
    bin: options.gitleaksBin, args, cwd: bareRepoDir, env: childEnv, timeoutMs,
  });
  if (outcome.kind === "unavailable") {
    return { kind: "unavailable", reason: outcome.reason ?? "gitleaks_unavailable" };
  }
  if (outcome.kind === "clean") return { kind: "clean" };
  return {
    kind: "leaks",
    hits: (outcome.findings ?? []).map((f) => ({ location: formatBareRepoHitLocation(f) })),
  };
}

export function createGitleaksAdapter(
  options: CreateGitleaksAdapterOptions,
): GitleaksScannerPort {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    scanLabeledLines: ({ lines, mode }) => runStdinScan(options, timeoutMs, lines, mode),
    scanBareRepoCommits: ({ bareRepoDir, stagingRef, mode }) =>
      runBareRepoScan(options, timeoutMs, bareRepoDir, stagingRef, mode),
  };
}
