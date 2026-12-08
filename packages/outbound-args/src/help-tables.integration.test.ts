import { execFile } from "node:child_process";
import { expect, it } from "vitest";
import {
  GENERATED_GH_READ_RULES,
  GH_SAFE_READ_SUBCOMMANDS,
  analyzeGhCommand,
  resolveGitCommandSync,
} from "./index.ts";

function runHelpAsync(bin: string, args: readonly string[]): Promise<string> {
  return new Promise((resolvePromise) => {
    const child = execFile(
      bin,
      args,
      {
        encoding: "utf8",
        timeout: 4000,
        env: { ...process.env, FILTER_BRANCH_SQUELCH_WARNING: "1" },
      },
      (err, stdout, stderr) => {
        resolvePromise(err === null ? `${stdout}\n${stderr}` : `${stdout}\n${stderr}`);
      },
    );
    child.stdin?.end();
  });
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<readonly R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const worker = async (): Promise<void> => {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const item = items[idx];
      if (item === undefined) break;
      results[idx] = await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

async function listAllLocalGitSubcommands(): Promise<readonly string[]> {
  const cmds = new Set<string>();
  const [helpA, listCmds] = await Promise.all([
    runHelpAsync("git", ["help", "-a"]),
    runHelpAsync("git", ["--list-cmds=main,others,builtins"]),
  ]);
  for (const line of helpA.split("\n")) {
    const m = /^\s{2,4}([a-z0-9][a-z0-9-]*)\s+/u.exec(line);
    if (m?.[1] !== undefined) cmds.add(m[1]);
  }
  for (const line of listCmds.split("\n")) {
    const tok = line.trim();
    if (/^[a-z0-9][a-z0-9-]*$/u.test(tok)) cmds.add(tok);
  }
  return [...cmds].sort();
}

interface DiscoveredExecOption {
  readonly cmd: string;
  readonly longFlag?: string;
  readonly shortChar?: string;
}

const EXEC_LONG_NAME_RE =
  /^--(?:upload-pack|receive-pack|exec|extcmd|open-files-in-pager|pager|tool|ext-diff|textconv)$/u;
const EXEC_METAVAR_RE =
  /<(?:cmd|command|exec|pager|program|receive-pack|upload-pack|git-upload-pack|shell|tool)>/iu;

function extractExecOptionsFromGitHelp(cmd: string, helpText: string): readonly DiscoveredExecOption[] {
  const found: DiscoveredExecOption[] = [];
  const seen = new Set<string>();
  for (const line of helpText.split("\n")) {
    const m = /^\s{1,8}(?:-([A-Za-z0-9]),\s*)?(--(?:\[no-\])?[a-z0-9][a-z0-9-]*)(.*)$/u.exec(line);
    if (m === null) continue;
    const rawLong = m[2];
    const rest = m[3] ?? "";
    if (rawLong === undefined) continue;
    const canonicalLong = rawLong.startsWith("--[no-]") ? `--${rawLong.slice(7)}` : rawLong;
    const isTemplateHookDir =
      canonicalLong === "--template" && (cmd === "clone" || cmd === "init" || cmd === "init-db");
    const isExecOpt = EXEC_LONG_NAME_RE.test(canonicalLong) || isTemplateHookDir || EXEC_METAVAR_RE.test(rest);
    if (!isExecOpt || (cmd === "column" && canonicalLong === "--command")) continue;
    const key = `${cmd}:${canonicalLong}:${m[1] ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({
      cmd,
      longFlag: canonicalLong,
      ...(m[1] !== undefined ? { shortChar: m[1] } : {}),
    });
  }
  return found;
}

function buildAbbrevPrefix(longFlag: string): string {
  return longFlag.length > 5 ? longFlag.slice(0, longFlag.length - 2) : longFlag;
}

function buildDeniedArgvsForOption(opt: DiscoveredExecOption): readonly (readonly string[])[] {
  const out: (readonly string[])[] = [];
  if (opt.longFlag !== undefined) {
    const prefix = buildAbbrevPrefix(opt.longFlag);
    out.push(
      [opt.cmd, opt.longFlag, "echo pwn"],
      [opt.cmd, `${opt.longFlag}=echo pwn`],
      [opt.cmd, `${prefix}=echo pwn`],
    );
  }
  if (opt.shortChar !== undefined) {
    out.push(
      [opt.cmd, `-${opt.shortChar}`, "echo pwn"],
      [opt.cmd, `-${opt.shortChar}echo pwn`],
      [opt.cmd, `-q${opt.shortChar}echo pwn`],
    );
  }
  return out;
}

it("机械对照本机 git help -a 与全部子命令 -h：所有取命令/程序/pager/pack/exec 的选项（含 =、短参连写、缩写）一律拒", async () => {
  const allCmds = await listAllLocalGitSubcommands();
  expect(allCmds.length).toBeGreaterThan(50);

  const perCmd = await mapWithConcurrency(allCmds, 16, async (cmd) =>
    extractExecOptionsFromGitHelp(cmd, await runHelpAsync("git", [cmd, "-h"])),
  );
  const discovered = perCmd.flat();

  expect(discovered.some((d) => d.cmd === "grep" && d.shortChar === "O")).toBe(true);
  expect(discovered.some((d) => d.cmd === "fetch" && d.longFlag === "--upload-pack")).toBe(true);
  expect(discovered.some((d) => d.cmd === "clone" && d.shortChar === "u")).toBe(true);
  expect(discovered.some((d) => d.cmd === "archive" && d.longFlag === "--exec")).toBe(true);
  expect(discovered.some((d) => d.cmd === "rebase" && d.shortChar === "x")).toBe(true);
  expect(discovered.some((d) => d.cmd === "push" && d.longFlag === "--receive-pack")).toBe(true);

  const deniedArgvs = discovered.flatMap(buildDeniedArgvsForOption);
  for (const argv of deniedArgvs) {
    expect(resolveGitCommandSync(argv), `必须拒绝：git ${argv.join(" ")}`).toMatchObject({ kind: "deny" });
  }
});

function parseRealGhFlags(helpText: string): {
  readonly valLong: readonly string[];
  readonly boolLong: readonly string[];
} {
  const valLong: string[] = [];
  const boolLong: string[] = [];
  let inFlags = false;
  for (const line of helpText.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "FLAGS" || trimmed === "INHERITED FLAGS") { inFlags = true; continue; }
    if (inFlags && line.length > 0 && !line.startsWith(" ")) { inFlags = false; continue; }
    if (!inFlags || !trimmed.startsWith("-")) continue;
    const spec = trimmed.split(/\s{2,}/u)[0] ?? "";
    const m = /^(?:-[A-Za-z0-9],\s*)?(--[a-z0-9][a-z0-9-]*)(.*)$/u.exec(spec.trim());
    if (m?.[1] === undefined) continue;
    const rest = (m[2] ?? "").trim();
    if (rest.length === 0 || rest.startsWith("[=true|false]")) boolLong.push(m[1]);
    else valLong.push(m[1]);
  }
  return { valLong, boolLong };
}

it("机械对照本机 gh 各读子命令 --help：选项表完整同步、未知选项/多余仓库位置参数与 api 路径穿越/% 编码全拒", async () => {
  const bound = "ng-technology-llc/orca-board";
  const keys = [...GH_SAFE_READ_SUBCOMMANDS];
  const helpTexts = await mapWithConcurrency(keys, 16, async (key) => {
    const [group, action] = key.split(":");
    return {
      key,
      group: group ?? "",
      action: action ?? "",
      text: group !== undefined && action !== undefined ? await runHelpAsync("gh", [group, action, "--help"]) : "",
    };
  });

  const missingFlags: string[] = [];
  for (const { key, group, action, text } of helpTexts) {
    const tuple = GENERATED_GH_READ_RULES[key];
    expect(tuple, `缺少生成表项：${key}`).toBeDefined();
    const boolLongSet = new Set((tuple?.[0] ?? "").split(" ").filter(Boolean));
    const valLongSet = new Set((tuple?.[1] ?? "").split(" ").filter(Boolean));
    const real = parseRealGhFlags(text);

    for (const f of real.valLong) {
      if (!valLongSet.has(f)) missingFlags.push(`${key} valLong ${f}`);
    }
    for (const f of real.boolLong) {
      if (!boolLongSet.has(f)) missingFlags.push(`${key} boolLong ${f}`);
    }
    expect(
      analyzeGhCommand([group, action, "--nonexistent-future-flag-xyz"], { boundRepo: bound }),
      `${key} 未知选项必须 fail-closed`,
    ).toMatchObject({ kind: "deny", code: "unrecognized_flag" });
  }
  expect(missingFlags, `漏掉真实 gh --help 选项：\n${missingFlags.join("\n")}`).toEqual([]);

  for (const args of [
    ["repo", "view", "-b", bound, "other-org/private"],
    ["repo", "view", bound, "other-org/private"],
    ["repo", "clone", bound, "./dir", "extra-arg"],
    ["issue", "list", "other-org/private"],
    ["api", "-X", "POST", `repos/${bound}/../../other/repo/issues/1/comments`, "-f", "body=x"],
    ["api", "-X", "POST", `repos/${bound}/%2e%2e/other/repo/issues/1/comments`, "-f", "body=x"],
    ["api", "-X", "POST", `repos/${bound}/./issues/1/comments`, "-f", "body=x"],
    ["api", "-X", "POST", `repos/${bound}/issues%2f1`, "-f", "body=x"],
    ["api", "-X", "POST", `repos/${bound}\\..\\other`, "-f", "body=x"],
  ]) {
    expect(
      analyzeGhCommand(args, { boundRepo: bound }),
      `绑定仓库下必须拒绝：gh ${args.join(" ")}`,
    ).toMatchObject({ kind: "deny", code: "repo_mismatch" });
  }
});
