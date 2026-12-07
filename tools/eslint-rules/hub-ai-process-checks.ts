import {
  AST_NODE_TYPES,
  type ParserServicesWithTypeInformation,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { getObjectPropertyName, getStaticMemberName } from "./ast-helpers.ts";
import { HERDR_CLIENT_ORIGINS } from "./hub-ai-dispatch-checks.ts";
import {
  typeMatchesOrigin,
  unwrapExpression,
  walkAstSubtree,
} from "./hub-boundary-helpers.ts";
import { resolveStaticStringValues } from "./hub-boundary-static-eval.ts";

const CHILD_PROCESS_MODULES: ReadonlySet<string> = new Set([
  "node:child_process",
  "child_process",
]);

const CHILD_PROCESS_SPAWN_FNS: ReadonlySet<string> = new Set([
  "spawn",
  "spawnSync",
  "execFile",
  "execFileSync",
  "fork",
]);

const CHILD_PROCESS_SHELL_FNS: ReadonlySet<string> = new Set([
  "exec",
  "execSync",
]);

const AI_COMMAND_BASENAMES: ReadonlySet<string> = new Set([
  "claude",
  "agy",
  "codex",
  "cswap",
  "agy-swap",
]);

const HERDR_COMMAND_BASENAMES: ReadonlySet<string> = new Set([
  "hc",
  "herdr",
  "herdr-core",
]);

const FORBIDDEN_HERDR_SUBCOMMANDS: ReadonlySet<string> = new Set([
  "run",
  "send",
  "keys",
]);

const SHELL_COMMAND_BASENAMES: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
]);

const SHELL_AI_OR_HERDR_RE =
  /(?:^|[;&|(\s`"'])(?:(?:[^\s;&|`"']*\/)?(?:claude|agy|codex|cswap|agy-swap)|(?:[^\s;&|`"']*\/)?(?:hc|herdr|herdr-core)\s+(?:run|send|keys))(?:\s|$|[;&|)`"'])/u;

export interface ChildProcessBindings {
  readonly namespaces: ReadonlySet<string>;
  readonly spawnFns: ReadonlySet<string>;
  readonly shellFns: ReadonlySet<string>;
}

function classifyCpFnName(name: string): "spawn" | "shell" | null {
  if (CHILD_PROCESS_SPAWN_FNS.has(name)) return "spawn";
  if (CHILD_PROCESS_SHELL_FNS.has(name)) return "shell";
  return null;
}

function addCpFnBinding(
  fnKind: "spawn" | "shell" | null,
  localName: string,
  spawnFns: Set<string>,
  shellFns: Set<string>,
): void {
  if (fnKind === "spawn") spawnFns.add(localName);
  if (fnKind === "shell") shellFns.add(localName);
}

function recordChildProcessImport(
  decl: TSESTree.ImportDeclaration,
  namespaces: Set<string>,
  spawnFns: Set<string>,
  shellFns: Set<string>,
): void {
  if (typeof decl.source.value !== "string" || !CHILD_PROCESS_MODULES.has(decl.source.value)) {
    return;
  }
  for (const spec of decl.specifiers) {
    if (
      spec.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
      spec.type === AST_NODE_TYPES.ImportDefaultSpecifier
    ) {
      namespaces.add(spec.local.name);
      continue;
    }
    const importedName =
      spec.imported.type === AST_NODE_TYPES.Identifier
        ? spec.imported.name
        : spec.imported.value;
    addCpFnBinding(classifyCpFnName(importedName), spec.local.name, spawnFns, shellFns);
  }
}

function recordPatternCpAliases(
  pattern: TSESTree.ObjectPattern,
  spawnFns: Set<string>,
  shellFns: Set<string>,
): void {
  for (const prop of pattern.properties) {
    if (prop.type !== AST_NODE_TYPES.Property || prop.value.type !== AST_NODE_TYPES.Identifier) {
      continue;
    }
    const keyName = getObjectPropertyName(prop);
    if (keyName !== null) {
      addCpFnBinding(classifyCpFnName(keyName), prop.value.name, spawnFns, shellFns);
    }
  }
}

function recordIdentCpAlias(
  localName: string,
  init: TSESTree.Expression,
  namespaces: ReadonlySet<string>,
  spawnFns: Set<string>,
  shellFns: Set<string>,
): void {
  if (init.type === AST_NODE_TYPES.CallExpression) {
    const firstArg = init.arguments[0];
    if (firstArg !== undefined && firstArg.type === AST_NODE_TYPES.Identifier) {
      if (spawnFns.has(firstArg.name)) spawnFns.add(localName);
      if (shellFns.has(firstArg.name)) shellFns.add(localName);
    }
    return;
  }
  if (
    init.type === AST_NODE_TYPES.MemberExpression &&
    init.object.type === AST_NODE_TYPES.Identifier &&
    namespaces.has(init.object.name)
  ) {
    const member = getStaticMemberName(init);
    if (member !== null) {
      addCpFnBinding(classifyCpFnName(member), localName, spawnFns, shellFns);
    }
  }
}

export function collectChildProcessBindings(program: TSESTree.Program): ChildProcessBindings {
  const namespaces = new Set<string>();
  const spawnFns = new Set<string>();
  const shellFns = new Set<string>();
  for (const stmt of program.body) {
    if (stmt.type === AST_NODE_TYPES.ImportDeclaration) {
      recordChildProcessImport(stmt, namespaces, spawnFns, shellFns);
    }
  }
  walkAstSubtree(program, (node) => {
    if (node.type !== AST_NODE_TYPES.VariableDeclarator || node.init === null) return;
    const init = unwrapExpression(node.init);
    if (
      node.id.type === AST_NODE_TYPES.ObjectPattern &&
      init.type === AST_NODE_TYPES.Identifier &&
      namespaces.has(init.name)
    ) {
      recordPatternCpAliases(node.id, spawnFns, shellFns);
      return;
    }
    if (node.id.type === AST_NODE_TYPES.Identifier) {
      recordIdentCpAlias(node.id.name, init, namespaces, spawnFns, shellFns);
    }
  });
  return { namespaces, spawnFns, shellFns };
}

function normalizeCommandBasename(raw: string): string {
  const normalized = raw.replace(/\\/gu, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const base = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat)$/u, "");
}

