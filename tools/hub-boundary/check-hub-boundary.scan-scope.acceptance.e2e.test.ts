// #276（#239 拆出的 239-3）验收预写：中枢边界检查（ADR 0022，check:hub-boundary）的标准 2「扫的范围不缩」、
// 标准 3「故意弄坏照样必红，报的错跟改前一样」。全部经公开入口 runHubBoundaryCheck(仓库根) 在真实文件上跑：
// - 骨架树（只放三份 tsconfig）：manifest.ts 点名的每个文件、目录、导出清单，ts-probe-cases.ts 的每个编译探针，
//   一项不多一项不少地报出来；该失败的探针只因「找不到模块」（TS2307）失败时，报「未命中预期错误码」，不算命中。
// - 仓库副本：全过；报的依赖图规则数、接口数、AI 可调接口数、探针数，跟按 .dependency-cruiser.mjs、
//   @orca-board/contract、ts-probe-cases.ts 独立算出来的一样。
// - 同一份副本、同一进程里刚全过一遍后，在真实文件上故意弄坏：删导出、偷挂导出、公共入口 export *、受限方法加回
//   公共客户端、公共存储、通用路由、重导出底层连接；再跑，报的正好是这几处，话跟原来一样（不拿上一遍的结果）。
// 主干上就该过：守的是「改快了以后不退」。放在 e2e：每条都真跑全仓的中枢边界检查（TypeScript 编译探针）。
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as contractPackage from "@orca-board/contract";
import {
  ProcedureAccessSchema,
  ProcedureCliSchema,
  listContractProcedures,
  type AnyContractRouter,
} from "@orca-board/contract";
import { afterAll, expect, it } from "vitest";
import { z } from "zod";
import { runHubBoundaryCheck } from "./check-hub-boundary.ts";
import {
  ALL_MANIFEST_FILES,
  HUB_BOUNDARY_DIRECTORIES,
  HUB_BOUNDARY_REQUIRED_EXPORTS,
} from "./manifest.ts";
import { BOARD_PROBES, SERVER_PROBES, type ProbeCase } from "./ts-probe-cases.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const SERVER_TSCONFIG = "tsconfig.json";
const BOARD_TSCONFIG = "apps/board/tsconfig.json";
const SKELETON_FILES = [SERVER_TSCONFIG, "tsconfig.base.json", BOARD_TSCONFIG] as const;
const PROBES_BY_TSCONFIG: readonly (readonly [string, readonly ProbeCase[]])[] = [
  [SERVER_TSCONFIG, SERVER_PROBES],
  [BOARD_TSCONFIG, BOARD_PROBES],
];

type Violation = Awaited<ReturnType<typeof runHubBoundaryCheck>>["violations"][number];

interface ExpectedViolation {
  readonly scope: string;
  readonly messageIncludes: readonly string[];
}

interface Sabotage {
  readonly kind: string;
  readonly file: string;
  readonly find: string | null;
  readonly insert: string;
  readonly expected: readonly ExpectedViolation[];
}

const tempRoots: string[] = [];
let repoCopy: string | undefined;

afterAll(async () => {
  await Promise.all(tempRoots.map((root) => rm(root, { recursive: true, force: true })));
});

function gitLsFiles(): Promise<string[]> {
  return new Promise((resolveList, rejectList) => {
    execFile(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout) => {
        if (error !== null) {
          rejectList(new Error(`git ls-files 失败：${error.message}`, { cause: error }));
          return;
        }
        resolveList([...new Set(stdout.split("\0").filter((p) => p !== ""))].sort());
      },
    );
  });
}

async function newTempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

async function copyInto(root: string, relPath: string): Promise<boolean> {
  await mkdir(dirname(join(root, relPath)), { recursive: true });
  try {
    await copyFile(join(REPO_ROOT, relPath), join(root, relPath));
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return false;
    throw err;
  }
}

// 跟真实仓库同样内容的副本：git ls-files 列出的文件逐个复制；各包的 node_modules 链回真实仓库（只读）。
async function ensureRepoCopy(): Promise<string> {
  if (repoCopy !== undefined) return repoCopy;
  const root = await newTempRoot("orca-hub-scope-repo-");
  const listed = await gitLsFiles();
  const copied = await Promise.all(listed.map((relPath) => copyInto(root, relPath)));
  expect(copied.filter(Boolean).length).toBeGreaterThan(500);
  const packageDirs = listed
    .filter((p) => p === "package.json" || /^(?:apps|packages)\/[^/]+\/package\.json$/u.test(p))
    .map((p) => dirname(p));
  for (const dir of packageDirs) {
    await symlink(join(REPO_ROOT, dir, "node_modules"), join(root, dir, "node_modules"), "dir");
  }
  repoCopy = root;
  return root;
}

function sortedScopes(violations: readonly Violation[]): string[] {
  return violations.map((v) => v.scope).sort();
}

