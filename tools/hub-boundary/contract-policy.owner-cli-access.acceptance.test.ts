// #258 C②（受保护的 ADR 0022 权限检查这一层）：
// 只许交办人调的接口设 exposeToAiCli: true，照旧报错；
// exposeToOwnerCli: true 但接口允许角色调，也报错；
// 只许交办人调 + exposeToOwnerCli: true 这一种组合放行。
import { defineProcedure, type ProcedureAccess } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { checkContractAccessPolicy } from "./contract-policy.ts";

function policyFor(access: ProcedureAccess, cli: { exposeToAiCli: boolean; exposeToOwnerCli?: boolean }) {
  const router = {
    fixture: {
      action: defineProcedure({
        method: "POST",
        path: "/fixture/action",
        summary: "Fixture action",
        description: "Fixture procedure for cli exposure policy",
        tags: ["fixture"],
        access,
        cli,
      }).output(z.strictObject({ ok: z.boolean() })),
    },
  } as const;
  return checkContractAccessPolicy({
    routers: [{ name: "fixtureContract", router }],
    allowlist: [],
    reservedAllowlist: [],
  });
}

const OWNER_ONLY: ProcedureAccess = { auth: "bearer", allowedIdentities: ["owner"] };
const OWNER_AND_ROLE: ProcedureAccess = { auth: "bearer", allowedIdentities: ["owner", "role"] };

it("#258 C② 权限检查：放行交办人专用组合；仍拒绝交办人专用接口开 AI 命令、拒绝允许角色调的接口开交办人命令", () => {
  const allowed = policyFor(OWNER_ONLY, { exposeToAiCli: false, exposeToOwnerCli: true });
  expect(allowed.violations).toEqual([]);
  expect(allowed.ok).toBe(true);

  const aiOnOwnerOnly = policyFor(OWNER_ONLY, { exposeToAiCli: true });
  expect(aiOnOwnerOnly.ok).toBe(false);
  expect(aiOnOwnerOnly.violations.every((v) => v.path.endsWith("fixture.action"))).toBe(true);

  const ownerCliOnRoleCallable = policyFor(OWNER_AND_ROLE, { exposeToAiCli: false, exposeToOwnerCli: true });
  expect(ownerCliOnRoleCallable.ok).toBe(false);
  expect(ownerCliOnRoleCallable.violations.some((v) => v.message.includes("exposeToOwnerCli"))).toBe(true);
});
