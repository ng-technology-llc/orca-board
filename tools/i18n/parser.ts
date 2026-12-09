import ts from "typescript";
import {
  formatPlaceholders,
  getNodeLine,
  isExportedVariableStatement,
  readPropertyName,
  readStaticString,
  unwrapDictionaryObject,
  unwrapExpression,
  validateAndExtractPlaceholders,
  type I18nViolation,
  type ParsedDictionaryModule,
  type ParsedMessageEntry,
} from "./ast-inspect.ts";

const VALID_KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/u;
const VALID_PLURAL_KEYS = new Set(["zero", "one", "two", "few", "many", "other"]);

interface ParseEntryContext {
  readonly file: string;
  readonly featureName: string;
  readonly sourceFile: ts.SourceFile;
  readonly entries: Map<string, ParsedMessageEntry>;
  readonly violations: I18nViolation[];
}

function parsePluralBranch(
  prop: ts.ObjectLiteralElementLike,
  key: string,
  ctx: ParseEntryContext,
  branches: { readonly name: string; readonly text: string }[],
  branchPlaceholders: Map<string, readonly string[]>,
): void {
  const line = getNodeLine(ctx.sourceFile, prop);
  if (!ts.isPropertyAssignment(prop)) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: `复数词条 "${key}" 只允许静态键值（zero/one/two/few/many/other），请改写为字面量属性。`,
    });
    return;
  }
  const branchName = readPropertyName(prop.name);
  if (branchName === null || !VALID_PLURAL_KEYS.has(branchName)) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: `复数词条 "${key}" 含不支持的分支 "${branchName ?? "(computed)"}"；只允许 zero、one、two、few、many、other。`,
    });
    return;
  }
  const text = readStaticString(prop.initializer);
  if (text === null || text.trim().length === 0) {
    ctx.violations.push({
      file: ctx.file,
      line: getNodeLine(ctx.sourceFile, prop.initializer),
      message: `复数词条 "${key}.${branchName}" 必须是非空静态字符串字面量。`,
    });
    return;
  }
  branches.push({ name: branchName, text });
  branchPlaceholders.set(
    branchName,
    validateAndExtractPlaceholders(
      text,
      ctx.file,
      getNodeLine(ctx.sourceFile, prop.initializer),
      `${key}.${branchName}`,
      ctx.violations,
    ),
  );
}

function parsePluralObject(
  obj: ts.ObjectLiteralExpression,
  line: number,
  key: string,
  ctx: ParseEntryContext,
): ParsedMessageEntry | null {
  const branches: { readonly name: string; readonly text: string }[] = [];
  const branchPlaceholders = new Map<string, readonly string[]>();

  for (const prop of obj.properties) {
    parsePluralBranch(prop, key, ctx, branches, branchPlaceholders);
  }
  const otherPlaceholders = branchPlaceholders.get("other");
  if (otherPlaceholders === undefined) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: `复数词条 "${key}" 缺少必需的 "other" 分支；请补齐 other 模板。`,
    });
    return null;
  }
  if (!otherPlaceholders.includes("count")) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: `复数词条 "${key}" 必须包含 "{count}" 占位符以配合 Intl.PluralRules；请补齐 "{count}" 或改为普通字符串。`,
    });
  }
  const expected = otherPlaceholders.join(",");
  for (const [branchName, placeholders] of branchPlaceholders.entries()) {
    if (placeholders.join(",") !== expected) {
      ctx.violations.push({
        file: ctx.file,
        line,
        message: `复数词条 "${key}.${branchName}" 占位符（${formatPlaceholders(placeholders)}）与 other 分支（${formatPlaceholders(otherPlaceholders)}）不一致；请保持各分支占位符相同。`,
      });
    }
  }
  return { key, file: ctx.file, line, placeholders: otherPlaceholders, branches, isPlural: true };
}