function expectViolationsExactly(actual: readonly Violation[], expected: readonly ExpectedViolation[]): void {
  expect(sortedScopes(actual)).toEqual(expected.map((e) => e.scope).sort());
  const wrongMessages = expected.flatMap((e) => {
    const hit = actual.find((v) => v.scope === e.scope);
    const missing = e.messageIncludes.filter((part) => hit?.message.includes(part) !== true);
    return missing.length === 0 ? [] : [`${e.scope} 报的话里缺「${missing.join("」「")}」：${hit?.message ?? "（没报）"}`];
  });
  expect(wrongMessages).toEqual([]);
}

function probeUnexpectedlyCompiled(probeId: string): ExpectedViolation {
  for (const [tsconfig, probes] of PROBES_BY_TSCONFIG) {
    const probe = probes.find((p) => p.id === probeId);
    if (probe !== undefined) {
      expect(probe.expectCompile).toBe("fail");
      return {
        scope: `ts-probe:${probeId}`,
        messageIncludes: [`（${probe.description}）`, `在真实 ${tsconfig} 下意外编译通过`],
      };
    }
  }
  throw new Error(`ts-probe-cases.ts 里没有探针 ${probeId}`);
}

const DepcruiseConfigSchema = z.object({
  default: z.object({ forbidden: z.array(z.object({ name: z.string().optional() })) }),
});

async function countHubBoundaryDepcruiseRules(): Promise<number> {
  const configModule: unknown = await import(pathToFileURL(join(REPO_ROOT, ".dependency-cruiser.mjs")).href);
  return DepcruiseConfigSchema.parse(configModule).default.forbidden.filter(
    (rule) => rule.name?.startsWith("hub-boundary-") === true,
  ).length;
}

