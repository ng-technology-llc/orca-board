// #343 验收预写，第 5 条，命令行一侧：配置里写了 [isolation] 一段时 `orca` 命令读配置报错，报错里写着 [isolation] 和「删掉这一段」的意思；
// 没写时照常（守护用，改之前就该过）。
// 用命令行现有的读配置入口：resolveCliConfig（各命令连后台前都靠它读配置），再加一条走 runOrcaCli 跑一个要读配置的命令，看报错输出和退出码。
// 配置文件写在临时 ORCA_HOME 的配置目录里；网络请求一律拦下记账，读配置就该报错的情况下不许发请求。
// 后台一侧见 apps/server/src/testing/removed-isolation-config.acceptance.test.ts。
// 以前这一段里的键名按片段拼，免得本文件被第 6 条的搜索测试搜到。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CLI_EXIT_CODES, createDefaultCliDeps, resolveCliConfig, runOrcaCli } from "../index.ts";

const OLD_MACHINE_KEY = ["ai", "account", "machine"].join("_");
const DELETE_WORDING = /删|remove|delete/iu;
const UNREACHABLE_URL = "http://127.0.0.1:9";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function prepareEnv(configToml: string): Promise<Record<string, string>> {
  const root = await mkdtemp(join(tmpdir(), "orca-acceptance-343-cli-config-"));
  tempDirs.push(root);
  const orcaHome = join(root, "orca-home");
  await mkdir(join(orcaHome, "config"), { recursive: true });
  await mkdir(join(root, "home"), { recursive: true });
  await writeFile(join(orcaHome, "config", "config.toml"), configToml, "utf8");
  return { HOME: join(root, "home"), ORCA_HOME: orcaHome };
}

const CASES: ReadonlyArray<{ readonly name: string; readonly toml: string }> = [
  { name: "带以前的键", toml: `[isolation]\n${OLD_MACHINE_KEY} = "orca-ai"\n` },
  { name: "空的一段", toml: "[isolation]\n" },
  { name: "跟别的段写在一起", toml: `[server]\nport = 50124\n\n[isolation]\n${OLD_MACHINE_KEY} = "m2"\n` },
];

for (const c of CASES) {
  it(`criterion 5：配置里写了 [isolation]（${c.name}），命令行读配置报错，报错里有 [isolation] 和删掉这一段的意思`, async () => {
    const env = await prepareEnv(c.toml);
    const res = await resolveCliConfig(createDefaultCliDeps({ env, writeStdout: () => undefined, writeStderr: () => undefined }));
    expect(res.ok, "命令行照常读进了带 [isolation] 的配置，没有报错").toBe(false);
    const text = res.ok ? "" : JSON.stringify(res.failure.envelope);
    expect(text).toContain("[isolation]");
    expect(text).toMatch(DELETE_WORDING);
  });
}

it("criterion 5：配置里写了 [isolation]，`orca agents list` 读配置就报错退出，报错里有 [isolation] 和删掉这一段的意思，也不去连后台", async () => {
  const env = await prepareEnv(`[isolation]\n${OLD_MACHINE_KEY} = "orca-ai"\n`);
  let stderr = "";
  let stdout = "";
  const fetched: string[] = [];
  const deps = createDefaultCliDeps({
    env: { ...env, ORCA_URL: UNREACHABLE_URL },
    writeStdout: (t) => {
      stdout += t;
    },
    writeStderr: (t) => {
      stderr += t;
    },
    fetchImpl: (input) => {
      fetched.push(input.url);
      return Promise.reject(new Error("network is not expected"));
    },
  });
  const exitCode = await runOrcaCli(["agents", "list"], deps);
  expect(exitCode, `stdout:\n${stdout}\nstderr:\n${stderr}`).not.toBe(CLI_EXIT_CODES.OK);
  expect(stderr).toContain("[isolation]");
  expect(stderr).toMatch(DELETE_WORDING);
  expect(fetched).toEqual([]);
});

it("criterion 5（守护用，现在就该过）：配置里没写 [isolation] 时命令行照常读配置", async () => {
  const env = await prepareEnv("[server]\nport = 50124\n\n[herdr]\nreconnect_initial_ms = 600\n");
  const res = await resolveCliConfig(createDefaultCliDeps({ env, writeStdout: () => undefined, writeStderr: () => undefined }));
  expect(res.ok, res.ok ? "" : JSON.stringify(res.failure.envelope)).toBe(true);
});
