import ts from "typescript";
import {
  TOKENS_FILE_REL,
  checkCssDeclaration,
  findStringColorLiterals,
  isFontShorthandProperty,
  isFontSizeProperty,
  isSpacingProperty,
  type StyleTokenViolation,
} from "./style-tokens-css.ts";

const UNIT_LENGTH_RE =
  /(?:^|[\s(,+-])(?:\d+\.?\d*|\.\d+)(?:px|rem|em|pt|pc|cm|mm|in|vw|vh|vmin|vmax|ch|ex|%)\b/iu;
const LEADING_UNIT_RE =
  /^(?:px|rem|em|pt|pc|cm|mm|in|vw|vh|vmin|vmax|ch|ex|%)(?=$|[\s),;])/iu;

function camelToKebab(name: string): string {
  return name.startsWith("--")
    ? name
    : name.replace(/[A-Z]/gu, (ch) => `-${ch.toLowerCase()}`);
}

function getLine(sf: ts.SourceFile, pos: number, lineOffset: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1 + lineOffset;
}

function unwrapParens(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current)) current = current.expression;
  return current;
}

function extractNumericLiteral(expr: ts.Expression): number | null {
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  if (
    ts.isPrefixUnaryExpression(expr) &&
    (expr.operator === ts.SyntaxKind.MinusToken ||
      expr.operator === ts.SyntaxKind.PlusToken) &&
    ts.isNumericLiteral(expr.operand)
  ) {
    const val = Number(expr.operand.text);
    return expr.operator === ts.SyntaxKind.MinusToken ? -val : val;
  }
  return null;
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  return null;
}

interface TsScanContext {
  readonly file: string;
  readonly sf: ts.SourceFile;
  readonly lineOffset: number;
  readonly constObjects: ReadonlyMap<string, ts.ObjectLiteralExpression>;
  readonly checkedObjects: Set<ts.ObjectLiteralExpression>;
  readonly handledLiterals: Set<ts.Node>;
  readonly violations: StyleTokenViolation[];
}

function reportNumericStyleViolation(
  ctx: TsScanContext,
  line: number,
  cssProp: string,
  num: number,
): void {
  const raw = String(num);
  if (isFontSizeProperty(cssProp) || isFontShorthandProperty(cssProp)) {
    ctx.violations.push({
      file: ctx.file, line, value: raw,
      message: `内联样式 "${cssProp}: ${raw}" 不能写数值字号；请改用 ${TOKENS_FILE_REL} 中的 var(--font-size-*) 或全局关键字。`,
    });
    return;
  }
  if (isSpacingProperty(cssProp) && num !== 0) {
    ctx.violations.push({
      file: ctx.file, line, value: raw,
      message: `内联样式 "${cssProp}: ${raw}" 不能写非零数值间距；请改用 ${TOKENS_FILE_REL} 中的 var(--space-*) 或 0。`,
    });
  }
}

function checkTemplateStyleValue(
  ctx: TsScanContext,
  cssProp: string,
  expr: ts.TemplateExpression,
): void {
  if (!isFontSizeProperty(cssProp) && !isSpacingProperty(cssProp)) return;
  const hasSpanUnit = expr.templateSpans.some((span) =>
    LEADING_UNIT_RE.test(span.literal.text) || UNIT_LENGTH_RE.test(span.literal.text),
  );
  if (!UNIT_LENGTH_RE.test(expr.head.text) && !hasSpanUnit) return;
  const line = getLine(ctx.sf, expr.getStart(ctx.sf), ctx.lineOffset);
  const group = isFontSizeProperty(cssProp) ? "--font-size-*" : "--space-*";
  ctx.violations.push({
    file: ctx.file, line, value: expr.getText(ctx.sf),
    message: `内联样式 "${cssProp}" 禁止拼接带单位字面长度；请改用 ${TOKENS_FILE_REL} 中的 var(${group})。`,
  });
}

function checkStylePropValue(
  ctx: TsScanContext,
  cssProp: string,
  expr: ts.Expression,
): void {
  const inner = unwrapParens(expr);
  const line = getLine(ctx.sf, inner.getStart(ctx.sf), ctx.lineOffset);
  if (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
    ctx.handledLiterals.add(inner);
    ctx.violations.push(...checkCssDeclaration(ctx.file, line, cssProp, inner.text));
    return;
  }
  const num = extractNumericLiteral(inner);
  if (num !== null) {
    reportNumericStyleViolation(ctx, line, cssProp, num);
    return;
  }
  if (ts.isConditionalExpression(inner)) {
    checkStylePropValue(ctx, cssProp, inner.whenTrue);
    checkStylePropValue(ctx, cssProp, inner.whenFalse);
    return;
  }
  if (ts.isTemplateExpression(inner)) checkTemplateStyleValue(ctx, cssProp, inner);
}

function checkStyleObjectLiteral(
  ctx: TsScanContext,
  obj: ts.ObjectLiteralExpression,
): void {
  if (ctx.checkedObjects.has(obj)) return;
  ctx.checkedObjects.add(obj);
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const rawName = getPropertyNameText(prop.name);
    if (rawName === null) continue;
    const cssProp = camelToKebab(rawName);
    if (cssProp.startsWith("--")) {
      const line = getLine(ctx.sf, prop.getStart(ctx.sf), ctx.lineOffset);
      const init = unwrapParens(prop.initializer);
      if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) {
        ctx.handledLiterals.add(init);
      }
      ctx.violations.push({
        file: ctx.file, line, value: cssProp,
        message: `内联样式禁止定义自定义属性 "${cssProp}"；请移到 ${TOKENS_FILE_REL}。`,
      });
      continue;
    }
    checkStylePropValue(ctx, cssProp, prop.initializer);
  }
}

