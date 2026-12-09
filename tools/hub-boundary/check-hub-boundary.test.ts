import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  contract,
  defineProcedure,
  parseJson,
  segment2Contract,
  segment3Contract,
  segment5Contract,
  segment7Contract,
  type ProcedureAccess,
} from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  REGISTERED_AI_CALLABLE_PROCEDURES,
  RESERVED_AI_CALLABLE_PROCEDURES,
  checkContractAccessPolicy,
} from "./contract-policy.ts";
import { HUB_BOUNDARY_DEPCRUISE_RULES } from "./depcruise-rules.ts";
import {
  checkDepcruiseRuleAnchors,
  checkManifestPathsExist,
} from "./rule-integrity.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");

const PackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

function makeDummyProcedure(options: {
  readonly method?: "GET" | "POST";
  readonly path: `/${string}`;
  readonly access: ProcedureAccess;
  readonly exposeToAiCli: boolean;
  readonly exposeToOwnerCli?: boolean;
}) {
  return defineProcedure({
    method: options.method ?? "POST",
    path: options.path,
    summary: "test procedure",
    description: "test procedure",
    tags: ["test"],
    access: options.access,
    cli: {
      exposeToAiCli: options.exposeToAiCli,
      ...(options.exposeToOwnerCli !== undefined ? { exposeToOwnerCli: options.exposeToOwnerCli } : {}),
    },
  });
}

function buildBadContractPolicyInput() {
  const secretSend = makeDummyProcedure({
    path: "/secret/send",
    access: { auth: "bearer", allowedIdentities: ["owner", "role"] },
    exposeToAiCli: true,
  });
  const badCliOwner = makeDummyProcedure({
    path: "/owner/cli-leak",
    access: { auth: "bearer", allowedIdentities: ["owner"] },
    exposeToAiCli: true,
  });
  const extraUnauth = makeDummyProcedure({
    path: "/unauth/backdoor",
    access: { auth: "one_time_code" },
    exposeToAiCli: false,
  });
  const unmountedProc = makeDummyProcedure({
    path: "/orphan",
    access: { auth: "bearer", allowedIdentities: ["owner"] },
    exposeToAiCli: false,
  });
  return {
    routers: [
      {
        name: "fakeContract",
        router: {
          secret: { send: secretSend },
          owner: { cliLeak: badCliOwner },
          unauth: { backdoor: extraUnauth },
        },
      },
    ],
    allowlist: ["agents.list"],
    exportedNamespace: { fakeContract: {}, orphanProcedure: unmountedProc },
  };
}

function buildSegment6PreviewNamespace(includeUnregisteredAi: boolean) {
  const aiAccess: ProcedureAccess = { auth: "bearer", allowedIdentities: ["owner", "role"] };
  const ownerAccess: ProcedureAccess = { auth: "bearer", allowedIdentities: ["owner"] };
  const frontGate = {
    pushCode: makeDummyProcedure({ path: "/front-gate/push", access: aiAccess, exposeToAiCli: true }),
    githubProxy: makeDummyProcedure({ path: "/front-gate/github", access: aiAccess, exposeToAiCli: true }),
    researchProxy: makeDummyProcedure({ path: "/front-gate/research", access: aiAccess, exposeToAiCli: true }),
    listBlocked: makeDummyProcedure({ method: "GET", path: "/front-gate/blocked", access: ownerAccess, exposeToAiCli: false }),
    approveBlocked: makeDummyProcedure({ path: "/front-gate/blocked/approve", access: ownerAccess, exposeToAiCli: false }),
    ...(includeUnregisteredAi
      ? { secretBypass: makeDummyProcedure({ path: "/front-gate/bypass", access: aiAccess, exposeToAiCli: true }) }
      : {}),
  };
  return {
    contract,
    segment2Contract,
    segment3Contract,
    segment5Contract,
    segment6Contract: { frontGate },
    segment7Contract,
  };
}

describe("hub-boundary 依赖图锚定与清单存在性（纯单元测试）", () => {
  it("仓库全部 hub-boundary-* 依赖图规则均以 ^ 锚定且点名路径真实存在", async () => {
    expect(HUB_BOUNDARY_DEPCRUISE_RULES.length).toBeGreaterThanOrEqual(25);
    expect(checkDepcruiseRuleAnchors(HUB_BOUNDARY_DEPCRUISE_RULES)).toEqual([]);
    expect(await checkManifestPathsExist(REPO_ROOT)).toEqual([]);
  });

  it("反例：未以 ^ 锚定的后缀匹配规则、错误前缀规则名与不存在的文件路径会被拦下", async () => {
    const anchorViolations = checkDepcruiseRuleAnchors([
      {
        name: "bad-prefix",
        severity: "error",
        from: { path: "apps/server/", pathNot: "owner-send-service\\.ts$" },
        to: { path: "herdr-dispatch\\.ts$" },
      },
    ]);
    expect(anchorViolations.length).toBe(4);
    expect(anchorViolations.some((v) => v.message.includes('以 "^" 从仓库根锚定'))).toBe(true);

    const missingViolations = await checkManifestPathsExist(
      REPO_ROOT,
      ["apps/server/src/adapters/__renamed-missing.ts"],
      ["apps/server/src/service/hub/__missing-dir"],
    );
    expect(missingViolations.length).toBe(2);
    expect(missingViolations.every((v) => v.message.includes("不存在"))).toBe(true);
  });
});

