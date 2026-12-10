import { randomUUID } from "node:crypto";
import {
  LOCAL_MACHINE_CODE,
  SLASH_COMMANDS_MAX_COUNT,
  SLASH_COMMAND_ARGUMENT_HINT_MAX_LENGTH,
  SLASH_COMMAND_DESCRIPTION_MAX_LENGTH,
  SLASH_COMMAND_MAX_ALIASES,
  SLASH_COMMAND_NAME_MAX_LENGTH,
  SlashCommandSchema,
  parseJson,
  type MachineCode,
  type SlashCommand,
} from "@orca-board/contract";
import { z } from "zod";
import {
  CLAUDE_SLASH_COMMANDS_PROBE_ARGS,
  extractHerdrRpcErrorKind,
} from "./herdr-actions.ts";
import type { HerdrClientPort, HerdrExecResult } from "./herdr-types.ts";
import type { ServerLogger } from "./logger.ts";
import { scrubHomePaths, truncateUtf16Safe } from "./path-scrubber.ts";

export interface ProbeClaudeSlashCommandsOptions {
  readonly herdrClient: HerdrClientPort;
  readonly machineName: string | null;
  readonly machineCode: MachineCode;
  readonly cwd: string;
  readonly timeoutSeconds: number;
  readonly homeDir?: string;
  readonly logger: ServerLogger;
  readonly requestId?: string;
}

export type ProbeClaudeSlashCommandsResult =
  | { readonly ok: true; readonly commands: readonly SlashCommand[] }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode }
  | { readonly ok: false; readonly code: "SLASH_COMMANDS_UNAVAILABLE"; readonly reason: string };

const ControlResponseEnvelopeSchema = z.object({
  type: z.literal("control_response"),
  response: z.object({
    subtype: z.string(),
    request_id: z.string(),
    response: z.unknown().optional(),
  }),
});

const RawProbeCommandSchema = z.object({
  name: z.string(),
  description: z.string().nullable().optional(),
  argumentHint: z.string().nullable().optional(),
  aliases: z.array(z.string()).nullable().optional(),
  builtin: z.boolean().nullable().optional(),
});

const InitializeResponseSchema = z.object({
  commands: z.array(RawProbeCommandSchema),
});

function clipWithEllipsis(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  return `${truncateUtf16Safe(value, maxUnits - 1)}…`;
}

function normalizeCommandName(raw: string, homeDir?: string): string {
  const scrubbed = scrubHomePaths(raw, homeDir).trim().replace(/^\/+/u, "");
  return truncateUtf16Safe(scrubbed, SLASH_COMMAND_NAME_MAX_LENGTH);
}

function normalizeAliases(
  rawAliases: readonly string[] | undefined,
  homeDir?: string,
): readonly string[] {
  if (rawAliases === undefined || rawAliases.length === 0) return [];
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const rawAlias of rawAliases) {
    const normalized = normalizeCommandName(rawAlias, homeDir);
    if (normalized.length === 0 || seen.has(normalized)) continue;
    seen.add(normalized);
    aliases.push(normalized);
    if (aliases.length >= SLASH_COMMAND_MAX_ALIASES) break;
  }
  return aliases;
}

function normalizeProbeCommands(
  rawCommands: readonly z.infer<typeof RawProbeCommandSchema>[],
  homeDir?: string,
): SlashCommand[] {
  const normalized: SlashCommand[] = [];
  for (const raw of rawCommands) {
    if (normalized.length >= SLASH_COMMANDS_MAX_COUNT) break;
    const name = normalizeCommandName(raw.name, homeDir);
    if (name.length === 0) continue;
    const description = clipWithEllipsis(
      scrubHomePaths(raw.description ?? "", homeDir),
      SLASH_COMMAND_DESCRIPTION_MAX_LENGTH,
    );
    const argumentHint =
      raw.argumentHint === undefined || raw.argumentHint === null
        ? null
        : truncateUtf16Safe(
            scrubHomePaths(raw.argumentHint, homeDir),
            SLASH_COMMAND_ARGUMENT_HINT_MAX_LENGTH,
          );
    const aliases = normalizeAliases(raw.aliases ?? undefined, homeDir);
    const parsed = SlashCommandSchema.safeParse({
      name,
      description,
      argumentHint,
      aliases,
      builtin: raw.builtin ?? false,
    });
    if (parsed.success) {
      normalized.push(parsed.data);
    }
  }
  return normalized;
}