function checkStyleExpr(ctx: TsScanContext, expr: ts.Expression): void {
  const inner = unwrapParens(expr);
  if (ts.isObjectLiteralExpression(inner)) {
    checkStyleObjectLiteral(ctx, inner);
  } else if (ts.isConditionalExpression(inner)) {
    checkStyleExpr(ctx, inner.whenTrue);
    checkStyleExpr(ctx, inner.whenFalse);
  } else if (ts.isIdentifier(inner)) {
    const bound = ctx.constObjects.get(inner.text);
    if (bound !== undefined) checkStyleObjectLiteral(ctx, bound);
  }
}

function checkStyleSetPropertyCall(ctx: TsScanContext, node: ts.CallExpression): void {
  if (
    !ts.isPropertyAccessExpression(node.expression) ||
    node.expression.name.text !== "setProperty" ||
    !ts.isPropertyAccessExpression(node.expression.expression) ||
    node.expression.expression.name.text !== "style" ||
    node.arguments.length < 2
  ) {
    return;
  }
  const propArg = node.arguments[0];
  const valArg = node.arguments[1];
  if (propArg === undefined || valArg === undefined || !ts.isStringLiteral(propArg)) return;
  const cssProp = propArg.text.trim();
  if (cssProp.startsWith("--")) {
    const line = getLine(ctx.sf, node.getStart(ctx.sf), ctx.lineOffset);
    ctx.violations.push({
      file: ctx.file, line, value: cssProp,
      message: `禁止通过 style.setProperty 定义自定义属性 "${cssProp}"；请移到 ${TOKENS_FILE_REL}。`,
    });
    return;
  }
  checkStylePropValue(ctx, cssProp.toLowerCase(), valArg);
}

function checkDomStyleCallOrAssign(ctx: TsScanContext, node: ts.Node): void {
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    ts.isPropertyAccessExpression(node.left.expression) &&
    node.left.expression.name.text === "style"
  ) {
    checkStylePropValue(ctx, camelToKebab(node.left.name.text), node.right);
    return;
  }
  if (ts.isCallExpression(node)) checkStyleSetPropertyCall(ctx, node);
}

function isModuleSpecifier(node: ts.Node): boolean {
  const parent: ts.Node = node.parent;
  return (
    (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) &&
    parent.moduleSpecifier === node
  );
}

function extractStringLikeText(node: ts.Node): string | null {
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateHead(node) ||
    ts.isTemplateMiddle(node) ||
    ts.isTemplateTail(node)
  ) {
    return node.text;
  }
  return null;
}

function checkStringLiteralColors(ctx: TsScanContext, node: ts.Node): void {
  if (ctx.handledLiterals.has(node)) return;
  const text = extractStringLikeText(node);
  if (text === null || isModuleSpecifier(node)) return;
  const matches = findStringColorLiterals(text);
  if (matches.length === 0) return;

  const baseLine = getLine(ctx.sf, node.getStart(ctx.sf), ctx.lineOffset);
  let searchFrom = 0;
  for (const matched of matches) {
    const idx = text.indexOf(matched, searchFrom);
    const extraLines = idx >= 0 ? text.slice(0, idx).split("\n").length - 1 : 0;
    if (idx >= 0) searchFrom = idx + matched.length;
    ctx.violations.push({
      file: ctx.file, line: baseLine + extraLines, value: matched,
      message: `代码字符串里禁止写颜色字面值 "${matched}"；请改用 ${TOKENS_FILE_REL} 中的 --color-* 变量。`,
    });
  }
}

function collectConstObjects(sf: ts.SourceFile): ReadonlyMap<string, ts.ObjectLiteralExpression> {
  const map = new Map<string, ts.ObjectLiteralExpression>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const init = unwrapParens(node.initializer);
      if (ts.isObjectLiteralExpression(init)) map.set(node.name.text, init);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return map;
}

export function checkTsText(
  file: string,
  content: string,
  lineOffset = 0,
): readonly StyleTokenViolation[] {
  const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, scriptKind);
  const ctx: TsScanContext = {
    file, sf, lineOffset,
    constObjects: collectConstObjects(sf),
    checkedObjects: new Set(),
    handledLiterals: new Set(),
    violations: [],
  };

  const walkStyleTargets = (node: ts.Node): void => {
    if (
      ts.isJsxAttribute(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "style" &&
      node.initializer !== undefined &&
      ts.isJsxExpression(node.initializer) &&
      node.initializer.expression !== undefined
    ) {
      checkStyleExpr(ctx, node.initializer.expression);
    } else {
      checkDomStyleCallOrAssign(ctx, node);
    }
    ts.forEachChild(node, walkStyleTargets);
  };

  const walkStrings = (node: ts.Node): void => {
    checkStringLiteralColors(ctx, node);
    ts.forEachChild(node, walkStrings);
  };

  walkStyleTargets(sf);
  walkStrings(sf);
  return ctx.violations;
}
