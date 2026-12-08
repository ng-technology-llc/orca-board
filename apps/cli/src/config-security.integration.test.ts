import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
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
