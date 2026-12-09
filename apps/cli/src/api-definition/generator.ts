import {
  ProcedureAccessSchema,
  ProcedureCliSchema,
  listContractProcedures,
  type AnyContractRouter,
  type IdentityKind,
} from "@orca-board/contract";
import { z } from "zod";
import {
  CLI_DETAIL_I18N_KEYS,
  PROCEDURE_SUMMARY_I18N_KEYS,
  defaultCliTranslator,
  type CliTranslator,
} from "../shared/messages.ts";

export type CliOptionKind =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "array"
  | "json";

export interface CliOptionSpec {
  readonly propName: string;
  readonly flagName: string;
  readonly kind: CliOptionKind;
  readonly required: boolean;
  readonly description?: string;
  readonly enumValues?: readonly string[];
}

export interface GeneratedCommandSpec {
  readonly keyPath: string;
  readonly pathSegments: readonly string[];
  readonly commandPath: readonly string[];
  readonly aliases: readonly (readonly string[])[];
  readonly summary: string;
  readonly description: string;
  readonly method: string;
  readonly httpPath: string;
  readonly allowedIdentities: readonly IdentityKind[];
  readonly inputSchema: z.ZodType | null;
  readonly options: readonly CliOptionSpec[];
}

export interface GenerateCliOptions {
  readonly aliases?: Readonly<Record<string, readonly (readonly string[])[]>>;
}

export const DEFAULT_CLI_ALIASES: Readonly<
  Record<string, readonly (readonly string[])[]>
> = {
  "agents.list": [["ls"]],
};

export function camelToKebab(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/gu, "$1-$2")
    .replace(/_/gu, "-")
    .toLowerCase();
}

function readRecordField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  for (const [entryKey, entryVal] of Object.entries(value)) {
    if (entryKey === key) {
      return entryVal;
    }
  }
  return undefined;
}

function readStringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      return undefined;
    }
    items.push(entry);
  }
  return items;
}

function unwrapNullableSchema(schema: unknown): unknown {
  const anyOf = readRecordField(schema, "anyOf");
  if (!Array.isArray(anyOf)) {
    return schema;
  }
  const nonNull = anyOf.filter(
    (branch) => readRecordField(branch, "type") !== "null",
  );
  return nonNull.length === 1 ? nonNull[0] : schema;
}

function inferOptionKind(propSchema: unknown): {
  readonly kind: CliOptionKind;
  readonly enumValues?: readonly string[];
} {
  const unwrapped = unwrapNullableSchema(propSchema);
  const enumVals = readStringArray(readRecordField(unwrapped, "enum"));
  if (enumVals !== undefined && enumVals.length > 0) {
    return { kind: "string", enumValues: enumVals };
  }
  const typeVal = readRecordField(unwrapped, "type");
  if (typeVal === "boolean") return { kind: "boolean" };
  if (typeVal === "integer") return { kind: "integer" };
  if (typeVal === "number") return { kind: "number" };
  if (typeVal === "string") return { kind: "string" };
  if (typeVal === "array") return { kind: "array" };
  return { kind: "json" };
}

export function extractOptionsFromInputSchema(
  schema: unknown,
): readonly CliOptionSpec[] {
  if (!(schema instanceof z.ZodType)) {
    return [];
  }
  const jsonSchema = z.toJSONSchema(schema, { unrepresentable: "any" });
  const properties = readRecordField(jsonSchema, "properties");
  if (typeof properties !== "object" || properties === null) {
    return [];
  }
  const requiredList = readStringArray(readRecordField(jsonSchema, "required"));
  const requiredSet = new Set(requiredList ?? []);
  const options: CliOptionSpec[] = [];
  const entries = Object.entries(properties).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const [propName, propSchema] of entries) {
    const inferred = inferOptionKind(propSchema);
    const descriptionRaw = readRecordField(propSchema, "description");
    const description =
      typeof descriptionRaw === "string" && descriptionRaw.length > 0
        ? descriptionRaw
        : undefined;
    options.push({
      propName,
      flagName: camelToKebab(propName),
      kind: inferred.kind,
      required: requiredSet.has(propName),
      ...(description !== undefined ? { description } : {}),
      ...(inferred.enumValues !== undefined
        ? { enumValues: inferred.enumValues }
        : {}),
    });
  }
  return options;
}

function registerPathOrThrow(
  seenPaths: Set<string>,
  tokens: readonly string[],
  source: string,
): void {
  const joined = tokens.join(" ");
  if (seenPaths.has(joined)) {
    throw new Error(`Duplicate CLI command path "${joined}" for ${source}`);
  }
  seenPaths.add(joined);
}

export function generateCliCommands(
  router: AnyContractRouter,
  options?: GenerateCliOptions,
): readonly GeneratedCommandSpec[] {
  const aliasMap = options?.aliases ?? {};
  const commands: GeneratedCommandSpec[] = [];
  const seenPaths = new Set<string>([
    "open", "serve", "service", "pair", "device", "tailscale", "run", "setup", "push", "gh", "help",
  ]);

  for (const entry of listContractProcedures(router)) {
    const def = entry.procedure["~orpc"];
    const meta: unknown = def.meta;
    const parsedCli = ProcedureCliSchema.safeParse(readRecordField(meta, "cli"));
    if (!parsedCli.success || !parsedCli.data.exposeToAiCli) {
      continue;
    }
    const parsedAccess = ProcedureAccessSchema.safeParse(
      readRecordField(meta, "access"),
    );
    if (!parsedAccess.success || parsedAccess.data.auth !== "bearer") {
      continue;
    }
    const pathSegments = entry.keyPath.split(".");
    const commandPath = pathSegments.map(camelToKebab);
    registerPathOrThrow(seenPaths, commandPath, entry.keyPath);

    const aliases = aliasMap[entry.keyPath] ?? [];
    for (const alias of aliases) {
      registerPathOrThrow(seenPaths, alias, `${entry.keyPath} alias`);
    }

    const inputSchema =
      def.inputSchema instanceof z.ZodType ? def.inputSchema : null;
    commands.push({
      keyPath: entry.keyPath,
      pathSegments,
      commandPath,
      aliases,
      summary: def.route.summary ?? entry.keyPath,
      description: def.route.description ?? "",
      method: def.route.method ?? "POST",
      httpPath: def.route.path ?? "/",
      allowedIdentities: parsedAccess.data.allowedIdentities,
      inputSchema,
      options: extractOptionsFromInputSchema(inputSchema),
    });
  }

  return commands;
}

