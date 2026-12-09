import { z } from "zod";
import {
  collectReferencedStringLiterals,
  isProductSourceForKeyScan,
  type I18nViolation,
  type ParsedMessageEntry,
} from "./ast-inspect.ts";

const FileTextSchema = z.string();
const READ_CONCURRENCY = 32;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function buildKeyPrefilterRegex(keys: readonly string[]): RegExp | null {
  if (keys.length === 0 || keys.some((key) => key.includes("\\"))) return null;
  return new RegExp(keys.map(escapeRegExp).join("|"), "u");
}

function mayContainKeyReference(raw: string, keyPrefilter: RegExp | null): boolean {
  if (keyPrefilter === null) return true;
  if (
    raw.includes("\\u") ||
    raw.includes("\\x") ||
    raw.includes("\\\n") ||
    raw.includes("\\\r")
  ) {
    return true;
  }
  return keyPrefilter.test(raw);
}

async function readProductFilesConcurrently(
  productFiles: readonly string[],
  readTrackedFileText: (filePath: string) => Promise<string | null>,
): Promise<readonly (string | null)[]> {
  const results = new Array<string | null>(productFiles.length);
  for (let start = 0; start < productFiles.length; start += READ_CONCURRENCY) {
    const batch = productFiles.slice(start, start + READ_CONCURRENCY);
    const batchTexts = await Promise.all(batch.map((filePath) => readTrackedFileText(filePath)));
    for (let offset = 0; offset < batchTexts.length; offset += 1) {
      results[start + offset] = batchTexts[offset] ?? null;
    }
  }
  return results;
}

export async function checkUnusedI18nKeys(
  sortedFiles: readonly string[],
  allZhKeys: ReadonlyMap<string, ParsedMessageEntry>,
  readTrackedFileText: (filePath: string) => Promise<string | null>,
  violations: I18nViolation[],
): Promise<number> {
  const productFiles = sortedFiles.filter(isProductSourceForKeyScan);
  if (allZhKeys.size === 0) return productFiles.length;

  const remainingKeys = new Set(allZhKeys.keys());
  const keyPrefilter = buildKeyPrefilterRegex([...remainingKeys]);
  const fileTexts = await readProductFilesConcurrently(productFiles, readTrackedFileText);

  for (let idx = 0; idx < productFiles.length; idx += 1) {
    if (remainingKeys.size === 0) break;
    const filePath = productFiles[idx];
    const raw = fileTexts[idx];
    if (filePath === undefined || raw === null || raw === undefined) continue;
    if (!mayContainKeyReference(raw, keyPrefilter)) continue;
    for (const literal of collectReferencedStringLiterals(filePath, FileTextSchema.parse(raw))) {
      remainingKeys.delete(literal);
    }
  }
  for (const [key, entry] of allZhKeys.entries()) {
    if (remainingKeys.has(key)) {
      violations.push({
        file: entry.file,
        line: entry.line,
        message: `词典键 "${key}" 未在 apps/ 或 packages/ 产品源码中使用；请从 zh-CN 与 en 同步删除未用键，或在产品代码中引用它。`,
      });
    }
  }
  return productFiles.length;
}
