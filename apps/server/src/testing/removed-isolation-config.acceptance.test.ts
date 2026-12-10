// #343 验收预写，第 5 条，后台一侧（12-09 改单后的版本）：配置里写了 [isolation] 或 [front_gate] 一段时后台读配置报错，
// 报错里写着这一段的段名和「删掉这一段」的意思；两段都没写时照常（守护用，改之前就该过）。
// 用后台现有的读配置入口 loadServerConfig（后台启动就是靠它读配置），不真起服务；
// 配置文件写在临时 ORCA_HOME 的配置目录里，跟后台平时读的位置一样。
// 命令行一侧见 apps/cli/src/testing/removed-isolation-config.acceptance.test.ts。
// 本文件是 #343 验收预写的测试文件，按第 6 条搜索测试的例外不参与搜索。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { loadServerConfig } from "../index.ts";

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

const CASES: ReadonlyArray<{ readonly section: string; readonly name: string; readonly toml: string }> = [
  { section: "[isolation]", name: "带以前的键", toml: '[isolation]\nai_account_machine = "orca-ai"\n' },
  { section: "[isolation]", name: "空的一段", toml: "[isolation]\n" },
  { section: "[isolation]", name: "跟别的段写在一起", toml: '[server]\nport = 50124\n\n[isolation]\nai_account_machine = "m2"\n' },
  { section: "[front_gate]", name: "带以前的键", toml: '[front_gate]\ngitleaks_bin = "gitleaks"\nmax_push_commits = 50\n' },
  { section: "[front_gate]", name: "空的一段", toml: "[front_gate]\n" },
  { section: "[front_gate]", name: "跟别的段写在一起", toml: '[server]\nport = 50124\n\n[front_gate]\nprotected_branches = ["main"]\n\n[herdr]\nreconnect_initial_ms = 600\n' },
];

for (const c of CASES) {
  it(`criterion 5：配置里写了 ${c.section}（${c.name}），后台读配置报错，报错里有 ${c.section} 和删掉这一段的意思`, () => {
    const text = errorText(loadWithConfig(c.toml));
    expect(text, `后台照常读进了带 ${c.section} 的配置，没有报错`).not.toBeNull();
    expect(text).toContain(c.section);
    expect(text).toMatch(DELETE_WORDING);
  });
}

it("criterion 5（守护用，现在就该过）：配置里没写 [isolation]、[front_gate] 时后台照常读配置", () => {
  const load = loadWithConfig("[server]\nport = 50124\n\n[herdr]\nreconnect_initial_ms = 600\n");
  expect(errorText(load)).toBeNull();
});
