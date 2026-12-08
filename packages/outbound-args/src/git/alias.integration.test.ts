import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  buildGitAliasLookupArgs,
  resolveGitCommand,
  type GitAliasLookupFn,
} from "../index.ts";

let tempDir: string;
let repoDir: string;
let fakeHome: string;
let globalConfigPath: string;

function runRealGit(
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise) => {
    execFile("git", [...args], { cwd, env, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err === null) {
        resolvePromise({ exitCode: 0, stdout, stderr });
        return;
      }
      const code = "code" in err && typeof err.code === "number" ? err.code : 1;
      resolvePromise({ exitCode: code, stdout, stderr });
    });
  });
}

function createRealGitAliasLookup(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): GitAliasLookupFn {
  return async ({ lookupArgs }) => {
    const res = await runRealGit(lookupArgs, cwd, env);
    if (res.exitCode === 0) {
      return { kind: "found", value: res.stdout.replace(/\r?\n$/u, "") };
    }
    if (res.exitCode === 1) return { kind: "not_found" };
    const trimmedErr = res.stderr.trim();
    return {
      kind: "error",
      message: trimmedErr.length > 0 ? trimmedErr : `git config exit ${String(res.exitCode)}`,
    };
  };
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "orca-outbound-alias-"));
  repoDir = join(tempDir, "repo");
  fakeHome = join(tempDir, "home");
  globalConfigPath = join(fakeHome, ".gitconfig");
  await mkdir(repoDir, { recursive: true });
  await mkdir(fakeHome, { recursive: true });
  await writeFile(globalConfigPath, "", "utf8");

  const initEnv = {
    PATH: process.env["PATH"],
    HOME: fakeHome,
    GIT_CONFIG_GLOBAL: globalConfigPath,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const initRes = await runRealGit(["init", "-q", "-b", "main"], repoDir, initEnv);
  expect(initRes.exitCode, initRes.stderr).toBe(0);
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

it("真 git 集成测试：仓库配置、全局配置、include.path、-c 与 --config-env 别名展开全部命中，! shell 别名拒绝", async () => {
  const baseEnv: Record<string, string | undefined> = {
    PATH: process.env["PATH"],
    HOME: fakeHome,
    GIT_CONFIG_GLOBAL: globalConfigPath,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  await runRealGit(["config", "--local", "alias.repopush", "push origin main"], repoDir, baseEnv);
  await runRealGit(["config", "--local", "alias.chainp", "repopush"], repoDir, baseEnv);
  await runRealGit(["config", "--local", "alias.bang", "!git push origin main"], repoDir, baseEnv);
  await writeFile(globalConfigPath, "[alias]\n  globpush = push -u\n", "utf8");

  const extraConfig = join(tempDir, "extra.gitconfig");
  await writeFile(extraConfig, "[alias]\n  incpush = push origin HEAD:feat/inc\n", "utf8");

  const lookup = createRealGitAliasLookup(repoDir, baseEnv);

  expect(
    await resolveGitCommand(["repopush"], { env: baseEnv, lookupConfigAlias: lookup }),
  ).toMatchObject({ kind: "push", sanitizedPushArgs: ["origin", "main"] });

  expect(
    await resolveGitCommand(["CHAINP"], { env: baseEnv, lookupConfigAlias: lookup }),
  ).toMatchObject({ kind: "push" });

  expect(
    await resolveGitCommand(["globpush", "origin", "main"], { env: baseEnv, lookupConfigAlias: lookup }),
  ).toMatchObject({ kind: "push" });

  expect(
    await resolveGitCommand(["-c", `include.path=${extraConfig}`, "incpush"], {
      env: baseEnv,
      lookupConfigAlias: lookup,
    }),
  ).toMatchObject({ kind: "push" });

  const envWithAlias = { ...baseEnv, ORCA_TEST_ALIAS: "push origin main" };
  expect(
    await resolveGitCommand(["--config-env", "alias.envp=ORCA_TEST_ALIAS", "envp"], {
      env: envWithAlias,
      lookupConfigAlias: createRealGitAliasLookup(repoDir, envWithAlias),
    }),
  ).toMatchObject({ kind: "push" });

  expect(
    await resolveGitCommand(["bang"], { env: baseEnv, lookupConfigAlias: lookup }),
  ).toMatchObject({ kind: "deny", code: "shell_alias_denied" });

  const outsideLookup = createRealGitAliasLookup(tempDir, baseEnv);
  expect(
    await resolveGitCommand(["-C", repoDir, "repopush"], {
      env: baseEnv,
      lookupConfigAlias: outsideLookup,
    }),
  ).toMatchObject({ kind: "push" });

  expect(buildGitAliasLookupArgs(["-C", repoDir, "-c", "core.fsmonitor=evil"], "repopush")).not.toContain(
    "core.fsmonitor=evil",
  );
});
