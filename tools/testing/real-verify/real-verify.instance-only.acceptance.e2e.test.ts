// #224 验收测试（真进程）：verify:real 只认 --instance。外面传进来的 --orca-home、--name（第 1 条），
// 以及查出有同样问题的 --url、ORCA_URL（第 2 条），不管撞没撞交办人那份，一律在动手前拒跑：
// 退出码非 0，标准错误里写明改用 --instance；不装服务（假 systemctl 一次没被调、没写单元文件），
// 不建目录（沙箱里除 pnpm 自己的锁和缓存外没多出目录），不起进程（入口之后没有别的 node 进程，替身 hc 一次没被调）。
// 每条都让入口去跑 `service install`：入口要是没拒，就会起 orca、调到假 systemctl、建出目录，这条就红。
// 第 2 条为什么管 --url、ORCA_URL：开跑打印的端口是本实例的，带上它们后命令实际连的是地址里的端口
// （ORCA_URL 时 serve 实际监听的、service install 探活的也是它），跟 --orca-home、--name 是同一类问题。
// 值都不撞交办人那份：目录放在本测试的临时沙箱里，服务名随手取，地址用一个刚空出来的本机端口。
// 安全：沙箱同 #223（临时 HOME 和全部 XDG 目录、假服务管理器、替身 hc、两条安全带）；各条并发跑，各用各的沙箱。
import { readdir } from "node:fs/promises";
import { join, sep } from "node:path";
import { expect, it } from "vitest";
import { OWNER_PORT, freePort, ownerCopy, recordMark, runEntry } from "./real-verify.acceptance.e2e-helper.ts";
import {
  REFUSED_BEFORE_ACTING,
  refusalVerdict,
  requireEntryGuard,
  type RefusalVerdict,
} from "./real-verify.checks.acceptance.e2e-helper.ts";
import {
  createHcSandbox,
  hcCalls,
  probeMark,
  processesAfterEntry,
  untouched,
  type HcSandbox,
} from "./real-verify.hc-session.acceptance.e2e-helper.ts";

const INSTALL = ["service", "install", "--timeout-ms", "500"];
const OTHER_NAME = "verify-224-elsewhere";
/** pnpm runs the entry and keeps its own locks, cache and store in the sandbox; those dirs are not the entry's doing. */
const PNPM_OWN_RE = /(?:^|\/)pnpm(?:-[^/]*)?(?:\/|$)/u;

interface Invocation {
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
}

interface Case {
  readonly way: string;
  /** What to run, given the sandbox root and a local port nobody listens on. */
  readonly build: (at: { readonly root: string; readonly port: number }) => Invocation;
}

function otherHome(root: string): string {
  return join(root, "elsewhere", "orca-home");
}

function otherUrl(port: number): string {
  return `http://127.0.0.1:${String(port)}`;
}

const CRITERION_ONE: readonly Case[] = [
  { way: "--orca-home <目录>（跟在 service install 后面）", build: ({ root }) => ({ args: [...INSTALL, "--orca-home", otherHome(root)] }) },
  { way: "--orca-home=<目录>", build: ({ root }) => ({ args: [...INSTALL, `--orca-home=${otherHome(root)}`] }) },
  { way: "--orca-home <目录>（放在命令前面）", build: ({ root }) => ({ args: ["--orca-home", otherHome(root), ...INSTALL] }) },
  { way: "--name <服务名>", build: () => ({ args: [...INSTALL, "--name", OTHER_NAME] }) },
  { way: "--name=<服务名>", build: () => ({ args: [...INSTALL, `--name=${OTHER_NAME}`] }) },
];

const CRITERION_TWO: readonly Case[] = [
  { way: "--url <地址>", build: ({ port }) => ({ args: ["--url", otherUrl(port), ...INSTALL] }) },
  { way: "--url=<地址>", build: ({ port }) => ({ args: [`--url=${otherUrl(port)}`, ...INSTALL] }) },
  { way: "ORCA_URL=<地址>", build: ({ port }) => ({ args: INSTALL, env: { ORCA_URL: otherUrl(port) } }) },
];

interface InstanceOnlyVerdict extends RefusalVerdict {
  /** Dirs under the sandbox that appeared during the run (pnpm's own left out). */
  readonly createdDirs: readonly string[];
  /** argv[1] of every node process started after the entry; null when the entry never loaded. */
  readonly processesStarted: readonly string[] | null;
  readonly hcCalls: readonly string[];
  readonly realHerdrCoreAccesses: readonly string[];
}

