import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { CLI_EXIT_CODES, type CliExitCode } from "../shared/exit-codes.ts";
import { formatPracticeChecklist, formatPracticeHelp } from "./format.ts";
import { createDefaultHcDriver, type PracticeHcDriver } from "./hc-driver.ts";
import {
  runPracticeDown,
  runPracticeStatus,
  runPracticeUp,
} from "./orchestrator.ts";
import { resolveDefaultPracticeRoot } from "./paths.ts";
import {
  PracticeProviderSchema,
  PracticeScenarioKindSchema,
  type PracticeProvider,
  type PracticeScenarioKind,
} from "./types.ts";

export interface PracticeCliDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly driver: PracticeHcDriver;
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

type ParsedUpArgs = {
  readonly ok: true;
  readonly command: "up";
  readonly rootDir: string;
  readonly providers?: readonly PracticeProvider[];
  readonly scenarioKinds?: readonly PracticeScenarioKind[];
  readonly launch: boolean;
  readonly timeoutMs: number;
  readonly json: boolean;
};

type ParsedPracticeArgs =
  | { readonly ok: true; readonly command: "help" }
  | ParsedUpArgs
  | {
      readonly ok: true;
      readonly command: "down" | "status";
      readonly rootDir: string;
      readonly json: boolean;
    }
  | { readonly ok: false; readonly message: string };

function parseCsvEnum<T>(
  raw: string,
  parseItem: (item: string) => T | null,
  label: string,
):
  | { readonly ok: true; readonly values: readonly T[] }
  | { readonly ok: false; readonly message: string } {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    return { ok: false, message: `Option --${label} cannot be empty.` };
  }
  const values: T[] = [];
  for (const part of parts) {
    const parsed = parseItem(part);
    if (parsed === null) {
      return { ok: false, message: `Invalid value "${part}" for --${label}.` };
    }
    values.push(parsed);
  }
  return { ok: true, values };
}

function parseTimeoutMs(
  raw: string | undefined,
):
  | { readonly ok: true; readonly ms: number }
  | { readonly ok: false; readonly message: string } {
  if (raw === undefined) {
    return { ok: true, ms: 45000 };
  }
  const sec = Number(raw);
  if (!Number.isFinite(sec) || sec <= 0 || sec > 600) {
    return { ok: false, message: `Invalid --timeout-sec "${raw}" (expected 1..600).` };
  }
  return { ok: true, ms: Math.round(sec * 1000) };
}

function parseUpOptionValues(
  values: Readonly<Record<string, string | boolean | undefined>>,
  rootDir: string,
  json: boolean,
): ParsedUpArgs | { readonly ok: false; readonly message: string } {
  const rawProviders = values["providers"];
  let providers: readonly PracticeProvider[] | undefined;
  if (typeof rawProviders === "string") {
    const res = parseCsvEnum(
      rawProviders,
      (item) => {
        const p = PracticeProviderSchema.safeParse(item);
        return p.success ? p.data : null;
      },
      "providers",
    );
    if (!res.ok) return res;
    providers = res.values;
  }

  const rawScenarios = values["scenarios"];
  let scenarioKinds: readonly PracticeScenarioKind[] | undefined;
  if (typeof rawScenarios === "string") {
    const res = parseCsvEnum(
      rawScenarios,
      (item) => {
        const s = PracticeScenarioKindSchema.safeParse(item);
        return s.success ? s.data : null;
      },
      "scenarios",
    );
    if (!res.ok) return res;
    scenarioKinds = res.values;
  }

  const timeoutRaw =
    typeof values["timeout-sec"] === "string" ? values["timeout-sec"] : undefined;
  const timeoutRes = parseTimeoutMs(timeoutRaw);
  if (!timeoutRes.ok) return timeoutRes;

  return {
    ok: true,
    command: "up",
    rootDir,
    ...(providers !== undefined ? { providers } : {}),
    ...(scenarioKinds !== undefined ? { scenarioKinds } : {}),
    launch: values["no-launch"] !== true,
    timeoutMs: timeoutRes.ms,
    json,
  };
}