function extractArgArrayStrings(
  argNode: TSESTree.CallExpressionArgument | undefined,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): readonly string[] {
  if (argNode === undefined || argNode.type !== AST_NODE_TYPES.ArrayExpression) {
    return [];
  }
  const values: string[] = [];
  for (const el of argNode.elements) {
    if (el === null || el.type === AST_NODE_TYPES.SpreadElement) continue;
    const resolved = resolveStaticStringValues(el, services, checker);
    if (resolved.kind === "known") values.push(...resolved.values);
  }
  return values;
}

function isForbiddenArgvStrings(
  commandValues: readonly string[],
  argStrings: readonly string[],
): boolean {
  for (const cmd of commandValues) {
    const base = normalizeCommandBasename(cmd);
    if (AI_COMMAND_BASENAMES.has(base)) return true;
    if (
      HERDR_COMMAND_BASENAMES.has(base) &&
      argStrings.some((a) => FORBIDDEN_HERDR_SUBCOMMANDS.has(a))
    ) {
      return true;
    }
    if (
      SHELL_COMMAND_BASENAMES.has(base) &&
      argStrings.some((a) => SHELL_AI_OR_HERDR_RE.test(a))
    ) {
      return true;
    }
  }
  return false;
}

function classifyNamespaceMemberCall(
  callee: TSESTree.MemberExpression,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): "spawn" | "shell" | "dynamic" | null {
  const member = getStaticMemberName(callee);
  if (member !== null) {
    return classifyCpFnName(member);
  }
  if (!callee.computed) return null;
  const keyRes = resolveStaticStringValues(callee.property, services, checker);
  if (keyRes.kind === "dynamic") return "dynamic";
  if (keyRes.values.some((v) => CHILD_PROCESS_SPAWN_FNS.has(v))) return "spawn";
  if (keyRes.values.some((v) => CHILD_PROCESS_SHELL_FNS.has(v))) return "shell";
  return null;
}

export function classifyChildProcessCall(
  node: TSESTree.CallExpression,
  bindings: ChildProcessBindings,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): "spawn" | "shell" | "dynamic" | null {
  const callee = unwrapExpression(node.callee);
  if (callee.type === AST_NODE_TYPES.Identifier) {
    if (bindings.spawnFns.has(callee.name)) return "spawn";
    if (bindings.shellFns.has(callee.name)) return "shell";
    return null;
  }
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    bindings.namespaces.has(callee.object.name)
  ) {
    return classifyNamespaceMemberCall(callee, services, checker);
  }
  return null;
}

export function inspectChildProcessArgs(
  kind: "spawn" | "shell",
  node: TSESTree.CallExpression,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): boolean {
  const cmdArg = node.arguments[0];
  if (cmdArg === undefined || cmdArg.type === AST_NODE_TYPES.SpreadElement) return false;
  const cmdRes = resolveStaticStringValues(cmdArg, services, checker);
  if (cmdRes.kind !== "known") return false;
  if (kind === "shell") {
    return cmdRes.values.some((cmd) => SHELL_AI_OR_HERDR_RE.test(cmd));
  }
  const argStrings = extractArgArrayStrings(node.arguments[1], services, checker);
  return isForbiddenArgvStrings(cmdRes.values, argStrings);
}

export function isExecOnMachineForbidden(
  node: TSESTree.CallExpression,
  services: ParserServicesWithTypeInformation,
  checker: ts.TypeChecker,
): boolean {
  const callee = unwrapExpression(node.callee);
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    getStaticMemberName(callee) !== "execOnMachine"
  ) {
    return false;
  }
  const objType = checker.getTypeAtLocation(
    services.esTreeNodeToTSNodeMap.get(callee.object),
  );
  if (!typeMatchesOrigin(objType, checker, HERDR_CLIENT_ORIGINS)) return false;
  const firstArg = node.arguments[0];
  if (firstArg === undefined || firstArg.type !== AST_NODE_TYPES.ObjectExpression) {
    return false;
  }
  const argvProp = firstArg.properties.find(
    (prop): prop is TSESTree.Property =>
      prop.type === AST_NODE_TYPES.Property && getObjectPropertyName(prop) === "argv",
  );
  if (argvProp === undefined || argvProp.value.type !== AST_NODE_TYPES.ArrayExpression) {
    return false;
  }
  const firstEl = argvProp.value.elements[0];
  if (firstEl === null || firstEl === undefined || firstEl.type === AST_NODE_TYPES.SpreadElement) {
    return false;
  }
  const cmdRes = resolveStaticStringValues(firstEl, services, checker);
  if (cmdRes.kind !== "known") return false;
  const restStrings = extractArgArrayStrings(argvProp.value, services, checker).slice(1);
  return isForbiddenArgvStrings(cmdRes.values, restStrings);
}
