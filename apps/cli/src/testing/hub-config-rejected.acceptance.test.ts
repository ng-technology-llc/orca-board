// #342 验收预写：第 5 条（配置），命令工具一侧。#342 = 308-2 删中枢、快车道、合入门和中枢边界检查。
// 用户配置（config.toml）里写了 [hub] 时，orca 命令读配置的两个入口都报错，报错文字里有「[hub]」和删掉这一段的意思
// （英文 remove / delete，或中文「删」）；没写 [hub] 时照常：
//   - 连后台的命令读配置用的 resolveCliConfig（data-location 验收里叫 connect）；
//   - orca serve（不真起后台，launchServer 换成记录参数的假实现；data-location 验收里叫 listen）。
// 后台一侧见 apps/server/src/testing/hub-config-rejected.acceptance.test.ts，两边用同一组配置。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLI_EXIT_CODES, createDefaultCliDeps, resolveCliConfig, runOrcaCli, type ServerLaunchSpec } from "../index.ts";

const WITH_HUB = [
  { name: "[hub] with a key", configToml: "[hub]\nstuck_alarm_minutes = 45\n" },
  { name: "empty [hub] header", configToml: "[hub]\n" },
  { name: "[hub] after other sections", configToml: "[server]\nport = 50124\n\n[hub]\nstuck_alarm_minutes = 45\n" },
];
const WITHOUT_HUB = [
  { name: "no config file", configToml: null },
  { name: "config without [hub]", configToml: "[server]\nport = 50124\n" },
];
const SAYS_DELETE_RE = /\b(?:remove|delete)\b|删/iu;

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function envWithConfig(configToml: string | null): Promise<Record<string, string>> {
  const home = await mkdtemp(join(tmpdir(), "orca-342-config-cli-"));
  tempDirs.push(home);
  if (configToml !== null) {
    const configDir = join(home, ".config", "orca-board");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "config.toml"), configToml, "utf8");
  }
  return { HOME: home };
}

type Outcome = { readonly kind: "ok" } | { readonly kind: "error"; readonly text: string };

async function connectOutcome(env: Readonly<Record<string, string>>): Promise<Outcome> {
  const deps = createDefaultCliDeps({ env, writeStdout: () => undefined, writeStderr: () => undefined });
  const res = await resolveCliConfig(deps);
  return res.ok ? { kind: "ok" } : { kind: "error", text: JSON.stringify(res.failure.envelope) };
}

async function serveOutcome(env: Readonly<Record<string, string>>): Promise<Outcome> {
  const launches: ServerLaunchSpec[] = [];
  let stderr = "";
  const deps = createDefaultCliDeps({
    env,
    writeStdout: () => undefined,
    writeStderr: (text) => {
      stderr += text;
    },
    launchServer: (spec) => {
      launches.push(spec);
      return Promise.resolve(0);
    },
  });
  const exitCode = await runOrcaCli(["serve"], deps);
  if (exitCode === CLI_EXIT_CODES.OK && launches.length === 1) return { kind: "ok" };
  return { kind: "error", text: `exit=${String(exitCode)} launched=${String(launches.length)}\n${stderr}` };
}

// 被拦下的样子：报错、报错文字里点名 [hub]、写明删掉这一段。
function hubRejection(outcome: Outcome): { readonly failed: boolean; readonly namesHub: boolean; readonly saysDelete: boolean } {
  const text = outcome.kind === "error" ? outcome.text : "";
  return { failed: outcome.kind === "error", namesHub: text.includes("[hub]"), saysDelete: SAYS_DELETE_RE.test(text) };
}

function errorText(outcome: Outcome): string {
  return outcome.kind === "error" ? outcome.text : "(no error)";
}

const REJECTED = { failed: true, namesHub: true, saysDelete: true };

describe("criterion 5: orca commands reading config.toml", () => {
  it.each(WITH_HUB)("criterion 5: $name makes config reading for orca commands fail, naming [hub] and saying to delete it", async (c) => {
    const outcome = await connectOutcome(await envWithConfig(c.configToml));
    expect(hubRejection(outcome), errorText(outcome)).toEqual(REJECTED);
  });

  it.each(WITH_HUB)("criterion 5: $name makes orca serve fail without launching, naming [hub] and saying to delete it", async (c) => {
    const outcome = await serveOutcome(await envWithConfig(c.configToml));
    expect(hubRejection(outcome), errorText(outcome)).toEqual(REJECTED);
  });

  it.each(WITHOUT_HUB)("criterion 5: $name works as before for orca commands and orca serve", async (c) => {
    const env = await envWithConfig(c.configToml);
    expect({ connect: await connectOutcome(env), serve: await serveOutcome(env) }).toEqual({
      connect: { kind: "ok" },
      serve: { kind: "ok" },
    });
  });
});
