import type { z } from "zod";

/**
 * 把外部输入的 JSON 文本先按 unknown 解析，再交给 Zod schema 校验，
 * 避免 JSON.parse 返回的 any 漏进代码（ADR 0003）。
 */
export function parseJson<T>(raw: string, schema: z.ZodType<T>): T {
  const data: unknown = JSON.parse(raw);
  return schema.parse(data);
}
