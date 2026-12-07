import { link, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import { TEST_OWNER_TOKEN } from "./fake-backend.integration-helper.ts";
import { createDefaultCliDeps, runOrcaCli } from "./runner.ts";

const ErrSchema = z.object({
  error: z.object({
    code: z.string(),
    detailKey: z.string().optional(),
    detail: z.string().optional(),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  }),
});

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) {
      await fn();
    }
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function runCapturedStderr(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  realHomeDir: string,
): Promise<{ readonly exitCode: number; readonly stderr: string }> {
  const err: string[] = [];
  const exitCode = await runOrcaCli(
    argv,
    createDefaultCliDeps({
      env,
      homeDir,
      realHomeDir,
      writeStdout: () => undefined,
      writeStderr: (t) => {
        err.push(t);
      },
    }),
  );
  return { exitCode, stderr: err.join("") };
}

it("blocks config.toml symlink/hardlink to owner-credential.json under HC_TERMINAL_ID for ls and serve", async () => {
  const realHome = await makeTempDir("orca-cfgsec-home-");
  const evilSym = await makeTempDir("orca-cfgsec-sym-");
  const evilHard = await makeTempDir("orca-cfgsec-hard-");
  const evilXdg = await makeTempDir("orca-cfgsec-xdg-");

  const realConfigDir = join(realHome, ".config", "orca-board");
  await mkdir(realConfigDir, { recursive: true });
  const realCred = join(realConfigDir, "owner-credential.json");
  await writeFile(realCred, `${JSON.stringify({ token: TEST_OWNER_TOKEN })}\n`, "utf8");

  await mkdir(join(evilSym, "config"), { recursive: true });
  await symlink(realCred, join(evilSym, "config", "config.toml"));
  await mkdir(join(evilHard, "config"), { recursive: true });
  await link(realCred, join(evilHard, "config", "config.toml"));
  await mkdir(join(evilXdg, "orca-board"), { recursive: true });
  await symlink(realCred, join(evilXdg, "orca-board", "config.toml"));

  for (const evilHome of [evilSym, evilHard]) {
    const ls = await runCapturedStderr(
      ["--orca-home", evilHome, "ls"],
      { HC_TERMINAL_ID: "t1", HOME: evilHome },
      evilHome,
      realHome,
    );
    expect(ls.exitCode).toBe(CLI_EXIT_CODES.AUTH);
    expect(ls.stderr).not.toContain(TEST_OWNER_TOKEN);
    expect(parseJson(ls.stderr, ErrSchema).error.code).toBe("UNAUTHORIZED");

    const serve = await runCapturedStderr(
      ["--orca-home", evilHome, "serve"],
      { HC_TERMINAL_ID: "t1", HOME: evilHome },
      evilHome,
      realHome,
    );
    expect(serve.exitCode).toBe(CLI_EXIT_CODES.AUTH);
    expect(serve.stderr).not.toContain(TEST_OWNER_TOKEN);
    expect(parseJson(serve.stderr, ErrSchema).error.code).toBe("FORBIDDEN");
  }

  const xdgRun = await runCapturedStderr(
    ["ls"],
    { HC_TERMINAL_ID: "t1", HOME: evilXdg, XDG_CONFIG_HOME: evilXdg },
    evilXdg,
    realHome,
  );
  expect(xdgRun.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(xdgRun.stderr).not.toContain(TEST_OWNER_TOKEN);
});

it("never echoes raw TOML source lines on syntax errors and localizes all config reason/hint text", async () => {
  const dir = await makeTempDir("orca-cfgsec-i18n-");
  await mkdir(join(dir, "config"), { recursive: true });
  await writeFile(
    join(dir, "config", "config.toml"),
    '{"secret_marker":"do_not_echo_plaintext_token"}\n',
    "utf8",
  );
  const syntax = await runCapturedStderr(
    ["ls"],
    { ORCA_HOME: dir, ORCA_LANG: "zh-CN" },
    dir,
    dir,
  );
  expect(syntax.exitCode).toBe(CLI_EXIT_CODES.USAGE);
  expect(syntax.stderr).not.toContain("do_not_echo_plaintext_token");
  expect(syntax.stderr).toContain("TOML 语法错误");
  expect(parseJson(syntax.stderr, ErrSchema).error.params["line"]).toBe(1);

  await writeFile(join(dir, "config", "config.toml"), '[server]\nhost = "0.0.0.0"\n', "utf8");
  const zhHost = await runCapturedStderr(
    ["ls"],
    { ORCA_HOME: dir, ORCA_LANG: "zh-CN" },
    dir,
    dir,
  );
  const zhDetail = parseJson(zhHost.stderr, ErrSchema).error.detail ?? "";
  expect(zhDetail).toContain("仅允许本机回环地址");
  expect(zhDetail).not.toContain("Set server.host");
  expect(zhDetail).not.toContain("Invalid input");

  const enHost = await runCapturedStderr(
    ["ls"],
    { ORCA_HOME: dir, ORCA_LANG: "en" },
    dir,
    dir,
  );
  expect(parseJson(enHost.stderr, ErrSchema).error.detail ?? "").toContain("Hint:");
});

it("localizes env config errors (ORCA_URL, ORCA_PORT, ORCA_API_PREFIX) into zh-CN", async () => {
  const cleanDir = await makeTempDir("orca-cfgsec-env-");
  const badUrl = await runCapturedStderr(
    ["ls"],
    { ORCA_HOME: cleanDir, ORCA_URL: "not-a-url", ORCA_LANG: "zh-CN" },
    cleanDir,
    cleanDir,
  );
  expect(parseJson(badUrl.stderr, ErrSchema).error.detail ?? "").toContain("合法地址");

  const badPort = await runCapturedStderr(
    ["ls"],
    { ORCA_HOME: cleanDir, ORCA_PORT: "abc", ORCA_LANG: "zh-CN" },
    cleanDir,
    cleanDir,
  );
  expect(parseJson(badPort.stderr, ErrSchema).error.detail ?? "").toContain("端口值");

  const badPrefix = await runCapturedStderr(
    ["ls"],
    { ORCA_HOME: cleanDir, ORCA_API_PREFIX: "no-slash", ORCA_LANG: "zh-CN" },
    cleanDir,
    cleanDir,
  );
  expect(parseJson(badPrefix.stderr, ErrSchema).error.detail ?? "").toContain("接口前缀");
});