function parseControlResponseLine(
  line: string,
): z.infer<typeof ControlResponseEnvelopeSchema> | null {
  try {
    const parsed = parseJson(line, z.unknown());
    const envelope = ControlResponseEnvelopeSchema.safeParse(parsed);
    return envelope.success ? envelope.data : null;
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

export function parseSlashCommandsControlResponse(params: {
  readonly stdoutText: string;
  readonly requestId: string;
  readonly homeDir?: string;
}): ProbeClaudeSlashCommandsResult {
  const lines = params.stdoutText.split(/\r?\n/u);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const envelope = parseControlResponseLine(trimmed);
    if (envelope === null) continue;
    if (envelope.response.request_id !== params.requestId) continue;
    if (envelope.response.subtype !== "success") {
      return {
        ok: false,
        code: "SLASH_COMMANDS_UNAVAILABLE",
        reason: "unreadable_probe_output",
      };
    }
    const payload = InitializeResponseSchema.safeParse(envelope.response.response);
    if (!payload.success) {
      return {
        ok: false,
        code: "SLASH_COMMANDS_UNAVAILABLE",
        reason: "unreadable_probe_output",
      };
    }
    return {
      ok: true,
      commands: normalizeProbeCommands(payload.data.commands, params.homeDir),
    };
  }
  return {
    ok: false,
    code: "SLASH_COMMANDS_UNAVAILABLE",
    reason: "unreadable_probe_output",
  };
}

function mapExecThrowToProbeError(
  err: unknown,
  machineCode: MachineCode,
  logger: ServerLogger,
): ProbeClaudeSlashCommandsResult {
  const kind = extractHerdrRpcErrorKind(err);
  if (kind === "unreachable" || (kind === "not_found" && machineCode !== LOCAL_MACHINE_CODE)) {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode };
  }
  if (kind === "spawn_failed") {
    logger.warn("slash_commands_probe_spawn_failed", { machineCode });
    return {
      ok: false,
      code: "SLASH_COMMANDS_UNAVAILABLE",
      reason: "claude_not_found",
    };
  }
  logger.warn("slash_commands_probe_exec_failed", { machineCode, error: err });
  return {
    ok: false,
    code: "SLASH_COMMANDS_UNAVAILABLE",
    reason: "exec_failed",
  };
}

export async function probeClaudeSlashCommands(
  options: ProbeClaudeSlashCommandsOptions,
): Promise<ProbeClaudeSlashCommandsResult> {
  const requestId = options.requestId ?? randomUUID();
  const initializeLine = `${JSON.stringify({
    type: "control_request",
    request_id: requestId,
    request: { subtype: "initialize", hooks: null },
  })}\n`;
  const inputBase64 = Buffer.from(initializeLine, "utf8").toString("base64");

  let execResult: HerdrExecResult;
  try {
    execResult = await options.herdrClient.execOnMachine({
      machineName: options.machineName ?? options.machineCode,
      ...(options.machineName === null ? { onLocalCore: true } : {}),
      machineCode: options.machineCode,
      argv: ["claude", ...CLAUDE_SLASH_COMMANDS_PROBE_ARGS],
      cwd: options.cwd,
      inputBase64,
      timeoutSeconds: options.timeoutSeconds,
    });
  } catch (err: unknown) {
    return mapExecThrowToProbeError(err, options.machineCode, options.logger);
  }

  if (execResult.timed_out) {
    options.logger.warn("slash_commands_probe_timed_out", {
      machineCode: options.machineCode,
      timeoutSeconds: options.timeoutSeconds,
    });
    return {
      ok: false,
      code: "SLASH_COMMANDS_UNAVAILABLE",
      reason: "probe_timed_out",
    };
  }
  if (execResult.code !== 0) {
    options.logger.warn("slash_commands_probe_nonzero_exit", {
      machineCode: options.machineCode,
      exitCode: execResult.code ?? null,
      signal: execResult.signal ?? null,
    });
    return {
      ok: false,
      code: "SLASH_COMMANDS_UNAVAILABLE",
      reason: "probe_exited_nonzero",
    };
  }

  const parsed = parseSlashCommandsControlResponse({
    stdoutText: execResult.stdout.toString("utf8"),
    requestId,
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });
  if (!parsed.ok) {
    options.logger.warn("slash_commands_probe_unreadable_output", {
      machineCode: options.machineCode,
    });
  }
  return parsed;
}
