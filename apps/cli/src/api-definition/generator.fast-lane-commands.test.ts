// #283 5a⑫（命令工具那一半）：orca 从接口清单生成的子命令里有 workGroups.startFastLane、workGroups.decideMerge、roleReports.submit；
// AI 命令里没有 decideMerge（它只许交办人调、只开交办人命令）。接口清单里这几项按名字在所有清单里找，不假定放在哪个清单。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as contractExports from "@orca-board/contract";
import { ProcedureAccessSchema, ProcedureCliSchema, listContractProcedures } from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultCliDeps, runOrcaCli } from "../runner.ts";
import { CLI_EXIT_CODES } from "../shared/exit-codes.ts";

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true }); });

type Router = Parameters<typeof listContractProcedures>[0];

function isRouter(value: unknown): value is Router {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findProcedureMeta(keyPath: string): { readonly cli: ReturnType<typeof ProcedureCliSchema.parse>; readonly access: ReturnType<typeof ProcedureAccessSchema.parse> } | null {
  const hit = Object.entries(contractExports)
    .filter(([name]) => name === "contract" || /^segment\d+Contract$/u.test(name))
    .map(([, value]): unknown => value)
    .filter(isRouter)
    .flatMap((router) => listContractProcedures(router))
    .find((p) => p.keyPath === keyPath);
  if (hit === undefined) return null;
  const meta: unknown = hit.procedure["~orpc"].meta;
  if (typeof meta !== "object" || meta === null) return null;
  const cli: unknown = Reflect.get(meta, "cli");
  const access: unknown = Reflect.get(meta, "access");
  return { cli: ProcedureCliSchema.parse(cli), access: ProcedureAccessSchema.parse(access) };
}

async function rootHelp(env: Readonly<Record<string, string>>): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), "orca-283-cli-"));
  dirs.push(home);
  const out: string[] = [];
  const code = await runOrcaCli(["--help"], createDefaultCliDeps({
    env: { ORCA_HOME: home, ...env }, homeDir: home, realHomeDir: home,
    writeStdout: (t) => { out.push(t); }, writeStderr: () => undefined,
  }));
  expect(code).toBe(CLI_EXIT_CODES.OK);
  return out.join("");
}

describe("#283 5a⑫ orca 生成的快车道子命令", () => {
  it("#283 5a⑫ orca --help 里有 work-groups start-fast-lane、work-groups decide-merge、role-reports submit", async () => {
    const help = await rootHelp({});
    expect(help).toContain("work-groups start-fast-lane");
    expect(help).toContain("work-groups decide-merge");
    expect(help).toContain("role-reports submit");
  });

  it("#283 5a⑫ decideMerge 只许交办人调、只开交办人命令（exposeToAiCli 关），AI 命令里没有它", () => {
    const meta = findProcedureMeta("workGroups.decideMerge");
    expect(meta, "接口清单里应有 workGroups.decideMerge").not.toBeNull();
    expect(meta?.cli.exposeToAiCli).toBe(false);
    expect(meta?.cli.exposeToOwnerCli).toBe(true);
    expect(meta?.access).toMatchObject({ auth: "bearer", allowedIdentities: ["owner"] });
  });

  it("#283 5a⑫ startFastLane 交办人和对接角色可调、开给 AI 命令；roleReports.submit 开给 AI 命令", () => {
    const start = findProcedureMeta("workGroups.startFastLane");
    expect(start, "接口清单里应有 workGroups.startFastLane").not.toBeNull();
    expect(start?.cli.exposeToAiCli).toBe(true);
    const access = start?.access;
    expect(access?.auth).toBe("bearer");
    const identities = access?.auth === "bearer" ? access.allowedIdentities : [];
    expect(identities).toContain("owner");
    expect(identities).toContain("role");
    expect(access?.auth === "bearer" ? access.allowedRoles : undefined).toEqual(["liaison"]);
    expect(findProcedureMeta("roleReports.submit")?.cli.exposeToAiCli).toBe(true);
  });
});
