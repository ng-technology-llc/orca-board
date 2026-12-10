import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runOwnerQuoteCli } from "./owner-quote.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const UpdateSchema = z.object({
  files: z.number().int().nonnegative(),
  bytesRead: z.number().int().nonnegative(),
  ms: z.number().nonnegative(),
});

const CheckSchema = z.object({
  matched: z.boolean(),
  mode: z.enum(["prose", "unstripped"]).nullable(),
  scoreUnits: z.number().nonnegative(),
  ms: z.number().nonnegative(),
});

async function invokeCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  stdinText = "",
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runOwnerQuoteCli({
    argv,
    env,
    readStdin: () => Promise.resolve(Buffer.from(stdinText, "utf8")),
    writeStdout: (s) => { stdout += s; },
    writeStderr: (s) => { stderr += s; },
  });
  return { code, stdout, stderr };
}

describe("owner-quote CLI", () => {
  it("supports --roots= and --cache-dir= forms and uses default HOME/XDG roots when omitted", async () => {
    const root = makeTempDir("oq-cli-");
    const home = join(root, "home");
    const xdgData = join(root, "xdg-data");
    const xdgCache = join(root, "xdg-cache");
    const quote = "每次发布之前都必须把全部自动化检查跑通并且确认没有漏掉任何一条测试";
    const agySwapRoot = join(xdgData, "agy-swap", "sessions", "7", "antigravity-cli");
    const agySwapFile = join(agySwapRoot, "brain", "conv-1", ".system_generated", "logs", "transcript.jsonl");
    mkdirSync(dirname(agySwapFile), { recursive: true });
    writeFileSync(
      agySwapFile,
      `${JSON.stringify({ type: "USER_INPUT", content: `<USER_REQUEST>${quote}</USER_REQUEST>` })}\n`,
    );

    const env = { HOME: home, XDG_DATA_HOME: xdgData, XDG_CACHE_HOME: xdgCache };
    const r1 = await invokeCli(["update"], env);
    expect({ code: r1.code, stderr: r1.stderr }).toEqual({ code: 0, stderr: "" });
    expect(parseJson(r1.stdout.trim(), UpdateSchema).files).toBe(1);

    const r2 = await invokeCli(
      ["check", `--cache-dir=${join(root, "custom-cache")}`, `--roots=${agySwapRoot}`],
      env,
      `说明：${quote}`,
    );
    expect({ code: r2.code, stderr: r2.stderr }).toEqual({ code: 1, stderr: "" });
    expect(parseJson(r2.stdout.trim(), CheckSchema).matched).toBe(true);
  });

  it("returns exit code 2 without leaking paths or option arguments on invalid usage", async () => {
    const secretDir = "/tmp/unique-secret-root-path-999";
    let stdout = "";
    let stderr = "";
    const code = await runOwnerQuoteCli({
      argv: ["update", "--bogus", secretDir],
      writeStdout: (s) => { stdout += s; },
      writeStderr: (s) => { stderr += s; },
    });
    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).not.toContain(secretDir);
    expect(stderr).toContain("unknown_option");

    const tmp = makeTempDir("oq-bad-args-");
    const env = { HOME: tmp, XDG_CACHE_HOME: join(tmp, "cache"), XDG_CONFIG_HOME: join(tmp, "cfg") };
    for (const badArgv of [
      ["check", "--days=0"],
      ["update", "--days", "-3"],
      ["check", "--now=not-a-date"],
      ["check", "--exclude-file="],
    ]) {
      const argRun = await invokeCli(badArgv, env);
      expect(argRun.code).toBe(2);
      expect(argRun.stderr).not.toContain(tmp);
    }

    // Non-existent --exclude-file is treated as empty without leaking its path
    const missingExcludeRun = await invokeCli(["update", `--exclude-file=${secretDir}`], env);
    expect(missingExcludeRun.code).toBe(0);
    expect(missingExcludeRun.stdout).not.toContain(secretDir);
    expect(missingExcludeRun.stderr).not.toContain(secretDir);
  });
});