export function parsePracticeCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): ParsedPracticeArgs {
  const first = argv[0];
  if (first === undefined || first === "-h" || first === "--help" || first === "help") {
    return { ok: true, command: "help" };
  }
  if (first !== "up" && first !== "down" && first !== "status") {
    return {
      ok: false,
      message: `Unknown command "${first}". Expected "up", "down", "status", or "help".`,
    };
  }
  let rawValues: Readonly<Record<string, string | boolean | undefined>>;
  try {
    const parsed = parseArgs({
      args: [...argv.slice(1)],
      strict: true,
      allowPositionals: false,
      options: {
        dir: { type: "string" },
        providers: { type: "string" },
        scenarios: { type: "string" },
        "no-launch": { type: "boolean" },
        "timeout-sec": { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    rawValues = parsed.values;
  } catch (err: unknown) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  if (rawValues["help"] === true) {
    return { ok: true, command: "help" };
  }
  const rootDir =
    typeof rawValues["dir"] === "string"
      ? rawValues["dir"]
      : resolveDefaultPracticeRoot(env);
  const json = rawValues["json"] === true;
  if (first === "down" || first === "status") {
    return { ok: true, command: first, rootDir, json };
  }
  return parseUpOptionValues(rawValues, rootDir, json);
}

export function createDefaultPracticeCliDeps(
  overrides?: Partial<PracticeCliDeps>,
): PracticeCliDeps {
  const env = overrides?.env ?? process.env;
  return {
    env,
    homeDir: overrides?.homeDir ?? homedir(),
    driver: overrides?.driver ?? createDefaultHcDriver({ sourceEnv: env }),
    writeStdout:
      overrides?.writeStdout ??
      ((text: string) => {
        process.stdout.write(text);
      }),
    writeStderr:
      overrides?.writeStderr ??
      ((text: string) => {
        process.stderr.write(text);
      }),
  };
}

async function executeParsedPracticeCommand(
  parsed: Exclude<ParsedPracticeArgs, { readonly ok: false } | { readonly command: "help" }>,
  deps: PracticeCliDeps,
): Promise<CliExitCode> {
  if (parsed.command === "up") {
    const manifest = await runPracticeUp({
      rootDir: parsed.rootDir,
      ...(parsed.providers !== undefined ? { providers: parsed.providers } : {}),
      ...(parsed.scenarioKinds !== undefined
        ? { scenarioKinds: parsed.scenarioKinds }
        : {}),
      launch: parsed.launch,
      timeoutMs: parsed.timeoutMs,
      sourceEnv: deps.env,
      homeDir: deps.homeDir,
      driver: deps.driver,
    });
    deps.writeStdout(
      parsed.json
        ? `${JSON.stringify(manifest, null, 2)}\n`
        : formatPracticeChecklist(manifest),
    );
    const allMatched = manifest.terminals.every((t) => t.observed.matchedExpectation);
    return parsed.launch && !allMatched ? CLI_EXIT_CODES.ERROR : CLI_EXIT_CODES.OK;
  }
  if (parsed.command === "down") {
    const result = await runPracticeDown({
      rootDir: parsed.rootDir,
      driver: deps.driver,
    });
    const text = parsed.json
      ? `${JSON.stringify(result, null, 2)}\n`
      : `Cleaned practice workspace "${result.rootDir}" (isolated session "${result.hcSession}").\n`;
    deps.writeStdout(text);
    return CLI_EXIT_CODES.OK;
  }
  const statusManifest = await runPracticeStatus({
    rootDir: parsed.rootDir,
    driver: deps.driver,
  });
  deps.writeStdout(
    parsed.json
      ? `${JSON.stringify(statusManifest, null, 2)}\n`
      : formatPracticeChecklist(statusManifest),
  );
  return CLI_EXIT_CODES.OK;
}

export async function runPracticeCli(
  argv: readonly string[],
  deps: PracticeCliDeps = createDefaultPracticeCliDeps(),
): Promise<CliExitCode> {
  const parsed = parsePracticeCliArgs(argv, deps.env);
  if (!parsed.ok) {
    deps.writeStderr(`${parsed.message}\n`);
    return CLI_EXIT_CODES.USAGE;
  }
  if (parsed.command === "help") {
    deps.writeStdout(formatPracticeHelp());
    return CLI_EXIT_CODES.OK;
  }
  try {
    return await executeParsedPracticeCommand(parsed, deps);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    deps.writeStderr(`orca-practice error: ${message}\n`);
    return CLI_EXIT_CODES.ERROR;
  }
}
