import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_NOT_FOUND_ERROR,
  CONTRACT_VERSION,
  PAIRING_EXCHANGE_RATE_LIMIT,
  RATE_LIMITED_ERROR,
  computeContractVersion,
  contract,
  defineProcedure,
  sha256Hex,
  type AnyContractRouter,
  type ProcedureAccess,
  type ProcedureRateLimit,
} from "../index.ts";

function makePingRouter(options?: {
  readonly method?: "GET" | "POST";
  readonly path?: `/${string}`;
  readonly access?: ProcedureAccess;
  readonly exposeToAiCli?: boolean;
  readonly rateLimit?: ProcedureRateLimit;
  readonly input?: z.ZodType;
  readonly output?: z.ZodType;
  readonly withNotFound?: boolean;
}): AnyContractRouter {
  const proc = defineProcedure({
    method: options?.method ?? "POST",
    path: options?.path ?? "/ping",
    summary: "Ping",
    description: "Ping",
    tags: ["ping"],
    access: options?.access ?? { auth: "bearer", allowedIdentities: ["owner"] },
    cli: { exposeToAiCli: options?.exposeToAiCli ?? false },
    ...(options?.rateLimit !== undefined
      ? { rateLimit: options.rateLimit }
      : {}),
  });
  const withErrors =
    options?.withNotFound === true
      ? proc.errors(AGENT_NOT_FOUND_ERROR)
      : options?.rateLimit !== undefined
        ? proc.errors(RATE_LIMITED_ERROR)
        : proc;
  return {
    ping: withErrors
      .input(options?.input ?? z.strictObject({ n: z.number().int() }))
      .output(options?.output ?? z.strictObject({ ok: z.boolean() })),
  };
}

describe("sha256Hex standard vectors and block boundaries", () => {
  it("matches node:crypto sha256 across empty, short, UTF-8, and 55/56/64/128-byte boundaries", () => {
    const inputs = [
      "",
      "abc",
      "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(63),
      "a".repeat(64),
      "a".repeat(65),
      "a".repeat(119),
      "a".repeat(120),
      "a".repeat(128),
      "orca-board 跨电脑项目与版本号测试 🚀",
    ];
    for (const text of inputs) {
      const expected = createHash("sha256").update(text, "utf8").digest("hex");
      expect(sha256Hex(text)).toBe(expected);
    }
  });
});

describe("computeContractVersion sensitivity", () => {
  it("produces a deterministic v1-<16 hex> version sensitive to route, access, cli, input, output, and errors", () => {
    expect(CONTRACT_VERSION).toMatch(/^v1-[0-9a-f]{16}$/u);
    expect(computeContractVersion(contract)).toBe(CONTRACT_VERSION);

    const baseVer = computeContractVersion(makePingRouter());
    const variants: readonly AnyContractRouter[] = [
      makePingRouter({ method: "GET" }),
      makePingRouter({ path: "/ping-v2" }),
      makePingRouter({ access: { auth: "bearer", allowedIdentities: ["owner", "role"] } }),
      makePingRouter({
        access: { auth: "bearer", allowedIdentities: ["owner", "role"] },
        exposeToAiCli: true,
      }),
      makePingRouter({ input: z.strictObject({ n: z.string() }) }),
      makePingRouter({ output: z.strictObject({ ok: z.boolean(), seq: z.number().int() }) }),
      makePingRouter({ withNotFound: true }),
      makePingRouter({ rateLimit: PAIRING_EXCHANGE_RATE_LIMIT }),
    ];

    const versions = new Set([baseVer]);
    for (const variant of variants) {
      const ver = computeContractVersion(variant);
      expect(ver).not.toBe(baseVer);
      versions.add(ver);
    }
    expect(versions.size).toBe(variants.length + 1);
  });
});
