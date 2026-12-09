import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import {
  GLOBAL_ROOTS,
  extractStaticString,
  getObjectPropertyName,
  getStaticMemberName,
} from "../core/ast-nodes.ts";
import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId = "noTimerWithDispatch" | "noSetIntervalInHub";

const ALL_TIMERS: ReadonlySet<string> = new Set([
  "setTimeout",
  "setInterval",
  "setImmediate",
]);
const TIMER_MODULES: ReadonlySet<string> = new Set([
  "node:timers",
  "timers",
  "node:timers/promises",
  "timers/promises",
]);
const DISPATCH_SPECIFIER_RE = /(?:^|\/)herdr-dispatch(?:\.ts)?$/u;
const HUB_DIR_RE = /(?:^|\/)apps\/server\/src\/service\/hub\//u;
const DISPATCH_PATH_RE =
  /(?:^|\/)apps\/server\/src\/(?:adapters\/herdr-dispatch\.ts$|service\/hub\/runtime\/)/u;

interface PendingTimerHit {
  readonly node: TSESTree.Node;
  readonly name: string;
  readonly isInterval: boolean;
}

function isTimerIdentifierUsage(node: TSESTree.Identifier): boolean {
  const parent = node.parent;
  if (
    parent.type === AST_NODE_TYPES.MemberExpression &&
    !parent.computed &&
    parent.property === node
  ) {
    return false;
  }
  if (
    parent.type === AST_NODE_TYPES.Property &&
    !parent.computed &&
    parent.key === node &&
    parent.value !== node
  ) {
    return false;
  }
  return (
    parent.type !== AST_NODE_TYPES.ImportSpecifier &&
    parent.type !== AST_NODE_TYPES.ImportDefaultSpecifier &&
    parent.type !== AST_NODE_TYPES.ImportNamespaceSpecifier &&
    parent.type !== AST_NODE_TYPES.TSPropertySignature &&
    parent.type !== AST_NODE_TYPES.TSMethodSignature &&
    parent.type !== AST_NODE_TYPES.MethodDefinition &&
    parent.type !== AST_NODE_TYPES.PropertyDefinition
  );
}

function recordTimerImport(
  node: TSESTree.ImportDeclaration,
  timerModuleBindings: Set<string>,
  hits: PendingTimerHit[],
): void {
  if (!TIMER_MODULES.has(node.source.value)) return;
  let importsIntervalOrNamespace = false;
  for (const spec of node.specifiers) {
    if (
      spec.type === AST_NODE_TYPES.ImportNamespaceSpecifier ||
      spec.type === AST_NODE_TYPES.ImportDefaultSpecifier
    ) {
      timerModuleBindings.add(spec.local.name);
      importsIntervalOrNamespace = true;
    } else if (
      spec.imported.type === AST_NODE_TYPES.Identifier &&
      spec.imported.name === "setInterval"
    ) {
      importsIntervalOrNamespace = true;
    }
  }
  hits.push({
    node: node.source,
    name: node.source.value,
    isInterval: importsIntervalOrNamespace,
  });
}

function recordGlobalTimerDestructure(
  node: TSESTree.VariableDeclarator,
  timerModuleBindings: ReadonlySet<string>,
  hits: PendingTimerHit[],
): void {
  if (
    node.id.type !== AST_NODE_TYPES.ObjectPattern ||
    node.init === null ||
    node.init.type !== AST_NODE_TYPES.Identifier ||
    (!GLOBAL_ROOTS.has(node.init.name) && !timerModuleBindings.has(node.init.name))
  ) {
    return;
  }
  for (const prop of node.id.properties) {
    if (prop.type !== AST_NODE_TYPES.Property) continue;
    const propName = getObjectPropertyName(prop);
    if (propName !== null && ALL_TIMERS.has(propName)) {
      hits.push({ node: prop, name: propName, isInterval: propName === "setInterval" });
    }
  }
}

function recordTimerMember(
  node: TSESTree.MemberExpression,
  timerModuleBindings: ReadonlySet<string>,
  hits: PendingTimerHit[],
): void {
  const memberName = getStaticMemberName(node);
  if (memberName === null || !ALL_TIMERS.has(memberName)) return;
  const isTrackedRoot =
    node.object.type === AST_NODE_TYPES.Identifier &&
    (GLOBAL_ROOTS.has(node.object.name) || timerModuleBindings.has(node.object.name));
  const isCallTarget =
    node.parent.type === AST_NODE_TYPES.CallExpression && node.parent.callee === node;
  if (isTrackedRoot || isCallTarget) {
    hits.push({ node, name: memberName, isInterval: memberName === "setInterval" });
  }
}

export const noHubTimerDispatchRule = createOrcaRule<[], MessageId>({
  name: "no-hub-timer-dispatch",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description: "持有派发口的文件禁止使用任何定时器；中枢目录禁止使用 setInterval（ADR 0007、0022）",
    },
    schema: [],
    messages: {
      noTimerWithDispatch:
        '持有派发口（herdr-dispatch）的文件禁止使用任何定时器（检测到 "{{name}}"，ADR 0007 / 0022：定时回调不准直接叫醒 AI）。请把定时逻辑移到不含派发口的独立模块（例如 staged-image-store.ts 或纯调度层）。',
      noSetIntervalInHub:
        '中枢目录（apps/server/src/service/hub/）禁止使用 setInterval 或对 node:timers 做命名空间/默认导入（检测到 "{{name}}"，ADR 0007 / 0021 / 0022）。请改用库中持久化闹钟配合单次调度器（HubTimerScheduler.scheduleOnce），或仅显式具名导入非 setInterval 符号。',
    },
  },
  create(context) {
    const normalizedPath = context.filename.replaceAll("\\", "/");
    const isHubDir = HUB_DIR_RE.test(normalizedPath);
    let holdsDispatch = DISPATCH_PATH_RE.test(normalizedPath);
    const timerModuleBindings = new Set<string>();
    const hits: PendingTimerHit[] = [];

    const checkSpecifier = (source: TSESTree.Node, specifier: string | null): void => {
      if (specifier === null) return;
      if (DISPATCH_SPECIFIER_RE.test(specifier)) holdsDispatch = true;
      if (TIMER_MODULES.has(specifier)) {
        hits.push({ node: source, name: specifier, isInterval: true });
      }
    };

    return {
      ImportDeclaration(node) {
        if (DISPATCH_SPECIFIER_RE.test(node.source.value)) holdsDispatch = true;
        recordTimerImport(node, timerModuleBindings, hits);
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null) checkSpecifier(node.source, node.source.value);
      },
      ExportAllDeclaration(node) {
        checkSpecifier(node.source, node.source.value);
      },
      ImportExpression(node) {
        checkSpecifier(node.source, extractStaticString(node.source));
      },
      Identifier(node) {
        if (ALL_TIMERS.has(node.name) && isTimerIdentifierUsage(node)) {
          hits.push({ node, name: node.name, isInterval: node.name === "setInterval" });
        }
      },
      MemberExpression(node) {
        recordTimerMember(node, timerModuleBindings, hits);
      },
      VariableDeclarator(node) {
        recordGlobalTimerDestructure(node, timerModuleBindings, hits);
      },
      "Program:exit"() {
        if (!holdsDispatch && !isHubDir) return;
        for (const hit of hits) {
          if (holdsDispatch) {
            context.report({ node: hit.node, messageId: "noTimerWithDispatch", data: { name: hit.name } });
          } else if (hit.isInterval) {
            context.report({ node: hit.node, messageId: "noSetIntervalInHub", data: { name: hit.name } });
          }
        }
      },
    };
  },
});