function isRouterObject(value: unknown): value is AnyContractRouter {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ProcedureMetaSchema = z.object({ access: ProcedureAccessSchema, cli: ProcedureCliSchema });

// 接口清单按 @orca-board/contract 导出的 contract、segmentNContract 数；AI 可调 = 允许 role / standalone_agent 或暴露到 AI 命令行的。
function countContractProcedures(): { readonly total: number; readonly aiCallable: number } {
  let total = 0;
  const aiCallable = new Set<string>();
  for (const [name, value] of Object.entries(contractPackage)) {
    if (!(name === "contract" || /^segment\d+Contract$/u.test(name)) || !isRouterObject(value)) continue;
    for (const entry of listContractProcedures(value)) {
      total += 1;
      const meta = ProcedureMetaSchema.parse(entry.procedure["~orpc"].meta);
      const aiIdentity =
        meta.access.auth === "bearer" &&
        meta.access.allowedIdentities.some((id) => id === "role" || id === "standalone_agent");
      if (aiIdentity || meta.cli.exposeToAiCli) aiCallable.add(entry.keyPath);
    }
  }
  return { total, aiCallable: aiCallable.size };
}

const SABOTAGES: readonly Sabotage[] = [
  {
    kind: "删导出",
    file: "apps/server/src/adapters/herdr-actions.ts",
    find: "export function assertRemoteExecCommandAllowed(",
    insert: "function assertRemoteExecCommandAllowed(",
    expected: [
      {
        scope: "exports:apps/server/src/adapters/herdr-actions.ts#assertRemoteExecCommandAllowed",
        messageIncludes: ['缺少能力边界规则点名的导出 "assertRemoteExecCommandAllowed"'],
      },
    ],
  },
  {
    kind: "偷挂导出",
    file: "apps/server/src/service/hub/index.ts",
    find: null,
    insert: 'export { runHubProcessingLoopSync } from "./processor/index.ts";\n',
    expected: [
      {
        scope: "exports:apps/server/src/service/hub/index.ts!runHubProcessingLoopSync",
        messageIncludes: ['违规导出了受限能力符号 "runHubProcessingLoopSync"'],
      },
    ],
  },
  {
    kind: "公共入口 export *",
    file: "apps/board/src/shared/api-client.ts",
    find: null,
    insert: 'export * from "../conversation/composer/owner-send-client.ts";\n',
    expected: [
      {
        scope: "exports:apps/board/src/shared/api-client.ts!export*",
        messageIncludes: ['禁止使用 "export * from"', "../conversation/composer/owner-send-client.ts"],
      },
    ],
  },
  {
    kind: "受限方法加回公共客户端（服务端 herdr 客户端）",
    file: "apps/server/src/adapters/herdr-types.ts",
    find: "export interface HerdrClientPort {",
    insert: "export interface HerdrClientPort {\n  sendToTerminal(params: unknown): Promise<unknown>;",
    expected: [probeUnexpectedlyCompiled("server-herdr-client-no-send")],
  },
  {
    kind: "受限方法加回公共客户端（看板通用客户端）",
    file: "apps/board/src/shared/api-client.ts",
    find: "uploadImage: segment3Contract.agents.uploadImage,",
    insert: "uploadImage: segment3Contract.agents.uploadImage,\n    sendMessage: segment3Contract.agents.sendMessage,",
    expected: [probeUnexpectedlyCompiled("board-client-no-send-message")],
  },
  {
    kind: "公共存储（中枢存储口）",
    file: "apps/server/src/adapters/sqlite-hub-port.ts",
    find: "export interface HubStoragePort {",
    insert: "export interface HubStoragePort {\n  updateWorkGroup(wg: unknown): unknown;",
    expected: [probeUnexpectedlyCompiled("server-hub-storage-no-update-wg")],
  },
  {
    kind: "公共存储（存储口）",
    file: "apps/server/src/adapters/sqlite-types.ts",
    find: "export interface StoragePort {",
    insert: "export interface StoragePort {\n  readonly frontGate: { approveBlockedItem: () => void };",
    expected: [probeUnexpectedlyCompiled("server-storage-no-front-gate")],
  },
  {
    kind: "通用路由",
    file: "apps/server/src/api/orpc-router.ts",
    find: "uploadImage: segment3Contract.agents.uploadImage,",
    insert: "uploadImage: segment3Contract.agents.uploadImage,\n    sendMessage: segment3Contract.agents.sendMessage,",
    expected: [probeUnexpectedlyCompiled("server-orpc-router-no-send-message")],
  },
  {
    kind: "重导出底层连接",
    file: "apps/server/src/adapters/sqlite-store.ts",
    find: null,
    insert: 'export * from "./sqlite-storage-core.ts";\n',
    expected: [
      {
        scope: "exports:apps/server/src/adapters/sqlite-store.ts!export*",
        messageIncludes: ['禁止使用 "export * from"', "./sqlite-storage-core.ts"],
      },
      probeUnexpectedlyCompiled("server-sqlite-store-no-open-db"),
      probeUnexpectedlyCompiled("server-sqlite-store-no-sqlite-storage"),
    ],
  },
];

async function applySabotage(root: string, sabotage: Sabotage): Promise<void> {
  const path = join(root, sabotage.file);
  const source = await readFile(path, "utf8");
  if (sabotage.find === null) {
    await writeFile(path, `${source}\n${sabotage.insert}`);
    return;
  }
  expect(source.split(sabotage.find).length - 1, `${sabotage.kind}：${sabotage.file} 里要恰好有一处「${sabotage.find}」`).toBe(1);
  await writeFile(path, source.replace(sabotage.find, sabotage.insert));
}

it("中枢边界检查在同一棵树上查到的范围（点名文件、目录、导出清单、编译探针、依赖图规则、接口），跟按配置独立算出来的一致", async () => {
  const skeleton = await newTempRoot("orca-hub-scope-skeleton-");
  for (const relPath of SKELETON_FILES) {
    expect(await copyInto(skeleton, relPath)).toBe(true);
  }
  const bare = await runHubBoundaryCheck(skeleton);
  const allProbes = PROBES_BY_TSCONFIG.flatMap(([, probes]) => probes);
  expectViolationsExactly(bare.violations, [
    ...[...ALL_MANIFEST_FILES, ...HUB_BOUNDARY_DIRECTORIES].map((relPath) => ({
      scope: `exists:${relPath}`,
      messageIncludes: [`"${relPath}"`, "不存在"],
    })),
    ...HUB_BOUNDARY_REQUIRED_EXPORTS.map((spec) => ({
      scope: `exports:${spec.file}`,
      messageIncludes: [`无法读取 "${spec.file}"`],
    })),
    ...PROBES_BY_TSCONFIG.flatMap(([tsconfig, probes]) =>
      probes.map((probe) => ({
        scope: `ts-probe:${probe.id}`,
        messageIncludes:
          probe.expectCompile === "fail"
            ? [`类型探针未命中预期错误码（${probe.description}）`, "TS2307"]
            : [`正向类型探针失败（${probe.description}）：在真实 ${tsconfig} 下编译报错`],
      })),
    ),
  ]);
  expect(bare.typeProbeCount).toBe(allProbes.length);
  expect(new Set(allProbes.map((p) => p.id)).size).toBe(allProbes.length);

  const copied = await runHubBoundaryCheck(await ensureRepoCopy());
  expect(copied.violations).toEqual([]);
  expect(copied.ok).toBe(true);
  const contract = countContractProcedures();
  expect({
    depcruiseRuleCount: copied.depcruiseRuleCount,
    contractProcedureCount: copied.contractProcedureCount,
    aiCallableCount: copied.aiCallableCount,
    typeProbeCount: copied.typeProbeCount,
  }).toEqual({
    depcruiseRuleCount: await countHubBoundaryDepcruiseRules(),
    contractProcedureCount: contract.total,
    aiCallableCount: contract.aiCallable,
    typeProbeCount: allProbes.length,
  });
  expect(copied.depcruiseRuleCount).toBeGreaterThan(0);
  expect(contract.total).toBeGreaterThan(0);
});

it("在真实文件上故意弄坏（删导出、偷挂导出、公共入口 export *、受限方法加回公共客户端、公共存储、通用路由、重导出底层连接），中枢边界检查照样红，报的错跟改前一样", async () => {
  const root = await ensureRepoCopy();
  for (const sabotage of SABOTAGES) {
    await applySabotage(root, sabotage);
  }
  const broken = await runHubBoundaryCheck(root);
  expect(broken.ok).toBe(false);
  expectViolationsExactly(broken.violations, SABOTAGES.flatMap((s) => s.expected));
});
