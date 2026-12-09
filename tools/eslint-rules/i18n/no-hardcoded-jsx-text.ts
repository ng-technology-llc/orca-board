import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { createOrcaRule } from "../core/rule-creator.ts";

type MessageId =
  | "hardcodedJsxText"
  | "hardcodedJsxAttribute"
  | "unlocalizedJsxText"
  | "unlocalizedJsxAttribute"
  | "unlocalizedJsxSpread";

type RuleContext = Readonly<TSESLint.RuleContext<MessageId, []>>;

const LOCALIZED_JSX_ATTRIBUTES: readonly string[] = [
  "placeholder",
  "title",
  "aria-label",
  "alt",
  "children",
];
const LOCALIZED_JSX_ATTRIBUTE_SET = new Set<string>(LOCALIZED_JSX_ATTRIBUTES);

const BRAND_SYMBOL_PREFIX = "__@ORCA_LOCALIZED_TEXT_BRAND@";
const OFFICIAL_BRAND_FILE_SUFFIX = "/packages/i18n/src/types.ts";

function getJsxAttributeName(attr: TSESTree.JSXAttribute): string | null {
  return attr.name.type === AST_NODE_TYPES.JSXIdentifier ? attr.name.name : null;
}

function isStringOrTemplateExpression(expr: TSESTree.Expression): boolean {
  if (expr.type === AST_NODE_TYPES.Literal && typeof expr.value === "string") {
    return true;
  }
  return expr.type === AST_NODE_TYPES.TemplateLiteral;
}

function isOfficialBrandProperty(prop: ts.Symbol, checker: ts.TypeChecker): boolean {
  if (!String(prop.escapedName).startsWith(BRAND_SYMBOL_PREFIX)) return false;
  const propType = checker.getTypeOfSymbol(prop);
  if (!propType.isStringLiteral() || propType.value !== "LocalizedText") return false;
  const decl = prop.valueDeclaration ?? prop.declarations?.[0];
  const declFile = decl?.getSourceFile().fileName.replace(/\\/gu, "/");
  return declFile !== undefined && declFile.endsWith(OFFICIAL_BRAND_FILE_SUFFIX);
}

function isOfficialLocalizedTextBrand(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (!type.isIntersection()) return false;
  const hasStringPart = type.types.some(
    (part) => (part.flags & ts.TypeFlags.StringLike) !== 0,
  );
  if (!hasStringPart) return false;
  return checker
    .getPropertiesOfType(type)
    .some((prop) => isOfficialBrandProperty(prop, checker));
}

function isAnyOrUnknown(type: ts.Type): boolean {
  return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;
}

function containsUnlocalizedStringType(
  type: ts.Type,
  checker: ts.TypeChecker,
  seen: Set<ts.Type>,
): boolean {
  if (seen.has(type)) return false;
  seen.add(type);

  if (type.isUnion()) {
    return type.types.some((member) =>
      containsUnlocalizedStringType(member, checker, seen),
    );
  }
  if (isOfficialLocalizedTextBrand(type, checker)) return false;
  if ((type.flags & ts.TypeFlags.StringLike) !== 0) return true;
  if (type.isIntersection()) {
    return type.types.some((part) => (part.flags & ts.TypeFlags.StringLike) !== 0);
  }
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const elementType = type.getNumberIndexType();
    return (
      elementType !== undefined &&
      containsUnlocalizedStringType(elementType, checker, seen)
    );
  }
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);
    return (
      constraint !== undefined &&
      containsUnlocalizedStringType(constraint, checker, seen)
    );
  }
  return false;
}

function isUnsafeSpreadValueType(type: ts.Type, checker: ts.TypeChecker): boolean {
  return isAnyOrUnknown(type) || containsUnlocalizedStringType(type, checker, new Set());
}

interface SpreadCheckParams {
  readonly context: RuleContext;
  readonly node: TSESTree.JSXSpreadAttribute;
  readonly tsNode: ts.Node;
  readonly type: ts.Type;
  readonly checker: ts.TypeChecker;
  readonly seen: Set<ts.Type>;
  readonly reportedAttrs: Set<string>;
  readonly state: { reportedSpread: boolean };
}

function reportSpreadOnce(params: SpreadCheckParams): void {
  if (params.state.reportedSpread) return;
  params.state.reportedSpread = true;
  params.context.report({ node: params.node, messageId: "unlocalizedJsxSpread" });
}

function checkSpreadNamedAttributes(params: SpreadCheckParams): void {
  for (const attrName of LOCALIZED_JSX_ATTRIBUTES) {
    if (params.reportedAttrs.has(attrName)) continue;
    const prop = params.checker.getPropertyOfType(params.type, attrName);
    if (prop === undefined) continue;
    const propType = params.checker.getTypeOfSymbolAtLocation(prop, params.tsNode);
    if (isUnsafeSpreadValueType(propType, params.checker)) {
      params.reportedAttrs.add(attrName);
      params.context.report({
        node: params.node,
        messageId: "unlocalizedJsxAttribute",
        data: { attr: attrName },
      });
    }
  }
}