const REFUSED_WITHOUT_ACTING: InstanceOnlyVerdict = {
  ...REFUSED_BEFORE_ACTING,
  createdDirs: [],
  processesStarted: [],
  hcCalls: [],
  realHerdrCoreAccesses: [],
};

async function dirsUnder(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1).split(sep).join("/"))
    .filter((rel) => !PNPM_OWN_RE.test(rel))
    .sort();
}

async function runAndJudge(h: HcSandbox, call: Invocation): Promise<{ readonly verdict: InstanceOnlyVerdict; readonly output: string }> {
  const dirsBefore = await dirsUnder(h.sb.root);
  const seatbeltMark = await recordMark(h.sb);
  const processMark = await probeMark(h);
  const run = await runEntry(h.sb, call.args, call.env);
  const processes = await processesAfterEntry(h, processMark, await probeMark(h));
  const base = await refusalVerdict(h.sb, run, /--instance/u, seatbeltMark);
  const verdict: InstanceOnlyVerdict = {
    ...base,
    createdDirs: (await dirsUnder(h.sb.root)).filter((dir) => !dirsBefore.includes(dir)),
    processesStarted: processes === null ? null : processes.map((p) => p.argv1 ?? "<no argv1>"),
    hcCalls: (await hcCalls(h)).map((c) => c.args.join(" ")),
    realHerdrCoreAccesses: (await untouched(h)).realHerdrCore,
  };
  return { verdict, output: `${run.stdout}\n${run.stderr}` };
}

/** Runs the case in its own sandbox (the cases run concurrently) and removes the sandbox afterwards. */
async function judgeInSandbox(c: Case): Promise<{ readonly verdict: InstanceOnlyVerdict; readonly output: string }> {
  const h = await createHcSandbox();
  try {
    return await runAndJudge(h, c.build({ root: h.sb.root, port: await freePort() }));
  } finally {
    await h.sb.cleanup();
  }
}

it.concurrent.each(CRITERION_ONE)("#224 1 外面传 $way：退出码非 0，报错说明改用 --instance，不装服务、不建目录、不起进程", async (c) => {
  const { verdict, output } = await judgeInSandbox(c);
  expect(verdict, output).toEqual(REFUSED_WITHOUT_ACTING);
});

it.concurrent.each(CRITERION_TWO)("#224 2 同类参数里查出同样问题的 $way（打印的端口跟实际连的不一样）：退出码非 0，报错说明改用 --instance，不装服务、不建目录、不起进程", async (c) => {
  const { verdict, output } = await judgeInSandbox(c);
  expect(verdict, output).toEqual(REFUSED_WITHOUT_ACTING);
});

// 验收打回：工单写的是「--orca-home <任意值> 或 --name <任意值>」「不管撞没撞交办人那份」都要报错说明改用 --instance。
// 撞上交办人那份的值照旧被拒（#215 的拒跑测试管原因里点名撞了什么，本条不管），但报错里也得写明改用 --instance；
// 第 2 条查出的 --url、ORCA_URL 同理。指进交办人那份目录、指到 47821 的几条，先用安全探针确认拒跑已生效（requireEntryGuard）。
const OWNER = ownerCopy();
const OWNER_URL = `http://127.0.0.1:${String(OWNER_PORT)}`;

const OWNER_VALUES: readonly Case[] = [
  { way: "--orca-home <交办人那份的配置目录>", build: () => ({ args: [...INSTALL, "--orca-home", OWNER.configDir] }) },
  { way: "--name orca-board（交办人那份的服务名）", build: () => ({ args: [...INSTALL, "--name", "orca-board"] }) },
  { way: "--url 指到 47821", build: () => ({ args: ["--url", OWNER_URL, ...INSTALL] }) },
  { way: "ORCA_URL 指到 47821", build: () => ({ args: INSTALL, env: { ORCA_URL: OWNER_URL } }) },
];

it.concurrent.each(OWNER_VALUES)("#224 1、2 外面传的 $way 撞上交办人那份：照旧拒跑，报错也说明改用 --instance，不装服务、不建目录、不起进程", async (c) => {
  await requireEntryGuard();
  const { verdict, output } = await judgeInSandbox(c);
  expect(verdict, output).toEqual(REFUSED_WITHOUT_ACTING);
});
