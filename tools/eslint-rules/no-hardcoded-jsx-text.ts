import {
  AST_NODE_TYPES,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from "@typescript-eslint/utils";
import ts from "typescript";
import { createOrcaRule } from "./rule-creator.ts";

type MessageId =
  | "hardcodedJsxText"
  | "hardcodedJsxAttribute"
  | "unlocalizedJsxText"
  | "unlocalizedJsxAttribute";

type RuleContext = Readonly<TSESLint.RuleContext<MessageId, []>>;

const LOCALIZED_JSX_ATTRIBUTES = new Set<string>([
  "placeholder",
  "title",
  "aria-label",
  "alt",
  "children",
]);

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

function isOfficialBrandProperty(
  prop: ts.Symbol,
  checker: ts.TypeChecker,
): boolean {
  if (!String(prop.escapedName).startsWith(BRAND_SYMBOL_PREFIX)) {
    return false;
  }
  const propType = checker.getTypeOfSymbol(prop);
  if (!propType.isStringLiteral() || propType.value !== "LocalizedText") {
    return false;
  }
  const decl = prop.valueDeclaration ?? prop.declarations?.[0];
  const declFile = decl?.getSourceFile().fileName.replace(/\\/gu, "/");
  return declFile !== undefined && declFile.endsWith(OFFICIAL_BRAND_FILE_SUFFIX);
}

function isOfficialLocalizedTextBrand(
  type: ts.Type,
  checker: ts.TypeChecker,
): boolean {
  if (!type.isIntersection()) {
    return false;
  }
  const hasStringPart = type.types.some(
    (part) => (part.flags & ts.TypeFlags.StringLike) !== 0,
  );
  if (!hasStringPart) {
    return false;
  }
  return checker
    .getPropertiesOfType(type)
    .some((prop) => isOfficialBrandProperty(prop, checker));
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

type UnlocalizedCheck = (expr: TSESTree.Expression) => boolean;

function reportJsxAttribute(
  context: RuleContext,
  attrName: string,
  value: TSESTree.JSXAttribute["value"],
  isUnlocalized: UnlocalizedCheck,
): void {
  if (value === null) return;
  if (value.type === AST_NODE_TYPES.Literal && typeof value.value === "string") {
    context.report({
      node: value,
      messageId: "hardcodedJsxAttribute",
      data: { attr: attrName },
    });
    return;
  }
  if (value.type !== AST_NODE_TYPES.JSXExpressionContainer) return;
  const expr = value.expression;
  if (expr.type === AST_NODE_TYPES.JSXEmptyExpression) return;
  if (isStringOrTemplateExpression(expr)) {
    context.report({
      node: expr,
      messageId: "hardcodedJsxAttribute",
      data: { attr: attrName },
    });
    return;
  }
  if (isUnlocalized(expr)) {
    context.report({
      node: expr,
      messageId: "unlocalizedJsxAttribute",
      data: { attr: attrName },
    });
  }
}

export const noHardcodedJsxTextRule = createOrcaRule<[], MessageId>({
  name: "no-hardcoded-jsx-text",
  meta: {
    type: "problem",
    defaultOptions: [],
    docs: {
      description:
        "禁止在 JSX 正文与 placeholder/title/aria-label/alt 属性中写死文字或塞入非 LocalizedText 类型的字符串变量",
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
    },
  },
  create(context) {
    const parserServices = ESLintUtils.getParserServices(context, true);
    const checker = parserServices.program?.getTypeChecker() ?? null;
    const isUnlocalized: UnlocalizedCheck = (expr) => {
      if (checker === null) return false;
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
        if (attrName !== null && LOCALIZED_JSX_ATTRIBUTES.has(attrName)) {
          reportJsxAttribute(context, attrName, node.value, isUnlocalized);
        }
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
