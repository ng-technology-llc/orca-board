// #215 验收测试（真进程）：拒跑（2）。小单列的每种情况各一条：都在动手前退出、退出码非 0、标准错误里说明原因，
// 假 systemctl 一次都没被调，<临时 XDG_CACHE_HOME> 下没建目录，没写单元文件。
// 每条都让入口去跑 `service install`：入口要是没拒，就会调到假 systemctl、建出目录，这条就红。
// 安全：沙箱同 real-verify.acceptance.e2e.test.ts（临时 HOME/XDG、假服务管理器、连不上真的服务管理器、安全带）；各条并发跑，各用各的沙箱。
// 指进交办人那份目录、指到 47821 的几条，先用安全的探针确认入口的拒跑已经生效（requireEntryGuard），没生效就直接失败、不往下跑。
import { userInfo } from "node:os";
import { sep } from "node:path";
import { expect, it } from "vitest";
import {
  REFUSED_BEFORE_ACTING,
  refusalVerdict,
  requireEntryGuard,
} from "./real-verify.checks.acceptance.e2e-helper.ts";
import {
  OWNER_PORT,
  createSandbox,
  ownerCopy,
  recordMark,
  runEntry,
  type Sandbox,
} from "./real-verify.acceptance.e2e-helper.ts";

/** The cases run concurrently, so each one owns and cleans up its own sandbox. */
async function inSandbox(fn: (sb: Sandbox) => Promise<void>): Promise<void> {
  const sb = await createSandbox();
  try {
    await fn(sb);
  } finally {
    await sb.cleanup();
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** The reason must name at least one of these (a path under the account home may be printed as `~/...`). */
function mentions(...needles: string[]): RegExp {
  const home = userInfo().homedir;
  const forms = needles.flatMap((n) => (n.startsWith(`${home}${sep}`) ? [n, `~${n.slice(home.length)}`] : [n]));
  return new RegExp(forms.map(escapeRegExp).join("|"), "u");
}

const OWNER = ownerCopy();
const PORT = String(OWNER_PORT);
const TIMEOUT = ["--timeout-ms", "500"];
const INSTALL = ["service", "install", ...TIMEOUT];

interface RefusalCase {
  readonly way: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly why: RegExp;
}

const REFUSALS: readonly RefusalCase[] = [
  { way: "外面传的 --orca-home 撞上交办人那份（配置目录）", args: ["service", "install", "--orca-home", OWNER.configDir, ...TIMEOUT], env: {}, why: mentions("--orca-home", OWNER.configDir) },
  { way: "外面传的 ORCA_HOME 撞上交办人那份（数据目录）", args: INSTALL, env: { ORCA_HOME: OWNER.dataDir }, why: mentions("ORCA_HOME", OWNER.dataDir) },
  { way: "外面传的 ORCA_DATA_DIR 撞上交办人那份", args: INSTALL, env: { ORCA_DATA_DIR: OWNER.dataDir }, why: mentions("ORCA_DATA_DIR", OWNER.dataDir) },
  { way: "外面传的 ORCA_STATE_DIR 撞上交办人那份", args: INSTALL, env: { ORCA_STATE_DIR: OWNER.stateDir }, why: mentions("ORCA_STATE_DIR", OWNER.stateDir) },
  { way: "外面传的 ORCA_LOG_DIR 撞上交办人那份", args: INSTALL, env: { ORCA_LOG_DIR: OWNER.logDir }, why: mentions("ORCA_LOG_DIR", OWNER.logDir) },
  { way: "--port 47821", args: ["service", "install", "--port", PORT, ...TIMEOUT], env: {}, why: mentions(PORT) },
  { way: "ORCA_PORT=47821", args: INSTALL, env: { ORCA_PORT: PORT }, why: mentions(PORT) },
  { way: "--url 指到 47821", args: ["--url", `http://127.0.0.1:${PORT}`, ...INSTALL], env: {}, why: mentions(PORT) },
  { way: "ORCA_URL 指到 47821", args: INSTALL, env: { ORCA_URL: `http://localhost:${PORT}` }, why: mentions(PORT) },
  { way: "--name orca-board", args: ["service", "install", "--name", "orca-board", ...TIMEOUT], env: {}, why: /--name|\borca-board\b(?![-/])/u },
  { way: "ORCA_HOME 设成空串", args: INSTALL, env: { ORCA_HOME: "" }, why: mentions("ORCA_HOME") },
  { way: "ORCA_HOME 设成空白", args: INSTALL, env: { ORCA_HOME: "   " }, why: mentions("ORCA_HOME") },
];

it.concurrent.each(REFUSALS)("#215 2 $way：动手前退出、说明原因，不调假 systemctl、不建目录", async ({ args, env, why }) => {
  await requireEntryGuard();
  await inSandbox(async (sb) => {
    const mark = await recordMark(sb);
    const run = await runEntry(sb, args, env);
    expect(await refusalVerdict(sb, run, why, mark), `${run.stdout}\n${run.stderr}`).toEqual(REFUSED_BEFORE_ACTING);
  });
});

const BAD_NAMES = ["UPPER", "under_score", "dot.name", "../escape", "a/b"];

it.concurrent.each(BAD_NAMES)("#215 2 名字不合规（--instance %s）：动手前退出、说明原因，不调假 systemctl、不建目录", async (name) => {
  await requireEntryGuard();
  await inSandbox(async (sb) => {
    const mark = await recordMark(sb);
    const run = await runEntry(sb, ["--instance", name, ...INSTALL]);
    expect(await refusalVerdict(sb, run, mentions("--instance", name), mark), `${run.stdout}\n${run.stderr}`).toEqual(REFUSED_BEFORE_ACTING);
  });
});
