// #194 验收预写：第 4、5 条，后台一侧。后台前台扫描找私人词配置的位置。
// 下面的期望表跟 tools/install-shims.acceptance.e2e.test.ts（git 替身一侧）里的逐字相同：两边必须找同一个文件。
// 做法：后台照常读配置、装前台扫描，然后真起 gitleaks 扫一段带「假私人代号」的文字，看它用的是哪份配置。
// 一律在临时目录里造 HOME / XDG / ORCA_HOME，不读交办人的真配置。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { loadServerConfig } from "./config.ts";
import { createDefaultFrontGatePorts } from "./front-gate/create-front-gate-ports.ts";
import type { GitleaksTextScanOutcome } from "./front-gate/outbound-types.ts";
import type { HerdrClientPort } from "./herdr-types.ts";

// ---- 期望表开始（两边逐字相同） ----
const PRIVATE_FILE = "gitleaks-private.toml";

interface PrivateWordsCase {
  readonly name: string;
  readonly env: (root: string) => Readonly<Record<string, string>>;
  readonly expected: (root: string) => string;
  readonly decoys: (root: string) => readonly string[];
}

const PRIVATE_WORDS_CASES: readonly PrivateWordsCase[] = [
  {
    name: "只设 HOME",
    env: (r) => ({ HOME: `${r}/home` }),
    expected: (r) => `${r}/home/.config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/home/${PRIVATE_FILE}`],
  },
  {
    name: "设了绝对路径的 XDG_CONFIG_HOME",
    env: (r) => ({ HOME: `${r}/home`, XDG_CONFIG_HOME: `${r}/xdg-config` }),
    expected: (r) => `${r}/xdg-config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/home/.config/orca-board/${PRIVATE_FILE}`],
  },
  {
    name: "设了相对路径的 XDG_CONFIG_HOME",
    env: (r) => ({ HOME: `${r}/home`, XDG_CONFIG_HOME: "rel-xdg-config" }),
    expected: (r) => `${r}/home/.config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/rel-xdg-config/orca-board/${PRIVATE_FILE}`],
  },
  {
    name: "设了 ORCA_HOME",
    env: (r) => ({ HOME: `${r}/home`, ORCA_HOME: `${r}/orca-home` }),
    expected: (r) => `${r}/home/.config/orca-board/${PRIVATE_FILE}`,
    decoys: (r) => [`${r}/orca-home/config/${PRIVATE_FILE}`, `${r}/orca-home/${PRIVATE_FILE}`],
  },
  {
    name: "设了 ORCA_BOARD_PRIVATE_GITLEAKS",
    env: (r) => ({ HOME: `${r}/home`, ORCA_BOARD_PRIVATE_GITLEAKS: `${r}/custom/private-words.toml` }),
    expected: (r) => `${r}/custom/private-words.toml`,
    decoys: (r) => [`${r}/home/.config/orca-board/${PRIVATE_FILE}`],
  },
];
// ---- 期望表结束 ----

const CODENAME = "orca-acceptance-codename-194";
const PRIVATE_CONFIG_TOML = [
  "[[rules]]",
  'id = "acceptance-private-codename"',
  'description = "acceptance fake private codename"',
  `regex = '''(?i)\\b${CODENAME}\\b'''`,
  "",
].join("\n");

const UNUSED_HERDR_CLIENT: HerdrClientPort = {
  start: () => Promise.resolve(),
  close: () => Promise.resolve(),
  isConnected: () => false,
  listTerminals: () => Promise.reject(new Error("unused")),
  listMachines: () => Promise.reject(new Error("unused")),
  execOnMachine: () => Promise.reject(new Error("unused")),
};

const tempRoots: string[] = [];

afterEach(async () => {
  for (const dir of tempRoots.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "orca-acceptance-private-words-"));
  tempRoots.push(root);
  await mkdir(join(root, "home"), { recursive: true });
  return root;
}

async function writePrivateConfig(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, PRIVATE_CONFIG_TOML, { encoding: "utf8", mode: 0o600 });
}

async function scanWithServerFrontGate(
  env: Readonly<Record<string, string>>,
  text: string,
): Promise<GitleaksTextScanOutcome> {
  const config = loadServerConfig({ env, homeDir: env["HOME"] ?? "/nonexistent-acceptance-home" });
  const ports = createDefaultFrontGatePorts({
    config,
    herdrClient: UNUSED_HERDR_CLIENT,
    env: { ...env, PATH: process.env["PATH"] ?? "/usr/bin:/bin" },
  });
  return ports.gitleaksScanner.scanVirtualFiles({
    files: [{ locationPrefix: "body", lines: [{ location: "body:1", text }] }],
  });
}

for (const item of PRIVATE_WORDS_CASES) {
  it(`第 4 条：${item.name}时，后台前台扫描用的私人词配置就是期望表里的位置`, async () => {
    const root = await makeRoot();
    await writePrivateConfig(item.expected(root));
    const env = item.env(root);
    expect((await scanWithServerFrontGate(env, `release note mentions ${CODENAME} here`)).kind).toBe("leaks");
    expect((await scanWithServerFrontGate(env, "release note without anything private")).kind).toBe("clean");
  });

  it(`第 5 条：${item.name}时，期望位置上没有私人词配置（别处有也不算），后台前台扫描报不可用、不放行`, async () => {
    const root = await makeRoot();
    for (const decoy of item.decoys(root)) {
      await writePrivateConfig(decoy);
    }
    const env = item.env(root);
    expect(await scanWithServerFrontGate(env, "release note without anything private")).toMatchObject({ kind: "unavailable" });
    expect(await scanWithServerFrontGate(env, `release note mentions ${CODENAME} here`)).toMatchObject({ kind: "unavailable" });
  });
}
