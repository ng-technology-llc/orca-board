import { randomInt } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_NIGHTLY_SIM_RUNS,
  INT32_MAX,
  INT32_MIN,
  buildHubSimReplayCommand,
  parseCommandsReplayPath,
  parseFastCheckPath,
  parseInt32SimSeed,
  parsePositiveSimRuns,
  type HubSimNightlyReport,
} from "./hub-sim-config.ts";
import { checkPropertySimulation } from "./hub-sim-runner.ts";

export interface NightlyCliOptions {
  readonly runs: number;
  readonly seed: number;
  readonly path?: string;
  readonly commandsReplayPath?: string;
  readonly reportFile?: string;
}

function readNextArg(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Flag ${flag} requires a value`);
  }
  return value;
}

function parseFlagMap(argv: readonly string[]): ReadonlyMap<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (
      token === "--runs" ||
      token === "--seed" ||
      token === "--path" ||
      token === "--replay-path" ||
      token === "--report-file"
    ) {
      if (flags.has(token)) {
        throw new Error(`Duplicate flag: ${token}`);
      }
      flags.set(token, readNextArg(argv, i, token));
      i += 1;
      continue;
    }
    throw new Error(
      `Unknown argument "${token}". Usage: node apps/server/src/service/hub/hub-sim-nightly.ts [--runs N] [--seed INT32] [--path PATH] [--replay-path REPLAY] [--report-file FILE]`,
    );
  }
  return flags;
}

function readNonEmpty(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseNightlyCliOptions(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  generateSeed: () => number = () => randomInt(INT32_MIN, INT32_MAX + 1),
): NightlyCliOptions {
  const flags = parseFlagMap(argv);
  const rawRuns = readNonEmpty(flags.get("--runs")) ?? readNonEmpty(env["ORCA_HUB_SIM_RUNS"]);
  const rawSeed = readNonEmpty(flags.get("--seed")) ?? readNonEmpty(env["ORCA_HUB_SIM_SEED"]);
  const rawPath = readNonEmpty(flags.get("--path")) ?? readNonEmpty(env["ORCA_HUB_SIM_PATH"]);
  const rawReplayPath =
    readNonEmpty(flags.get("--replay-path")) ?? readNonEmpty(env["ORCA_HUB_SIM_REPLAY_PATH"]);
  const reportFile = readNonEmpty(flags.get("--report-file"));

  const runs =
    rawRuns !== null
      ? parsePositiveSimRuns(rawRuns, "--runs / ORCA_HUB_SIM_RUNS")
      : DEFAULT_NIGHTLY_SIM_RUNS;
  const seed =
    rawSeed !== null
      ? parseInt32SimSeed(rawSeed, "--seed / ORCA_HUB_SIM_SEED")
      : generateSeed();
  const path =
    rawPath !== null
      ? parseFastCheckPath(rawPath, "--path / ORCA_HUB_SIM_PATH")
      : undefined;
  const commandsReplayPath =
    rawReplayPath !== null
      ? parseCommandsReplayPath(rawReplayPath, "--replay-path / ORCA_HUB_SIM_REPLAY_PATH")
      : undefined;

  return {
    runs,
    seed,
    ...(path !== undefined ? { path } : {}),
    ...(commandsReplayPath !== undefined ? { commandsReplayPath } : {}),
    ...(reportFile !== null ? { reportFile } : {}),
  };
}

export async function runHubSimNightly(
  options: NightlyCliOptions,
): Promise<HubSimNightlyReport> {
  const result = await checkPropertySimulation({
    numRuns: options.runs,
    seed: options.seed,
    ...(options.path !== undefined ? { path: options.path } : {}),
    ...(options.commandsReplayPath !== undefined
      ? { commandsReplayPath: options.commandsReplayPath }
      : {}),
  });

  const report: HubSimNightlyReport = result.ok
    ? {
        ok: true,
        seed: result.seed,
        requestedRuns: result.requestedRuns,
        executedRuns: result.executedRuns,
        totalMidTxKills: result.totalMidTxKills,
        durationMs: result.durationMs,
        numShrinks: 0,
        counterexamplePath: null,
        commandsReplayPath: null,
        counterexample: null,
        errorMessage: null,
        reportMessage: null,
        replayCommand: buildHubSimReplayCommand({
          seed: result.seed,
          counterexamplePath: null,
          commandsReplayPath: null,
          requestedRuns: result.requestedRuns,
        }),
      }
    : {
        ok: false,
        seed: result.seed,
        requestedRuns: result.requestedRuns,
        executedRuns: result.executedRuns,
        totalMidTxKills: result.totalMidTxKills,
        durationMs: result.durationMs,
        numShrinks: result.numShrinks,
        counterexamplePath: result.counterexamplePath,
        commandsReplayPath: result.commandsReplayPath,
        counterexample: result.counterexample,
        errorMessage: result.errorMessage,
        reportMessage: result.reportMessage,
        replayCommand: buildHubSimReplayCommand({
          seed: result.seed,
          counterexamplePath: result.counterexamplePath,
          commandsReplayPath: result.commandsReplayPath,
          requestedRuns: result.requestedRuns,
        }),
      };

  if (options.reportFile !== undefined) {
    await mkdir(dirname(options.reportFile), { recursive: true });
    await writeFile(options.reportFile, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  return report;
}

function printNightlyReport(report: HubSimNightlyReport): void {
  const seconds = (report.durationMs / 1_000).toFixed(2);
  if (report.ok) {
    process.stdout.write(
      `[hub-sim-nightly] PASS seed=${String(report.seed)} runs=${String(report.executedRuns)}/${String(report.requestedRuns)} midTxKills=${String(report.totalMidTxKills)} duration=${seconds}s\n`,
    );
    return;
  }
  process.stderr.write(
    [
      `[hub-sim-nightly] FAIL seed=${String(report.seed)} executedRuns=${String(report.executedRuns)}/${String(report.requestedRuns)} shrinks=${String(report.numShrinks)} duration=${seconds}s`,
      `path: ${report.counterexamplePath ?? "(none)"}`,
      `error: ${report.errorMessage ?? "(unknown)"}`,
      `counterexample: ${report.counterexample ?? "(none)"}`,
      `replay: ${report.replayCommand}`,
      "",
    ].join("\n"),
  );
}

async function runCli(): Promise<void> {
  const options = parseNightlyCliOptions(process.argv.slice(2), process.env);
  const report = await runHubSimNightly(options);
  printNightlyReport(report);
  if (!report.ok) {
    process.exitCode = 1;
  }
}

function isExecutedDirectly(): boolean {
  const entryPath = process.argv[1];
  if (entryPath === undefined || entryPath.length === 0) return false;
  return realpathSync(entryPath) === realpathSync(fileURLToPath(import.meta.url));
}

if (isExecutedDirectly()) {
  runCli().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[hub-sim-nightly] ERROR: ${message}\n`);
    process.exitCode = 1;
  });
}
