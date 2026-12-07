import {
  CONTRACT_VERSION,
  baseProcedure,
  contract,
  parseJson,
} from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  OPENAPI_EXPECTED_VERSION,
  OPENAPI_RELATIVE_PATH,
  checkOpenApi,
  generateOpenApiDocument,
  renderOpenApiJson,
} from "./check-openapi.ts";

describe("OpenAPI generation from contract", () => {
  it("generates OpenAPI 3.1.1 with all Segment 1 paths, security schemes, and version", async () => {
    const raw = await renderOpenApiJson(contract, true);
    const doc = parseJson(raw, z.record(z.string(), z.unknown()));
    expect(doc["openapi"]).toBe(OPENAPI_EXPECTED_VERSION);

    const info = z
      .object({ title: z.string(), version: z.string() })
      .parse(doc["info"]);
    expect(info.version).toBe(CONTRACT_VERSION);

    const paths = z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .parse(doc["paths"]);
    expect(Object.keys(paths).sort()).toEqual([
      "/agents",
      "/agents/{agentId}/read",
      "/auth/exchange",
      "/events",
    ]);
    expect(paths["/agents"]?.["get"]).toBeDefined();
    expect(paths["/agents/{agentId}/read"]?.["post"]).toBeDefined();
    expect(paths["/auth/exchange"]?.["post"]).toBeDefined();
    expect(paths["/events"]?.["get"]).toBeDefined();
  });

  it("sets bearerAuth security on protected routes and empty security on exchangeCode", async () => {
    const doc = await generateOpenApiDocument(contract, true);
    const paths = z
      .record(
        z.string(),
        z.record(
          z.string(),
          z.object({
            security: z.array(z.record(z.string(), z.array(z.string()))),
            "x-orca-access": z.unknown(),
          }),
        ),
      )
      .parse(doc["paths"]);

    expect(paths["/agents"]?.["get"]?.security).toEqual([{ bearerAuth: [] }]);
    expect(paths["/agents/{agentId}/read"]?.["post"]?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(paths["/events"]?.["get"]?.security).toEqual([{ bearerAuth: [] }]);
    expect(paths["/auth/exchange"]?.["post"]?.security).toEqual([]);
  });
});

describe("checkOpenApi enforcement", () => {
  it("blocks when the generated OpenAPI file is missing and tells how to fix", async () => {
    const result = await checkOpenApi({
      readSpecText: () => Promise.resolve(null),
    });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]?.path).toBe(OPENAPI_RELATIVE_PATH);
    expect(result.violations[0]?.message).toContain("pnpm run generate:openapi");
  });

  it("blocks when the OpenAPI file drifts from packages/contract", async () => {
    const expected = await renderOpenApiJson(contract, true);
    const tampered = expected.replace("orca-board API", "hand-edited title");
    const result = await checkOpenApi({
      readSpecText: () => Promise.resolve(tampered),
    });
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]?.message).toContain("不一致");
    expect(result.violations[0]?.message).toContain("pnpm run generate:openapi");
  });

  it("blocks when any procedure in the contract omits access metadata", async () => {
    const brokenRouter = {
      leaky: baseProcedure
        .route({ method: "GET", path: "/leaky" })
        .output(z.strictObject({ ok: z.boolean() })),
    };
    const result = await checkOpenApi({
      router: brokenRouter,
      useCommonSchemas: false,
      readSpecText: () => Promise.resolve("{}"),
    });
    expect(result.ok).toBe(false);
    expect(result.violations[0]?.message).toContain(
      "missing valid access metadata",
    );
    expect(result.violations[0]?.message).toContain("defineProcedure");
  });

  it("passes when the OpenAPI file matches the freshly generated output", async () => {
    const expected = await renderOpenApiJson(contract, true);
    const result = await checkOpenApi({
      readSpecText: () => Promise.resolve(expected),
    });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.procedureCount).toBe(4);
    expect(result.contractVersion).toBe(CONTRACT_VERSION);
  });
});
