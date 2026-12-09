import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { getObjectPropertyName, getStaticMemberName } from "../core/ast-nodes.ts";
import {
  ENV_VAR_EXPORT_MAP,
  RESTRICTED_DEFAULT_PORT,
  checkTextConventions,
  hasSplitAppDirSequence,
  isHandledEnvKeyLiteral,
  isModuleSpecifierLiteral,
  resolveSkippedOwner,
  type ConventionReporters,
  type OwnerPackage,
} from "./convention-matchers.ts";
import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId =
  | "duplicatedEnvVar"
  | "duplicatedFileName"
  | "duplicatedDefaultPort"
  | "duplicatedAppDir"
  | "duplicatedApiPrefix"
  | "duplicatedCheckAdjustmentLabel";

function reportEnvKey(
  node: TSESTree.Node,
  keyName: string | null,
  skipOwner: OwnerPackage | null,
  report: ConventionReporters,
): void {
  if (skipOwner === "host-runtime" || keyName === null) return;
  const exportName = ENV_VAR_EXPORT_MAP.get(keyName);
  if (exportName !== undefined) {
    report.envVar(node, keyName, exportName);
  }
}

function handleLiteralNode(
  node: TSESTree.Literal,
  skipOwner: OwnerPackage | null,
  report: ConventionReporters,
): void {
  if (isModuleSpecifierLiteral(node)) return;
  if (typeof node.value === "number") {
    if (skipOwner !== "host-runtime" && node.value === RESTRICTED_DEFAULT_PORT) {
      report.defaultPort(node);
    }
    return;
  }
  if (typeof node.value === "string") {
    const exactEnvText = isHandledEnvKeyLiteral(node, node.value) ? null : node.value;
    checkTextConventions({ node, texts: [node.value], exactEnvText, skipOwner, report });
  }
}

function handleTemplateLiteralNode(
  node: TSESTree.TemplateLiteral,
  skipOwner: OwnerPackage | null,
  report: ConventionReporters,
): void {
  const parent = node.parent;
  if (
    node.expressions.length === 0 &&
    parent.type === AST_NODE_TYPES.MemberExpression &&
    parent.computed &&
    parent.property === node
  ) {
    return;
  }
  const texts = node.quasis.map((q) => q.value.cooked ?? q.value.raw);
  const exactEnvText = node.expressions.length === 0 ? (texts[0] ?? null) : null;
  checkTextConventions({ node, texts, exactEnvText, skipOwner, report });
}

export const noDuplicatedConventionsRule = createOrcaRule<[], MessageId>({
  name: "no-duplicated-conventions",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "强制跨程序共享约定（环境变量、配置文件名、默认端口、默认目录、接口前缀、检查调整标签）只在一处定义（ADR 0012）",
    },
    schema: [],
    messages: {
      duplicatedEnvVar:
        '禁止在 @orca-board/host-runtime 之外硬编码共享环境变量 "{{name}}"；请从 @orca-board/host-runtime 导入 {{exportName}} 或改用 resolveRuntimePaths / resolveAccountConfigDir / resolveXdgConfigHome / resolveXdgDataHome / resolveXdgStateHome（ADR 0012）。',
      duplicatedFileName:
        '禁止在 @orca-board/host-runtime 之外写死约定文件名 "{{name}}"；请从 @orca-board/host-runtime 导入 {{exportName}} 或使用 resolveRuntimePaths / resolvePrivateGitleaksConfigFile（ADR 0012）。',
      duplicatedDefaultPort:
        "禁止在 @orca-board/host-runtime 之外写死默认端口；请从 @orca-board/host-runtime 导入 DEFAULT_SERVER_PORT（双语词典示例地址请改用占位符由代码填充，ADR 0012）。",
      duplicatedAppDir:
        "禁止在 @orca-board/host-runtime 之外写死或拼接默认应用目录；请从 @orca-board/host-runtime 导入 resolveRuntimePaths、resolveAccountConfigDir、getDefaultAppDirSegments 或 formatRemoteDefaultPath（ADR 0012）。",
      duplicatedApiPrefix:
        "禁止在 @orca-board/contract 之外写死接口前缀；请从 @orca-board/contract 导入 API_PREFIX（ADR 0012）。",
      duplicatedCheckAdjustmentLabel:
        "禁止在 @orca-board/leak-scan 之外写死检查调整标签名；请从 @orca-board/leak-scan 导入 CHECK_ADJUSTMENT_LABEL（ADR 0012）。",
    },
  },
  create(context) {
    const skipOwner = resolveSkippedOwner(context.filename, context.cwd);
    const report: ConventionReporters = {
      envVar: (node, name, exportName) => {
        context.report({ node, messageId: "duplicatedEnvVar", data: { name, exportName } });
      },
      fileName: (node, name, exportName) => {
        context.report({ node, messageId: "duplicatedFileName", data: { name, exportName } });
      },
      defaultPort: (node) => { context.report({ node, messageId: "duplicatedDefaultPort" }); },
      appDir: (node) => { context.report({ node, messageId: "duplicatedAppDir" }); },
      apiPrefix: (node) => { context.report({ node, messageId: "duplicatedApiPrefix" }); },
      checkAdjustment: (node) => { context.report({ node, messageId: "duplicatedCheckAdjustmentLabel" }); },
    };
    const checkSequence = (node: TSESTree.Node, items: readonly (TSESTree.Node | null)[]): void => {
      if (skipOwner !== "host-runtime" && hasSplitAppDirSequence(items)) {
        report.appDir(node);
      }
    };
    return {
      MemberExpression: (node) => { reportEnvKey(node, getStaticMemberName(node), skipOwner, report); },
      Property: (node) => { reportEnvKey(node, getObjectPropertyName(node), skipOwner, report); },
      Literal: (node) => { handleLiteralNode(node, skipOwner, report); },
      TemplateLiteral: (node) => { handleTemplateLiteralNode(node, skipOwner, report); },
      CallExpression: (node) => { checkSequence(node, node.arguments); },
      ArrayExpression: (node) => { checkSequence(node, node.elements); },
    };
  },
});
