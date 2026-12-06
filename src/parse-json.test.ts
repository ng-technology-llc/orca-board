import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseJson } from "./parse-json.ts";

const ExternalMessageSchema = z.object({
  id: z.number().int().positive(),
  kind: z.enum(["ready", "done"]),
  summary: z.string().min(1),
});

describe("parseJson", () => {
  it("校验通过时返回带静态类型的对象", () => {
    const result = parseJson(
      '{"id":1,"kind":"ready","summary":"ok"}',
      ExternalMessageSchema,
    );
    expect(result).toEqual({ id: 1, kind: "ready", summary: "ok" });
  });

  it("字段不符合 schema 时抛出 ZodError", () => {
    expect(() =>
      parseJson('{"id":0,"kind":"unknown","summary":""}', ExternalMessageSchema),
    ).toThrow(z.ZodError);
  });

  it("输入不是合法 JSON 时抛出 SyntaxError", () => {
    expect(() => parseJson("{broken", ExternalMessageSchema)).toThrow(SyntaxError);
  });
});