describe("hub-boundary 接口清单权限断言（ADR 0022 第 4 条）", () => {
  it("真实仓库全量接口清单通过断言，且发话、起 AI、起停角色绝不在 AI 可调名单里", () => {
    const result = checkContractAccessPolicy();
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.totalProcedures).toBeGreaterThanOrEqual(42);
    const minAi = REGISTERED_AI_CALLABLE_PROCEDURES.length;
    const maxAi = minAi + RESERVED_AI_CALLABLE_PROCEDURES.length;
    expect(result.aiCallableCount).toBeGreaterThanOrEqual(minAi);
    expect(result.aiCallableCount).toBeLessThanOrEqual(maxAi);
    for (const proc of ["agents.sendMessage", "agents.launch", "roles.spawn", "roles.stop"]) {
      expect(REGISTERED_AI_CALLABLE_PROCEDURES).not.toContain(proc);
      expect(RESERVED_AI_CALLABLE_PROCEDURES).not.toContain(proc);
    }
  });

  it("自动发现新增 segment6Contract 并放行预留的 3 个前台 AI 接口，同时拦下未登记 AI 接口与删核心清单", () => {
    expect(checkContractAccessPolicy({ exportedNamespace: buildSegment6PreviewNamespace(false) }).violations).toEqual([]);
    const badAi = checkContractAccessPolicy({ exportedNamespace: buildSegment6PreviewNamespace(true) });
    expect(badAi.ok).toBe(false);
    expect(badAi.violations.map((v) => v.path)).toContain("segment6Contract.frontGate.secretBypass");
    const missingCore = checkContractAccessPolicy({
      exportedNamespace: { contract, segment2Contract, segment3Contract, segment5Contract },
    });
    expect(missingCore.ok).toBe(false);
    expect(missingCore.violations.map((v) => v.path)).toContain("@orca-board/contract:segment7Contract");
  });

  it("反例：未登记 AI 接口、owner 接口误开 exposeToAiCli、多余免登录接口与未挂载导出均必红", () => {
    const result = checkContractAccessPolicy(buildBadContractPolicyInput());
    expect(result.ok).toBe(false);
    const paths = result.violations.map((v) => v.path);
    expect(paths).toContain("fakeContract.secret.send");
    expect(paths).toContain("fakeContract.owner.cliLeak");
    expect(paths).toContain("fakeContract.unauth.backdoor");
    expect(paths).toContain("allowlist:agents.list");
    expect(paths).toContain("@orca-board/contract:orphanProcedure");
  });

  it("反例：同一接口清单里出现两个 one_time_code 接口必红", () => {
    const p1 = makeDummyProcedure({ path: "/auth/exchange", access: { auth: "one_time_code" }, exposeToAiCli: false });
    const p2 = makeDummyProcedure({ path: "/pairing/exchange", access: { auth: "one_time_code" }, exposeToAiCli: false });
    const result = checkContractAccessPolicy({
      routers: [{ name: "dupContract", router: { auth: { exchangeCode: p1 }, pairing: { exchange: p2 } } }],
      allowlist: [],
      exportedNamespace: { dupContract: {} },
    });
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.message.includes("ADR 0014"))).toBe(true);
  });
});

describe("hub-boundary exposeToOwnerCli 与预留接口校验", () => {
  it("反例：one_time_code 和已登记 AI 接口误开 exposeToOwnerCli 必红", () => {
    const otcOwnerCli = makeDummyProcedure({
      path: "/auth/exchange",
      access: { auth: "one_time_code" },
      exposeToAiCli: false,
      exposeToOwnerCli: true,
    });
    const aiAlsoOwnerCli = makeDummyProcedure({
      path: "/agents",
      access: { auth: "bearer", allowedIdentities: ["owner", "role"] },
      exposeToAiCli: true,
      exposeToOwnerCli: true,
    });
    const badRes = checkContractAccessPolicy({
      routers: [
        {
          name: "badOwnerCliContract",
          router: { auth: { exchangeCode: otcOwnerCli }, agents: { list: aiAlsoOwnerCli } },
        },
      ],
      allowlist: ["agents.list"],
      reservedAllowlist: [],
    });
    expect(badRes.ok).toBe(false);
    expect(
      badRes.violations.some(
        (v) => v.path === "badOwnerCliContract.auth.exchangeCode" && v.message.includes("exposeToOwnerCli"),
      ),
    ).toBe(true);
    expect(
      badRes.violations.some(
        (v) => v.path === "badOwnerCliContract.agents.list" && v.message.includes("exposeToOwnerCli"),
      ),
    ).toBe(true);
  });

  it("预留 workGroups.startFastLane 按 AI 可调规则放行", () => {
    const validFastLane = makeDummyProcedure({
      path: "/work-groups/start-fast-lane",
      access: { auth: "bearer", allowedIdentities: ["owner", "role"] },
      exposeToAiCli: true,
    });
    const reservedPass = checkContractAccessPolicy({
      routers: [{ name: "fastLanePreview", router: { workGroups: { startFastLane: validFastLane } } }],
      allowlist: [],
      reservedAllowlist: RESERVED_AI_CALLABLE_PROCEDURES,
    });
    expect(reservedPass.violations).toEqual([]);
    expect(reservedPass.ok).toBe(true);
  });
});

describe("hub-boundary 门禁接入校验", () => {
  it("根 package.json 与 .github/workflows/ci.yml 均接入 check:hub-boundary", async () => {
    const pkg = parseJson(await readFile(join(REPO_ROOT, "package.json"), "utf8"), PackageJsonSchema);
    expect(pkg.scripts["check:hub-boundary"]).toBe(
      "node tools/run-with-ci-env.ts node tools/hub-boundary/check-hub-boundary.ts",
    );
    expect(pkg.scripts["check"]).toContain("pnpm run check:hub-boundary");

    const ciYaml = await readFile(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ciYaml).toContain("pnpm run check:hub-boundary");
  });
});
