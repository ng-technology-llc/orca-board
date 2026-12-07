import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  CONTRACT_COMMON_SCHEMAS,
  CONTRACT_VERSION_HEADER,
  computeContractVersion,
  contract,
  listContractProcedures,
  validateContractMetadata,
  type AnyContractRouter,
} from "@orca-board/contract";
import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import {
  listGitTrackedFiles,
  readRepoTrackedFileText,
  runCliIfMain,
} from "./check-shared.ts";

export const OPENAPI_RELATIVE_PATH = "docs/reference/openapi.json";
export const OPENAPI_EXPECTED_VERSION = "3.1.1";

export interface OpenApiViolation {
  readonly path: string;
  readonly message: string;
}

export interface OpenApiCheckSource {
  readonly specPath?: string;
  readonly router?: AnyContractRouter;
  readonly useCommonSchemas?: boolean;
  readonly isSpecTracked?: () => Promise<boolean>;
  readonly readSpecText: () => Promise<string | null>;
}

export interface OpenApiCheckResult {
  readonly ok: boolean;
  readonly specPath: string;
  readonly contractVersion: string;
  readonly procedureCount: number;
  readonly violations: readonly OpenApiViolation[];
}

export async function generateOpenApiDocument(
  router: AnyContractRouter = contract,
  useCommonSchemas = router === contract,
): Promise<Record<string, unknown>> {
  const generator = new OpenAPIGenerator({
    schemaConverters: [new ZodToJsonSchemaConverter()],
  });
  const version = computeContractVersion(router);
  const spec = await generator.generate(router, {
    info: {
      title: "orca-board API",
      version,
      description: `Generated from packages/contract. Every request must send ${CONTRACT_VERSION_HEADER}: ${version}. Do not edit manually; run pnpm run generate:openapi.`,
    },
    ...(useCommonSchemas
      ? {
          commonSchemas: {
            ...CONTRACT_COMMON_SCHEMAS,
            UndefinedError: { error: "UndefinedError" as const },
          },
        }
      : {}),
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
        },
      },
    },
  });
  return spec;
}

export async function renderOpenApiJson(
  router: AnyContractRouter = contract,
  useCommonSchemas = router === contract,
): Promise<string> {
  const doc = await generateOpenApiDocument(router, useCommonSchemas);
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function findFirstDiffLine(expected: string, actual: string): number {
  const expectedLines = expected.split("\n");
  const actualLines = actual.split("\n");
  const limit = Math.max(expectedLines.length, actualLines.length);
  for (let i = 0; i < limit; i += 1) {
    if (expectedLines[i] !== actualLines[i]) {
      return i + 1;
    }
  }
  return 1;
}

function buildFailureResult(
  specPath: string,
  contractVersion: string,
  procedureCount: number,
  violations: readonly OpenApiViolation[],
): OpenApiCheckResult {
  return {
    ok: false,
    specPath,
    contractVersion,
    procedureCount,
    violations,
  };
}

export async function checkOpenApi(
  source: OpenApiCheckSource,
): Promise<OpenApiCheckResult> {
  const specPath = source.specPath ?? OPENAPI_RELATIVE_PATH;
  const router = source.router ?? contract;
  const useCommonSchemas = source.useCommonSchemas ?? router === contract;
  const contractVersion = computeContractVersion(router);
  const procedureCount = listContractProcedures(router).length;

  const metadataViolations = validateContractMetadata(router);
  if (metadataViolations.length > 0) {
    return buildFailureResult(
      specPath,
      contractVersion,
      procedureCount,
      metadataViolations.map((v) => ({
        path: `packages/contract (${v.procedure})`,
        message: `${v.message}。请在 packages/contract 中通过 defineProcedure 声明完整元数据后再运行 pnpm run generate:openapi。`,
      })),
    );
  }

  if (source.isSpecTracked !== undefined) {
    const tracked = await source.isSpecTracked();
    if (!tracked) {
      return buildFailureResult(specPath, contractVersion, procedureCount, [
        {
          path: specPath,
          message: `OpenAPI 文档 ${specPath} 尚未纳入 git 跟踪；请运行 pnpm run generate:openapi 并执行 git add ${specPath} 后再提交。`,
        },
      ]);
    }
  }

  const expected = await renderOpenApiJson(router, useCommonSchemas);
  const actual = await source.readSpecText();
  if (actual === null) {
    return buildFailureResult(specPath, contractVersion, procedureCount, [
      {
        path: specPath,
        message: `缺少从接口清单生成的 OpenAPI 文档 ${specPath}；请运行 pnpm run generate:openapi 重新生成并提交。`,
      },
    ]);
  }

  if (actual !== expected) {
    const diffLine = findFirstDiffLine(expected, actual);
    return buildFailureResult(specPath, contractVersion, procedureCount, [
      {
        path: specPath,
        message: `${specPath} 与 packages/contract 生成结果不一致（首个差异在第 ${String(diffLine)} 行）；请勿手改生成物，运行 pnpm run generate:openapi 重新生成后提交。`,
      },
    ]);
  }

  return {
    ok: true,
    specPath,
    contractVersion,
    procedureCount,
    violations: [],
  };
}

export function createDefaultSource(
  cwd: string,
  specPath = OPENAPI_RELATIVE_PATH,
): OpenApiCheckSource {
  return {
    specPath,
    router: contract,
    useCommonSchemas: true,
    isSpecTracked: async () => {
      const trackedFiles = await listGitTrackedFiles(cwd);
      return trackedFiles.includes(specPath);
    },
    readSpecText: () =>
      readRepoTrackedFileText(cwd, specPath, { fatalUtf8: true }),
  };
}

export async function writeOpenApiSpec(
  cwd: string,
  specPath = OPENAPI_RELATIVE_PATH,
  router: AnyContractRouter = contract,
): Promise<{ readonly specPath: string; readonly contractVersion: string }> {
  const metadataViolations = validateContractMetadata(router);
  if (metadataViolations.length > 0) {
    const detail = metadataViolations
      .map((v) => `${v.procedure}: ${v.message}`)
      .join("\n");
    throw new Error(`接口清单元数据不完整，已拒绝生成 OpenAPI：\n${detail}`);
  }
  const rendered = await renderOpenApiJson(router, router === contract);
  const fullPath = join(cwd, specPath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, rendered, "utf8");
  return {
    specPath,
    contractVersion: computeContractVersion(router),
  };
}

export function formatViolationReport(
  violations: readonly OpenApiViolation[],
): string {
  return violations.map((v) => `${v.path}: ${v.message}`).join("\n");
}

async function runCli(): Promise<void> {
  if (process.argv.includes("--write")) {
    const written = await writeOpenApiSpec(process.cwd());
    process.stdout.write(
      `已从 packages/contract 生成 ${written.specPath}（版本 ${written.contractVersion}）。\n`,
    );
    return;
  }

  const result = await checkOpenApi(createDefaultSource(process.cwd()));
  if (!result.ok) {
    process.stderr.write(
      `OpenAPI 一致性检查未通过，共 ${String(result.violations.length)} 处问题：\n${formatViolationReport(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `OpenAPI 一致性检查通过：${result.specPath} 与 packages/contract 完全一致（版本 ${result.contractVersion}，共 ${String(result.procedureCount)} 个接口）。\n`,
  );
}

runCliIfMain(import.meta.url, "OpenAPI 一致性检查", runCli);
