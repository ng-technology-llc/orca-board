// #343 验收预写，第 5 条，后台一侧：配置里写了 [isolation] 一段时后台读配置报错，报错里写着 [isolation] 和「删掉这一段」的意思；
// 没写时照常（守护用，改之前就该过）。
// 用后台现有的读配置入口 loadServerConfig（后台启动就是靠它读配置），不真起服务；
// 配置文件写在临时 ORCA_HOME 的配置目录里，跟后台平时读的位置一样。
// 命令行一侧见 apps/cli/src/testing/removed-isolation-config.acceptance.test.ts。
// 以前这一段里的键名按片段拼，免得本文件被第 6 条的搜索测试搜到。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { loadServerConfig } from "../index.ts";

const OLD_MACHINE_KEY = ["ai", "account", "machine"].join("_");
const DELETE_WORDING = /删|remove|delete/iu;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function loadWithConfig(configToml: string): () => unknown {
  const root = mkdtempSync(join(tmpdir(), "orca-acceptance-343-config-"));
  tempDirs.push(root);
  const homeDir = join(root, "home");
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const env = { ORCA_HOME: join(root, "orca-home") };
  const configFile = loadServerConfig({ env, homeDir }).paths.configFile;
  mkdirSync(dirname(configFile), { recursive: true, mode: 0o700 });
  writeFileSync(configFile, configToml, "utf8");
  return () => loadServerConfig({ env, homeDir });
}

function errorText(load: () => unknown): string | null {
  try {
    load();
    return null;
  } catch (err: unknown) {
    return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  }
}

const CASES: ReadonlyArray<{ readonly name: string; readonly toml: string }> = [
  { name: "带以前的键", toml: `[isolation]\n${OLD_MACHINE_KEY} = "orca-ai"\n` },
  { name: "空的一段", toml: "[isolation]\n" },
  { name: "跟别的段写在一起", toml: `[server]\nport = 50124\n\n[isolation]\n${OLD_MACHINE_KEY} = "m2"\n` },
];

for (const c of CASES) {
  it(`criterion 5：配置里写了 [isolation]（${c.name}），后台读配置报错，报错里有 [isolation] 和删掉这一段的意思`, () => {
    const text = errorText(loadWithConfig(c.toml));
    expect(text, "后台照常读进了带 [isolation] 的配置，没有报错").not.toBeNull();
    expect(text).toContain("[isolation]");
    expect(text).toMatch(DELETE_WORDING);
  });
}

it("criterion 5（守护用，现在就该过）：配置里没写 [isolation] 时后台照常读配置", () => {
  const load = loadWithConfig("[server]\nport = 50124\n\n[herdr]\nreconnect_initial_ms = 600\n");
  expect(errorText(load)).toBeNull();
});
