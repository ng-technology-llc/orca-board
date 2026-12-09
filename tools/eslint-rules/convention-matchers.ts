import { relative } from "node:path";
import { API_PREFIX } from "@orca-board/contract";
import {
  CONFIG_FILE_NAME,
  DEFAULT_SERVER_PORT,
  ORCA_DATA_DIR_ENV,
  ORCA_HOME_ENV,
  ORCA_LOG_DIR_ENV,
  ORCA_PORT_ENV,
  ORCA_STATE_DIR_ENV,
  OWNER_CREDENTIAL_FILE_NAME,
  PRIVATE_GITLEAKS_CONFIG_FILE_NAME,
  XDG_CONFIG_HOME_ENV,
  XDG_DATA_HOME_ENV,
  XDG_STATE_HOME_ENV,
  getDefaultAppDirSegments,
} from "@orca-board/host-runtime";
import { CHECK_ADJUSTMENT_LABEL } from "@orca-board/leak-scan";
import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { extractStaticString } from "./ast-helpers.ts";

export type OwnerPackage = "host-runtime" | "contract" | "leak-scan";

export interface ConventionReporters {
  readonly envVar: (node: TSESTree.Node, name: string, exportName: string) => void;
  readonly fileName: (node: TSESTree.Node, name: string, exportName: string) => void;
  readonly defaultPort: (node: TSESTree.Node) => void;
  readonly appDir: (node: TSESTree.Node) => void;
  readonly apiPrefix: (node: TSESTree.Node) => void;
  readonly checkAdjustment: (node: TSESTree.Node) => void;
}