function parseSingleProperty(
  prop: ts.ObjectLiteralElementLike,
  ctx: ParseEntryContext,
): void {
  const line = getNodeLine(ctx.sourceFile, prop);
  if (!ts.isPropertyAssignment(prop)) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: '词典功能文件只允许直接声明静态键值，禁止展开或方法写法；请把每条文案写成 "键": "值"。',
    });
    return;
  }
  const key = readPropertyName(prop.name);
  if (key === null) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: "词典键名必须是静态字符串字面量，禁止计算属性名。",
    });
    return;
  }
  const expectedPrefix = `${ctx.featureName}.`;
  if (!VALID_KEY_PATTERN.test(key) || !key.startsWith(expectedPrefix)) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: `词典键 "${key}" 不符合命名规范：必须为 "${expectedPrefix}<lower_snake_case>"（如 "${expectedPrefix}sample_key"），请按所在功能文件名调整前缀。`,
    });
  }
  if (ctx.entries.has(key)) {
    ctx.violations.push({
      file: ctx.file,
      line,
      message: `词典键 "${key}" 在本文件重复定义；请删除重复条目。`,
    });
    return;
  }
  parseEntryValue(key, line, prop.initializer, ctx);
}

function parseEntryValue(
  key: string,
  line: number,
  initializer: ts.Expression,
  ctx: ParseEntryContext,
): void {
  const staticText = readStaticString(initializer);
  if (staticText !== null) {
    if (staticText.trim().length === 0) {
      ctx.violations.push({
        file: ctx.file,
        line,
        message: `词条 "${key}" 的文案不能为空字符串；请填写完整文字。`,
      });
    }
    const placeholders = validateAndExtractPlaceholders(
      staticText,
      ctx.file,
      line,
      key,
      ctx.violations,
    );
    ctx.entries.set(key, {
      key,
      file: ctx.file,
      line,
      placeholders,
      branches: [{ name: "default", text: staticText }],
      isPlural: false,
    });
    return;
  }

  const unwrapped = unwrapExpression(initializer);
  if (ts.isObjectLiteralExpression(unwrapped)) {
    const plural = parsePluralObject(unwrapped, line, key, ctx);
    if (plural !== null) ctx.entries.set(key, plural);
    return;
  }

  ctx.violations.push({
    file: ctx.file,
    line,
    message: `词条 "${key}" 的值必须是静态字符串字面量或复数模板对象（{ other, one? }），禁止函数或动态表达式。`,
  });
}

function findExportedDictionaryObject(
  file: string,
  sourceFile: ts.SourceFile,
  violations: I18nViolation[],
): { readonly exportName: string | null; readonly obj: ts.ObjectLiteralExpression | null } {
  let exportName: string | null = null;
  let obj: ts.ObjectLiteralExpression | null = null;

  for (const stmt of sourceFile.statements) {
    if (!isExportedVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
      const dictObj = unwrapDictionaryObject(decl.initializer);
      if (dictObj === null) continue;
      if (obj !== null) {
        violations.push({
          file,
          line: getNodeLine(sourceFile, decl),
          message: `功能词典文件只能导出一个词典对象（已导出 "${exportName ?? ""}"）；请合并为单一导出。`,
        });
        continue;
      }
      exportName = decl.name.text;
      obj = dictObj;
    }
  }
  return { exportName, obj };
}

/**
 * 解析单个功能词典文件（如 `packages/i18n/zh-CN/errors.ts`），提取导出的静态词条与格式违规。
 */
export function parseDictionaryModule(
  file: string,
  content: string,
  featureName: string,
): ParsedDictionaryModule {
  const sourceFile = ts.createSourceFile(
    file,
    content,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const entries = new Map<string, ParsedMessageEntry>();
  const violations: I18nViolation[] = [];
  const { exportName, obj } = findExportedDictionaryObject(file, sourceFile, violations);

  if (obj === null) {
    violations.push({
      file,
      line: 1,
      message: `未在 ${file} 中找到导出的静态词典对象；请使用 "export const ... = { ... } as const;" 或 "defineTranslation<...>()({ ... })" 导出词典。`,
    });
    return { file, exportName, entries, violations };
  }

  const ctx: ParseEntryContext = { file, featureName, sourceFile, entries, violations };
  for (const prop of obj.properties) {
    parseSingleProperty(prop, ctx);
  }
  return { file, exportName, entries, violations };
}
