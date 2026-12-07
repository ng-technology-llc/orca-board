import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  createDefaultSource,
  formatViolationReport,
  generateOpenApiDocument,
  renderOpenApiJson,
  writeOpenApiSpec,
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
      "/auth/one-time-code",
      "/events",
    ]);
  });

  it("sets bearerAuth, x-orca-access, and x-orca-cli on every operation", async () => {
    const doc = await generateOpenApiDocument(contract, true);
    const paths = z
      .record(
        z.string(),
        z.record(
          z.string(),
          z.object({
            security: z.array(z.record(z.string(), z.array(z.string()))),
            "x-orca-access": z.unknown(),
            "x-orca-cli": z.object({ exposeToAiCli: z.boolean() }),
          }),
        ),
      )
      .parse(doc["paths"]);

    expect(paths["/agents"]?.["get"]?.security).toEqual([{ bearerAuth: [] }]);
    expect(paths["/agents"]?.["get"]?.["x-orca-cli"]).toEqual({
      exposeToAiCli: true,
    });
    expect(paths["/auth/one-time-code"]?.["post"]?.security).toEqual([
      { bearerAuth: [] },
    ]);
    expect(paths["/auth/one-time-code"]?.["post"]?.["x-orca-cli"]).toEqual({
      exposeToAiCli: false,
    });
    expect(paths["/auth/exchange"]?.["post"]?.security).toEqual([]);
    expect(paths["/events"]?.["get"]?.["x-orca-cli"]).toEqual({
      exposeToAiCli: false,
    });
  });
});

describe("checkOpenApi enforcement", () => {
  it("blocks missing, drifted, untracked, and invalid-metadata specs", async () => {
    const missing = await checkOpenApi({
      readSpecText: () => Promise.resolve(null),
    });
    expect(missing.ok).toBe(false);
    expect(missing.violations[0]?.path).toBe(OPENAPI_RELATIVE_PATH);

    const expected = await renderOpenApiJson(contract, true);
    const tampered = expected.replace("orca-board API", "hand-edited title");
    const drifted = await checkOpenApi({
      readSpecText: () => Promise.resolve(tampered),
    });
    expect(drifted.ok).toBe(false);
    expect(formatViolationReport(drifted.violations)).toContain("不一致");

    const untracked = await checkOpenApi({
      isSpecTracked: () => Promise.resolve(false),
      readSpecText: () => Promise.resolve(expected),
    });
    expect(untracked.ok).toBe(false);
    expect(untracked.violations[0]?.message).toContain("git add");

    const brokenRouter = {
      leaky: baseProcedure
        .route({ method: "GET", path: "/leaky" })
        .output(z.strictObject({ ok: z.boolean() })),
    };
    const invalidMeta = await checkOpenApi({
      router: brokenRouter,
      useCommonSchemas: false,
      readSpecText: () => Promise.resolve("{}"),
    });
    expect(invalidMeta.ok).toBe(false);
    await expect(
      writeOpenApiSpec(tmpdir(), OPENAPI_RELATIVE_PATH, brokenRouter),
    ).rejects.toThrow(/拒绝生成 OpenAPI/u);
  });

  it("verifies real git repo tracking, writeOpenApiSpec, and drift end-to-end", async () => {
    const realRepoCheck = await checkOpenApi(createDefaultSource(process.cwd()));
    expect(realRepoCheck.ok).toBe(true);
    expect(realRepoCheck.procedureCount).toBe(5);

    const dir = await mkdtemp(join(tmpdir(), "orca-openapi-e2e-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir });
      await writeOpenApiSpec(dir);

      const beforeAdd = await checkOpenApi(createDefaultSource(dir));
      expect(beforeAdd.ok).toBe(false);
      expect(beforeAdd.violations[0]?.message).toContain("尚未纳入 git 跟踪");

      execFileSync("git", ["add", OPENAPI_RELATIVE_PATH], { cwd: dir });
      const afterAdd = await checkOpenApi(createDefaultSource(dir));
      expect(afterAdd.ok).toBe(true);

      await writeFile(join(dir, OPENAPI_RELATIVE_PATH), "{}\n", "utf8");
      const afterTamper = await checkOpenApi(createDefaultSource(dir));
      expect(afterTamper.ok).toBe(false);
      expect(afterTamper.violations[0]?.message).toContain("不一致");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