function translateCommandSummary(
  cmd: GeneratedCommandSpec,
  translator: CliTranslator,
): string {
  const summaryKey = PROCEDURE_SUMMARY_I18N_KEYS[cmd.keyPath];
  return summaryKey !== undefined ? translator(summaryKey) : cmd.summary;
}

export function formatRootHelp(
  commands: readonly GeneratedCommandSpec[],
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  const lines: string[] = [
    `orca (${contractVersion})`,
    `${translator(CLI_DETAIL_I18N_KEYS.USAGE_HEADER)}: orca <command> [options]`,
    "",
    `${translator(CLI_DETAIL_I18N_KEYS.COMMANDS_HEADING)}:`,
  ];
  for (const cmd of commands) {
    const aliasText =
      cmd.aliases.length > 0
        ? ` ${translator(CLI_DETAIL_I18N_KEYS.ALIAS_INLINE, {
            aliases: cmd.aliases.map((a) => a.join(" ")).join(", "),
          })}`
        : "";
    lines.push(
      `  ${cmd.commandPath.join(" ")}${aliasText}  ${translateCommandSummary(cmd, translator)}`,
    );
  }
  lines.push(
    "",
    `${translator(CLI_DETAIL_I18N_KEYS.BUILTIN_COMMANDS_HEADING)}:`,
    `  open       ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_OPEN_SUMMARY)}`,
    `  serve      ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_SERVE_SUMMARY)}`,
    `  service    ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_SERVICE_SUMMARY)}`,
    `  pair       ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_PAIR_SUMMARY)}`,
    `  device     ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_DEVICE_SUMMARY)}`,
    `  tailscale  ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_TAILSCALE_SUMMARY)}`,
    `  run        ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_RUN_SUMMARY)}`,
    `  setup      ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_SETUP_SUMMARY)}`,
    `  push       ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_PUSH_SUMMARY)}`,
    `  gh         ${translator(CLI_DETAIL_I18N_KEYS.COMMAND_GH_SUMMARY)}`,
    "",
    `${translator(CLI_DETAIL_I18N_KEYS.GLOBAL_OPTIONS_HEADING)}:`,
    `  --url <url>          ${translator(CLI_DETAIL_I18N_KEYS.OPTION_URL)}`,
    `  --orca-home <dir>    ${translator(CLI_DETAIL_I18N_KEYS.OPTION_ORCA_HOME)}`,
    `  -h, --help           ${translator(CLI_DETAIL_I18N_KEYS.OPTION_HELP)}`,
    `  -v, --version        ${translator(CLI_DETAIL_I18N_KEYS.OPTION_VERSION)}`,
  );
  return `${lines.join("\n")}\n`;
}

export function formatCommandHelp(
  command: GeneratedCommandSpec,
  contractVersion: string,
  translator: CliTranslator = defaultCliTranslator,
): string {
  const lines: string[] = [
    `orca ${command.commandPath.join(" ")} (${contractVersion})`,
    translateCommandSummary(command, translator),
    translator(CLI_DETAIL_I18N_KEYS.ENDPOINT, {
      method: command.method,
      path: command.httpPath,
    }),
    translator(CLI_DETAIL_I18N_KEYS.ALLOWED_IDENTITIES, {
      identities: command.allowedIdentities.join(", "),
    }),
  ];
  if (command.aliases.length > 0) {
    lines.push(
      translator(CLI_DETAIL_I18N_KEYS.ALIASES, {
        aliases: command.aliases.map((a) => `orca ${a.join(" ")}`).join(", "),
      }),
    );
  }
  lines.push("", `${translator(CLI_DETAIL_I18N_KEYS.OPTIONS_HEADING)}:`);
  if (command.options.length === 0) {
    lines.push(`  ${translator(CLI_DETAIL_I18N_KEYS.NO_PROCEDURE_OPTIONS)}`);
  } else {
    const reqLabel = translator(CLI_DETAIL_I18N_KEYS.REQUIRED_LABEL);
    const optLabel = translator(CLI_DETAIL_I18N_KEYS.OPTIONAL_LABEL);
    for (const opt of command.options) {
      const req = opt.required ? reqLabel : optLabel;
      const choices =
        opt.enumValues !== undefined ? ` [${opt.enumValues.join("|")}]` : "";
      const desc = opt.description !== undefined ? `  ${opt.description}` : "";
      lines.push(`  --${opt.flagName} <${opt.kind}> (${req})${choices}${desc}`);
    }
    lines.push(
      `  --input-json <json> (${optLabel})  ${translator(CLI_DETAIL_I18N_KEYS.OPTION_INPUT_JSON)}`,
    );
  }
  lines.push(
    `  -h, --help  ${translator(CLI_DETAIL_I18N_KEYS.OPTION_COMMAND_HELP)}`,
  );
  return `${lines.join("\n")}\n`;
}