function checkSpreadObjectType(params: SpreadCheckParams): void {
  const { type, checker, seen } = params;
  if (seen.has(type)) return;
  seen.add(type);
  if ((type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) !== 0) {
    return;
  }
  if (type.isUnion()) {
    for (const member of type.types) checkSpreadObjectType({ ...params, type: member });
    return;
  }
  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);
    if (constraint !== undefined) checkSpreadObjectType({ ...params, type: constraint });
    else reportSpreadOnce(params);
    return;
  }
  const stringIndex = type.getStringIndexType();
  if (
    isAnyOrUnknown(type) ||
    (stringIndex !== undefined && isUnsafeSpreadValueType(stringIndex, checker))
  ) {
    reportSpreadOnce(params);
    return;
  }
  checkSpreadNamedAttributes(params);
}

type UnlocalizedCheck = (expr: TSESTree.Expression) => boolean;

function reportJsxAttribute(
  context: RuleContext,
  attrName: string,
  value: TSESTree.JSXAttribute["value"],
  isUnlocalized: UnlocalizedCheck,
): void {
  if (value === null) return;
  if (value.type === AST_NODE_TYPES.Literal && typeof value.value === "string") {
    context.report({ node: value, messageId: "hardcodedJsxAttribute", data: { attr: attrName } });
    return;
  }
  if (value.type !== AST_NODE_TYPES.JSXExpressionContainer) return;
  const expr = value.expression;
  if (expr.type === AST_NODE_TYPES.JSXEmptyExpression) return;
  if (isStringOrTemplateExpression(expr)) {
    context.report({ node: expr, messageId: "hardcodedJsxAttribute", data: { attr: attrName } });
  } else if (isUnlocalized(expr)) {
    context.report({ node: expr, messageId: "unlocalizedJsxAttribute", data: { attr: attrName } });
  }
}

export const noHardcodedJsxTextRule = createOrcaRule<[], MessageId>({
  name: "no-hardcoded-jsx-text",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "禁止在 JSX 正文、属性及展开属性中写死文字或塞入非 LocalizedText 类型的字符串变量（要求启用 TypeScript 类型服务）",
    },
    schema: [],
    messages: {
      hardcodedJsxText:
        "禁止在 JSX 标签内直接写死文字。请把文案放进 packages/i18n/zh-CN/ 与 packages/i18n/en/，并通过 @orca-board/i18n 返回的 LocalizedText 渲染（见 docs/adr/0012-code-standards-layout-docs.md）。",
      hardcodedJsxAttribute:
        "禁止在 JSX 属性 {{attr}} 中直接写死文字。请把文案放进 packages/i18n/zh-CN/ 与 packages/i18n/en/，并传入 @orca-board/i18n 返回的 LocalizedText（见 docs/adr/0012-code-standards-layout-docs.md）。",
      unlocalizedJsxText:
        "放进 JSX 界面的文字必须来自 @orca-board/i18n 词典（LocalizedText 类型），禁止先把普通 string 赋给变量或拼接后再塞进界面。请改为调用翻译函数或把参数类型改为 LocalizedText（见 docs/adr/0012-code-standards-layout-docs.md）。",
      unlocalizedJsxAttribute:
        "JSX 属性 {{attr}} 的值必须来自 @orca-board/i18n 词典（LocalizedText 类型），禁止传入普通 string 变量或拼接字符串。请改为调用翻译函数或把参数类型改为 LocalizedText（见 docs/adr/0012-code-standards-layout-docs.md）。",
      unlocalizedJsxSpread:
        "禁止在 JSX 中展开无法静态确认不含未翻译文字的对象（如 Record<string, string>、Record<string, unknown> 或未约束泛型）。请显式传入具名属性，并将界面文字属性类型限定为 @orca-board/i18n 的 LocalizedText（见 docs/adr/0012-code-standards-layout-docs.md）。",
    },
  },
  create(context) {
    const parserServices = ESLintUtils.getParserServices(context);
    const checker = parserServices.program.getTypeChecker();
    const isUnlocalized: UnlocalizedCheck = (expr) => {
      const tsNode = parserServices.esTreeNodeToTSNodeMap.get(expr);
      return containsUnlocalizedStringType(
        checker.getTypeAtLocation(tsNode),
        checker,
        new Set<ts.Type>(),
      );
    };

    return {
      JSXText(node) {
        if (node.value.trim().length > 0) {
          context.report({ node, messageId: "hardcodedJsxText" });
        }
      },
      JSXAttribute(node) {
        const attrName = getJsxAttributeName(node);
        if (attrName !== null && LOCALIZED_JSX_ATTRIBUTE_SET.has(attrName)) {
          reportJsxAttribute(context, attrName, node.value, isUnlocalized);
        }
      },
      JSXSpreadAttribute(node) {
        const tsNode = parserServices.esTreeNodeToTSNodeMap.get(node.argument);
        checkSpreadObjectType({
          context,
          node,
          tsNode,
          type: checker.getTypeAtLocation(tsNode),
          checker,
          seen: new Set<ts.Type>(),
          reportedAttrs: new Set<string>(),
          state: { reportedSpread: false },
        });
      },
      JSXExpressionContainer(node) {
        const parentType = node.parent.type;
        if (
          parentType !== AST_NODE_TYPES.JSXElement &&
          parentType !== AST_NODE_TYPES.JSXFragment
        ) {
          return;
        }
        const expr = node.expression;
        if (expr.type === AST_NODE_TYPES.JSXEmptyExpression) return;
        if (isStringOrTemplateExpression(expr)) {
          context.report({ node: expr, messageId: "hardcodedJsxText" });
        } else if (isUnlocalized(expr)) {
          context.report({ node: expr, messageId: "unlocalizedJsxText" });
        }
      },
    };
  },
});
