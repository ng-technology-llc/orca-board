import { LOCAL_MACHINE_CODE, OTHER_PROJECT_SUMMARY } from "@orca-board/contract";
import { expect, it } from "vitest";
import type { HerdrClientPort } from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";
import { createProjectResolver } from "./project-resolver.ts";

const unusedHerdrClient: HerdrClientPort = {
  start: () => Promise.resolve(),
  listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
  listMachines: () => Promise.resolve([]),
  execOnMachine: () => Promise.reject(new Error("remote exec is not used in this test")),
  isConnected: () => true,
  close: () => Promise.resolve(),
};

it("#531 第 9 条：按 remote_repo 项目号查回规范化远端地址，本地项目和「其他」查回空", async () => {
  const resolver = createProjectResolver({
    herdrClient: unusedHerdrClient,
    cacheTtlMs: 60_000,
    remoteExecTimeoutSeconds: 5,
    logger: createNoopLogger(),
    resolveLocalRealpath: (cwd) => Promise.resolve(cwd),
    runLocalGit: (cwd, args) => {
      if (cwd === "/work/widgets" || cwd === "/work/local-only") {
        if (args.includes("--git-common-dir")) return Promise.resolve({ ok: true, stdout: `${cwd}/.git` });
        if (args.includes("get-url") && cwd === "/work/widgets") {
          return Promise.resolve({ ok: true, stdout: "git@github.com:Acme/Widgets.git" });
        }
      }
      return Promise.resolve({ ok: false, kind: "git_exit", reason: "not a git repo" });
    },
  });

  const resolve = (cwd: string) =>
    resolver.resolveProject({ machineCode: LOCAL_MACHINE_CODE, hcMachineName: null, cwd, machineConnected: true });
  const remote = await resolve("/work/widgets");
  const local = await resolve("/work/local-only");
  const other = await resolve("/work/plain-dir");

  expect(remote.kind).toBe("remote_repo");
  expect(local.kind).toBe("local");
  expect(other.id).toBe(OTHER_PROJECT_SUMMARY.id);

  expect(await resolver.lookupRemoteRepo(remote.id)).toBe("github.com/acme/widgets");
  expect(await resolver.lookupRemoteRepo(local.id)).toBeNull();
  expect(await resolver.lookupRemoteRepo(OTHER_PROJECT_SUMMARY.id)).toBeNull();
});