const OWNER_PACKAGE_PREFIXES: Readonly<Record<OwnerPackage, string>> = {
  "host-runtime": "packages/host-runtime/",
  contract: "packages/contract/",
  "leak-scan": "packages/leak-scan/",
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export const ENV_VAR_EXPORT_MAP: ReadonlyMap<string, string> = new Map([
  [ORCA_HOME_ENV, "ORCA_HOME_ENV"],
  [ORCA_DATA_DIR_ENV, "ORCA_DATA_DIR_ENV"],
  [ORCA_STATE_DIR_ENV, "ORCA_STATE_DIR_ENV"],
  [ORCA_LOG_DIR_ENV, "ORCA_LOG_DIR_ENV"],
  [ORCA_PORT_ENV, "ORCA_PORT_ENV"],
  [XDG_CONFIG_HOME_ENV, "XDG_CONFIG_HOME_ENV"],
  [XDG_DATA_HOME_ENV, "XDG_DATA_HOME_ENV"],
  [XDG_STATE_HOME_ENV, "XDG_STATE_HOME_ENV"],
]);

export const RESTRICTED_DEFAULT_PORT = DEFAULT_SERVER_PORT;

const FILE_NAME_SPECS: readonly (readonly [string, string])[] = [
  [CONFIG_FILE_NAME, "CONFIG_FILE_NAME"],
  [OWNER_CREDENTIAL_FILE_NAME, "OWNER_CREDENTIAL_FILE_NAME"],
  [PRIVATE_GITLEAKS_CONFIG_FILE_NAME, "PRIVATE_GITLEAKS_CONFIG_FILE_NAME"],
];

const FILE_NAME_MATCHERS = FILE_NAME_SPECS.map(([fileName, exportName]) => ({
  fileName,
  exportName,
  pattern: new RegExp(
    `(?:^|[/\\\\:\\s"'\`])${escapeRegExp(fileName)}(?:$|[/\\\\:\\s"'\`,.;。，）)])`,
    "u",
  ),
}));

const DEFAULT_PORT_STR = String(DEFAULT_SERVER_PORT);
const DEFAULT_PORT_STRING_RE = new RegExp(
  `(?<![0-9])${DEFAULT_PORT_STR}(?![0-9])`,
  "u",
);

const APP_DIR_SEQUENCES: readonly (readonly string[])[] = [
  getDefaultAppDirSegments("config"),
  getDefaultAppDirSegments("data"),
  getDefaultAppDirSegments("state"),
];
const APP_DIR_MARKER = getDefaultAppDirSegments("config")[1] ?? "";

const APP_DIR_STRING_PATTERNS: readonly RegExp[] = APP_DIR_SEQUENCES.flatMap(
  (segments) => {
    const slashJoined = segments.map(escapeRegExp).join("[/\\\\]+");
    const quotedArgs = segments
      .map((seg) => `["']${escapeRegExp(seg)}["']`)
      .join("\\s*,\\s*");
    return [
      new RegExp(`(?:^|[^A-Za-z0-9_.-])${slashJoined}(?![A-Za-z0-9_-])`, "u"),
      new RegExp(quotedArgs, "u"),
    ];
  },
);

const ESCAPED_API_PREFIX = escapeRegExp(API_PREFIX);
const API_PREFIX_AT_START_RE = new RegExp(`^${ESCAPED_API_PREFIX}(?:/|$)`, "u");
const API_PREFIX_IN_URL_RE = new RegExp(
  `https?://[^/\\s]+${ESCAPED_API_PREFIX}(?:/|$)`,
  "u",
);

const CHECK_ADJUSTMENT_RE = new RegExp(
  `(?:^|[^A-Za-z0-9_-])${escapeRegExp(CHECK_ADJUSTMENT_LABEL)}(?:$|[^A-Za-z0-9_-])`,
  "u",
);

export function resolveSkippedOwner(
  filename: string,
  cwd: string,
): OwnerPackage | null {
  const normalizedFile = filename.replaceAll("\\", "/");
  const normalizedRel = relative(cwd, filename).replaceAll("\\", "/");
  for (const owner of ["host-runtime", "contract", "leak-scan"] as const) {
    const prefix = OWNER_PACKAGE_PREFIXES[owner];
    if (
      normalizedRel.startsWith(prefix) ||
      normalizedFile.startsWith(prefix) ||
      normalizedFile.includes(`/${prefix}`)
    ) {
      return owner;
    }
  }
  return null;
}

export function isModuleSpecifierLiteral(node: TSESTree.Literal): boolean {
  const parent = node.parent;
  return (
    (parent.type === AST_NODE_TYPES.ImportDeclaration && parent.source === node) ||
    (parent.type === AST_NODE_TYPES.ExportNamedDeclaration && parent.source === node) ||
    (parent.type === AST_NODE_TYPES.ExportAllDeclaration && parent.source === node) ||
    (parent.type === AST_NODE_TYPES.ImportExpression && parent.source === node)
  );
}

export function isHandledEnvKeyLiteral(node: TSESTree.Literal, value: string): boolean {
  if (!ENV_VAR_EXPORT_MAP.has(value)) return false;
  const parent = node.parent;
  if (
    parent.type === AST_NODE_TYPES.MemberExpression &&
    parent.computed &&
    parent.property === node
  ) {
    return true;
  }
  return parent.type === AST_NODE_TYPES.Property && parent.key === node;
}

function matchesAppDirSequence(segments: readonly (string | null)[]): boolean {
  for (const target of APP_DIR_SEQUENCES) {
    const limit = segments.length - target.length;
    for (let i = 0; i <= limit; i += 1) {
      if (target.every((part, offset) => segments[i + offset] === part)) {
        return true;
      }
    }
  }
  return false;
}

function extractStaticArgStrings(
  nodes: readonly (TSESTree.Node | null)[],
): readonly (string | null)[] | null {
  let hasAppMarker = false;
  const extracted: (string | null)[] = [];
  for (const item of nodes) {
    const text = item !== null ? extractStaticString(item) : null;
    extracted.push(text);
    if (text !== null && text.includes(APP_DIR_MARKER)) {
      hasAppMarker = true;
    }
  }
  return hasAppMarker ? extracted : null;
}

export function hasSplitAppDirSequence(
  nodes: readonly (TSESTree.Node | null)[],
): boolean {
  if (nodes.length < 2) return false;
  const extracted = extractStaticArgStrings(nodes);
  if (extracted === null) return false;

  const segments: (string | null)[] = [];
  for (const text of extracted) {
    if (text === null) {
      segments.push(null);
      continue;
    }
    if (text.includes(APP_DIR_MARKER) && APP_DIR_STRING_PATTERNS.some((re) => re.test(text))) {
      return false;
    }
    const parts = text.split(/[/\\]+/u).filter((part) => part.length > 0);
    segments.push(...(parts.length > 0 ? parts : [null]));
  }
  return matchesAppDirSequence(segments);
}

function checkHostRuntimeText(
  node: TSESTree.Node,
  texts: readonly string[],
  exactEnvText: string | null,
  report: ConventionReporters,
): void {
  if (exactEnvText !== null) {
    const envExport = ENV_VAR_EXPORT_MAP.get(exactEnvText);
    if (envExport !== undefined) {
      report.envVar(node, exactEnvText, envExport);
      return;
    }
  }
  for (const matcher of FILE_NAME_MATCHERS) {
    if (texts.some((t) => t.includes(matcher.fileName) && matcher.pattern.test(t))) {
      report.fileName(node, matcher.fileName, matcher.exportName);
    }
  }
  if (texts.some((t) => t.includes(DEFAULT_PORT_STR) && DEFAULT_PORT_STRING_RE.test(t))) {
    report.defaultPort(node);
  }
  if (
    texts.some(
      (t) => t.includes(APP_DIR_MARKER) && APP_DIR_STRING_PATTERNS.some((re) => re.test(t)),
    )
  ) {
    report.appDir(node);
  }
}

export function checkTextConventions(params: {
  readonly node: TSESTree.Node;
  readonly texts: readonly string[];
  readonly exactEnvText: string | null;
  readonly skipOwner: OwnerPackage | null;
  readonly report: ConventionReporters;
}): void {
  const { node, texts, exactEnvText, skipOwner, report } = params;
  if (skipOwner !== "host-runtime") {
    checkHostRuntimeText(node, texts, exactEnvText, report);
  }
  if (
    skipOwner !== "contract" &&
    texts.some(
      (t) =>
        t.includes(API_PREFIX) &&
        (API_PREFIX_AT_START_RE.test(t) || API_PREFIX_IN_URL_RE.test(t)),
    )
  ) {
    report.apiPrefix(node);
  }
  if (
    skipOwner !== "leak-scan" &&
    texts.some((t) => t.includes(CHECK_ADJUSTMENT_LABEL) && CHECK_ADJUSTMENT_RE.test(t))
  ) {
    report.checkAdjustment(node);
  }
}
