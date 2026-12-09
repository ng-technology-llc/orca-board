// #287（并进 #288）验收测试（真进程）：verify:real 只拦会决定实例目录、服务名、端口、后台地址的参数，--clean 不管环境里带着什么都清掉本实例，
// 开跑打印的端口跟实际用的一致（做不到就动手前拒跑）。入口当黑盒：起 `pnpm run verify:real -- …`，看退出码和输出、假 systemctl 和替身 hc 收到的调用、
// 目录有没有建或删、入口之后起了哪些进程、orca 进程拿到的参数、本测试起的本机监听收到的连接和请求、后台实际监听的端口、安全带记下的读写和连接。
// 名字带「#287 n」的是快车道时写的（提交 3905482），带「287-1 n」的是照计划 v2 小单 287-1 的验收标准第 n 条补的或收紧的。
// 第 1 条：orca 子命令里同名但不决定这四样的参数（run 的 --name 是 agent 名、pair 的 --name 是设备名、run 在 agy/claude/claude_code 后面的参数都交给 agent），
//   照常原样交给 orca：orca 进程拿到的参数跟传进去的一字不差；run --name 那条另起一个记请求的本机替身后台，看 orca 真把这个名字当 agent 名发出去。
//   287-1 1 另外要求开跑打印的端口是本实例的端口（照 #215 的测试，用 host-runtime 从实例目录推导的隔离端口当准），不是 agent 后面 --port 的值（空闲端口、47821 各测）。
// 第 2 条：各子命令里决定这四样的参数（run/push/gh 代理/setup/open/pair/device/tailscale/生成的命令/serve/service 的 --url、--orca-home，
//   命令前面的全局 --url、--orca-home（git 只认命令前面的，git 后面整串交给 git，这里不要求拦），service 的 --name，认不出的子命令里的这三样，
//   run --name agy --url/--orca-home … claude 这种带值选项的值像 agent 名的）和环境变量 ORCA_URL（不带 --clean），不管撞没撞交办人那份，都照 #224 拒跑：
//   退出码非 0，报错写明改用 --instance，不装服务、不建目录、不起进程。serve/service/tailscale check 的 --port 撞上 47821 照旧拒跑，报错点名 47821。
//   这一条主干上本来就过，防的是放得太宽。
// 第 3 条：环境里分别带着非空 ORCA_URL（指向本测试起的记连接的本机端口、撞上交办人那份的 47821）、ORCA_PORT=0、ORCA_PORT=47821、ORCA_PORT=abc、
//   ORCA_TOKEN_FILE（测试自己的凭据文件，里面的后台地址指向本测试起的记连接的本机端口；交办人那份的凭据路径），或者实例 config.toml 里 server.port = 0，
//   跑 --clean：退出码 0，本实例目录删掉，假 systemctl 收到的是本实例服务的停用，那些地址一次没被连，交办人那份一样没碰（47821 和交办人的凭据文件由安全带记）。
// 第 4 条：--port 0、--port=0、ORCA_PORT=0、config.toml 里 server.port = 0 跑 serve：动手前拒跑，报错提到 port；--port abc、ORCA_PORT=abc、
//   config.toml 的 server.port 不合法、config.toml 解析不了、server.port 撞上 47821：动手前拒跑（退出码非 0、不装服务、不建目录、不起进程、没监听）。
//   #288 第 2 条两处照计划第 3 节定下的做法：实例 config.toml 写了合法的 server.port 跑 serve，不拒，打印的端口等于实际监听的（就是配置里那个）；
//   环境里有非空 ORCA_TOKEN_FILE 跑 agents list，动手前拒跑，报错写明改用 --instance，凭据里的地址一次没被连，指向交办人那份的凭据路径时那个文件没被读。
// 安全：沙箱同 #223（临时 HOME 和全部 XDG 目录、假服务管理器、替身 hc、两条安全带）；各条并发跑，各用各的沙箱，起的进程连同进程组收尾时全部杀掉。
// 指向交办人那份（47821、交办人的目录和凭据路径）的几条，先用安全探针确认拒跑已生效（requireEntryGuard）。
import { spawn } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseJson } from "@orca-board/contract";
import { deriveIsolatedPort } from "@orca-board/host-runtime";
import { expect, it } from "vitest";
import { z } from "zod";
import { OWNER_PORT, exists, freePort, listDir, managerCalls, ownerCopy, recordMark, recordsSince, runEntry, type RunResult, type Sandbox } from "./real-verify.acceptance.e2e-helper.ts";
import { REFUSED_BEFORE_ACTING, refusalVerdict, requireEntryGuard, type RefusalVerdict } from "./real-verify.checks.acceptance.e2e-helper.ts";
import { createHcSandbox, hcCalls, plant, probeMark, processesAfterEntry, untouched, type HcSandbox } from "./real-verify.hc-session.acceptance.e2e-helper.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const RUN_TIMEOUT_MS = 15_000;
const ORCA_BIN_RE = /(?:^|\/)apps\/cli\/src\/bin\.ts$/u;
const PRINTED_PORT_RE = /(?<![\w-])port=(\d+)/u;
const LISTENING_RE = /listening on http:\/\/127\.0\.0\.1:(\d+)\//u;
const PNPM_OWN_RE = /(?:^|\/)pnpm(?:-[^/]*)?(?:\/|$)/u;
const UNIT_RE = /^orca-board-[0-9a-f]{8}\.service$/u;
const INSTALL = ["service", "install", "--timeout-ms", "500"];
const TOKEN = "verify287".repeat(5);
const OTHER_NAME = "verify-287-elsewhere";
const OWNER_URL = `http://127.0.0.1:${String(OWNER_PORT)}`;
/** The owner's credential path (where orca keeps the owner's credential in the owner's config dir); the seatbelt records any read of it. */
const OWNER_CREDENTIAL = join(ownerCopy().configDir, "owner-credential.json");

const isCode = (err: unknown, code: string): boolean => err instanceof Error && "code" in err && err.code === code;

async function inSandbox<T>(fn: (h: HcSandbox) => Promise<T>): Promise<T> {
  const h = await createHcSandbox();
  try { return await fn(h); } finally { await h.sb.cleanup(); }
}

/** The port the entry printed when it started (`port=<n>`), or null. */
const printedPort = (text: string): number | null => { const port = PRINTED_PORT_RE.exec(text)?.[1]; return port === undefined ? null : Number(port); };

type Received = Readonly<Record<"method" | "url" | "body", string>>;
interface Listener { readonly port: number; readonly connections: () => number; readonly requests: () => readonly Received[]; readonly close: () => Promise<void> }

/** An HTTP listener on 127.0.0.1:`port` (0 = a free one) that records connections and requests and answers 500; null when the port is taken. */
function listen(port: number): Promise<Listener | null> {
  let connections = 0;
  const requests: Received[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => { body += c.toString("utf8"); });
    req.on("end", () => { requests.push({ method: req.method ?? "", url: req.url ?? "", body }); res.statusCode = 500; res.end("{}"); });
  });
  server.on("connection", () => { connections += 1; });
  const close = (): Promise<void> => new Promise((r) => { server.closeAllConnections(); server.close(() => { r(); }); });
  return new Promise((done, fail) => {
    server.once("error", (err) => { if (isCode(err, "EADDRINUSE")) done(null); else fail(err); });
    server.listen(port, "127.0.0.1", () => { const addr = server.address(); done({ port: typeof addr === "object" && addr !== null ? addr.port : port, connections: () => connections, requests: () => [...requests], close }); });
  });
}

const listenAny = async (): Promise<Listener> => (await listen(0)) ?? Promise.reject(new Error("could not listen on a free local port"));

const urlOf = (port: number): string => `http://127.0.0.1:${String(port)}`;

/** Learns an instance's port from a harmless run (`agents list` without a credential connects nowhere), then listens on it; next instance if that port is taken. */
async function listenOnInstancePort(h: HcSandbox, names: readonly string[]): Promise<{ readonly name: string; readonly listener: Listener }> {
  for (const name of names) {
    const run = await runEntry(h.sb, ["--instance", name, "agents", "list"]);
    const port = printedPort(run.stderr);
    if (port === null) throw new Error(`no port=… printed for --instance ${name}:\n${run.stderr}`);
    const listener = await listen(port);
    if (listener !== null) return { name, listener };
  }
  throw new Error(`every instance port was taken: ${names.join(", ")}`);
}

const plantOwnerCredential = (h: HcSandbox, instance: string): Promise<void> => plant(join(h.sb.verifyRoot, instance, "config"), { "owner-credential.json": JSON.stringify({ token: TOKEN }) });

/** A restricted credential file of this test (outside the instance) whose backend address is `127.0.0.1:<port>`; returns its path. */
async function writeRoleCredential(h: HcSandbox, port: number): Promise<string> {
  const file = join(h.sb.root, "role-credential.json");
  return writeFile(file, JSON.stringify({ token: TOKEN, backendUrl: urlOf(port), contractVersion: "verify-287", isWorkerRole: false }), "utf8").then(() => file);
}

const ArgvSchema = z.array(z.string());

/** Env that also loads a probe recording each node process's argv; `orcaArgs` = what every orca CLI process got after its script path. */
async function argvProbe(h: HcSandbox): Promise<{ readonly env: Record<string, string>; readonly orcaArgs: () => Promise<string[][]> }> {
  const log = join(h.sb.root, "argv-probe.log");
  const probe = join(h.sb.root, "argv-probe.mjs");
  await writeFile(probe, `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv) + "\\n");\n`, "utf8");
  const orcaArgs = async (): Promise<string[][]> => {
    const text = (await exists(log)) ? await readFile(log, "utf8") : "";
    return text.split("\n").filter((l) => l !== "").map((l) => parseJson(l, ArgvSchema))
      .filter((argv) => ORCA_BIN_RE.test(argv[1] ?? "")).map((argv) => argv.slice(2));
  };
  return { env: { NODE_OPTIONS: `${h.sb.env["NODE_OPTIONS"] ?? ""} --import=${pathToFileURL(probe).href}` }, orcaArgs };
}

/** Kills the whole process group (no strays); an already finished group is fine. */
function killGroup(pid: number | undefined): void {
  try { if (pid !== undefined) process.kill(-pid, "SIGKILL"); } catch (err: unknown) { if (!isCode(err, "ESRCH")) throw err; }
}

/** `verify:real -- <args>` that may start a backend: stops (whole process group) as soon as it prints "listening on", or when it exits. */
async function runUntilListening(sb: Sandbox, args: readonly string[], extraEnv: Readonly<Record<string, string>> = {}): Promise<RunResult & { readonly listenedOn: number | null }> {
  const child = spawn("pnpm", ["--silent", "run", "verify:real", "--", ...args], { cwd: REPO_ROOT, env: { ...sb.env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let output = "";
  const closed = new Promise<number | null>((r) => { child.once("close", (code) => { r(code); }); });
  const signal = AbortSignal.timeout(RUN_TIMEOUT_MS);
  const seen = await new Promise<{ readonly listenedOn: number | null; readonly timedOut: boolean }>((done) => {
    signal.addEventListener("abort", () => { done({ listenedOn: null, timedOut: true }); }, { once: true });
    const onData = (c: Buffer): void => { output += c.toString("utf8"); const port = LISTENING_RE.exec(output)?.[1]; if (port !== undefined) done({ listenedOn: Number(port), timedOut: false }); };
    child.stdout.on("data", onData); child.stderr.on("data", onData);
    child.once("close", () => { done({ listenedOn: null, timedOut: false }); });
  });
  killGroup(child.pid);
  const code = await closed;
  return { ...seen, code: seen.listenedOn === null && !seen.timedOut ? code : null, stdout: output, stderr: output };
}

/** createdDirs: dirs under the sandbox that appeared during the run (pnpm's own left out); processesStarted: argv[1] of every node process started after the entry (null when the entry never loaded). */
interface Refusal extends RefusalVerdict { readonly createdDirs: readonly string[]; readonly processesStarted: readonly string[] | null; readonly hcCalls: readonly string[]; readonly realHerdrCoreAccesses: readonly string[] }

/** Same verdict as #224's: refused before acting, nothing installed, created or started. */
const REFUSED_WITHOUT_ACTING: Refusal = { ...REFUSED_BEFORE_ACTING, createdDirs: [], processesStarted: [], hcCalls: [], realHerdrCoreAccesses: [] };

const dirsUnder = async (root: string): Promise<string[]> => (await readdir(root, { recursive: true, withFileTypes: true })).filter((e) => e.isDirectory())
  .map((e) => join(e.parentPath, e.name).slice(root.length + 1).split(sep).join("/")).filter((rel) => !PNPM_OWN_RE.test(rel)).sort();

async function judge<R extends RunResult>(h: HcSandbox, exec: () => Promise<R>, why: RegExp): Promise<{ readonly run: R; readonly verdict: Refusal; readonly output: string }> {
  const dirsBefore = await dirsUnder(h.sb.root);
  const seatbeltMark = await recordMark(h.sb);
  const processMark = await probeMark(h);
  const run = await exec();
  const processes = await processesAfterEntry(h, processMark, await probeMark(h));
  const verdict: Refusal = {
    ...(await refusalVerdict(h.sb, run, why, seatbeltMark)), createdDirs: (await dirsUnder(h.sb.root)).filter((dir) => !dirsBefore.includes(dir)),
    processesStarted: processes === null ? null : processes.map((p) => p.argv1 ?? "<no argv1>"),
    hcCalls: (await hcCalls(h)).map((c) => c.args.join(" ")), realHerdrCoreAccesses: (await untouched(h)).realHerdrCore,
  };
  return { run, verdict, output: `${run.stdout}\n${run.stderr}` };
}

// ---- 第 1 条：同名但不决定目录、服务名、端口、地址的参数，照常原样交给 orca ----

const PASS_THROUGH: ReadonlyArray<{ readonly way: string; readonly args: readonly string[] }> = [
  { way: "run --name=<agent 名>", args: ["run", "--name=agent287", "agy"] }, { way: "pair --name <设备名>", args: ["pair", "--name", "device287"] },
  { way: "run agy 后面交给 agent 的 --name", args: ["run", "agy", "--name", "agent287"] }, { way: "run agy 后面交给 agent 的 --url", args: ["run", "agy", "--url", "http://127.0.0.1:9/"] },
];

it.concurrent.each(PASS_THROUGH)("#287 1 $way 不被拒：orca 原样拿到这些参数，没碰交办人那份", ({ args }) => inSandbox(async (h) => {
  const probe = await argvProbe(h);
  const mark = await recordMark(h.sb);
  const run = await runEntry(h.sb, args, probe.env);
  expect({ timedOut: run.timedOut, orcaStartedWith: await probe.orcaArgs(), ownerCopyOrPortAccesses: (await recordsSince(h.sb, mark)).violations }, `${run.stdout}\n${run.stderr}`)
    .toEqual({ timedOut: false, orcaStartedWith: [args], ownerCopyOrPortAccesses: [] });
}));

const LaunchBodySchema = z.object({ name: z.string().optional() });

it.concurrent("#287 1 run --name <agent 名> 不被拒：orca 原样拿到参数，并把这个名字当 agent 名发给本实例后台（本机替身后台记下的请求）", () => inSandbox(async (h) => {
  const { name, listener } = await listenOnInstancePort(h, ["name-287-a", "name-287-b", "name-287-c"]);
  try {
    await plantOwnerCredential(h, name);
    const probe = await argvProbe(h);
    const args = ["run", "--name", "agent287", "agy"];
    const run = await runEntry(h.sb, ["--instance", name, ...args], probe.env);
    const launched = listener.requests().filter((r) => r.method === "POST" && r.url.endsWith("/agents/launch"))
      .map((r) => parseJson(r.body, LaunchBodySchema).name ?? null);
    expect({ orcaStartedWith: await probe.orcaArgs(), launchedAgentNames: launched }, `${run.stdout}\n${run.stderr}`)
      .toEqual({ orcaStartedWith: [args], launchedAgentNames: ["agent287"] });
  } finally { await listener.close(); }
}));

/** [label, what follows the agent name] — everything after agy/claude/claude_code goes to the agent; `free` is a local port nobody listens on. */
const AGENT_TAILS: ReadonlyArray<readonly [string, (free: number) => readonly string[]]> = [
  ["--name", () => ["--name", "agent287"]], ["--url", () => ["--url", "http://127.0.0.1:9/"]],
  ["--port <空闲端口>", (free) => ["--port", String(free)]], ["--port 47821（交办人那份的端口）", () => ["--port", String(OWNER_PORT)]],
];

const KEEPS_INSTANCE_PORT: ReadonlyArray<{ readonly way: string; readonly args: (free: number) => readonly string[] }> = [
  { way: "run --name <agent 名> agy", args: () => ["run", "--name", "agent287", "agy"] }, { way: "run --name=<agent 名> agy", args: () => ["run", "--name=agent287", "agy"] },
  { way: "pair --name <设备名>", args: () => ["pair", "--name", "device287"] },
  ...["agy", "claude", "claude_code"].flatMap((agent) => AGENT_TAILS.map(([label, tail]) => ({ way: `run ${agent} 后面交给 agent 的 ${label}`, args: (free: number) => ["run", agent, ...tail(free)] }))),
];

it.concurrent.each(KEEPS_INSTANCE_PORT)("287-1 1 $way 不被拒：orca 原样拿到这些参数，开跑打印的端口是本实例的端口（不是 agent 后面 --port 的值），没碰交办人那份", ({ way, args }) => inSandbox(async (h) => {
  if (way.includes(String(OWNER_PORT))) await requireEntryGuard();
  const probe = await argvProbe(h);
  const mark = await recordMark(h.sb);
  const passed = args(await freePort());
  const run = await runEntry(h.sb, ["--instance", "port-287", ...passed], probe.env);
  expect({ timedOut: run.timedOut, orcaStartedWith: await probe.orcaArgs(), printedPort: printedPort(run.stderr), ownerCopyOrPortAccesses: (await recordsSince(h.sb, mark)).violations }, `${run.stdout}\n${run.stderr}`)
    .toEqual({ timedOut: false, orcaStartedWith: [passed], printedPort: deriveIsolatedPort(join(h.sb.verifyRoot, "port-287")), ownerCopyOrPortAccesses: [] });
}));

// ---- 第 2 条：决定目录、服务名、端口、地址的参数照旧拒跑（主干上本来就过，防放得太宽）----

/** `dir`: a dir inside this test's sandbox, not the instance's; `url`: a local address nobody listens on. */
type At = Readonly<Record<"dir" | "url", string>>;

/** `why`: what the refusal must say (default: to use --instance instead); `owner`: points at the owner's copy, the entry guard is checked first. */
interface Case { readonly way: string; readonly build: (at: At) => { readonly args: readonly string[]; readonly env?: Readonly<Record<string, string>> }; readonly why?: RegExp; readonly owner?: boolean }

const withArgs = (way: string, f: (at: At) => readonly string[]): Case => ({ way, build: (at) => ({ args: f(at) }) });

/** [label, tokens before the flag, tokens after it] for every subcommand whose --url / --orca-home is a backend address / data dir override. */
const URL_AND_HOME_TAKERS: ReadonlyArray<readonly [string, readonly string[], readonly string[]]> = [
  ["run", ["run"], ["agy"]], ["push", ["push"], []], ["gh 代理", ["gh"], ["issue", "list"]], ["setup", ["setup"], []],
  ["open", ["open"], []], ["pair", ["pair"], []], ["device ls", ["device", "ls"], []], ["tailscale check", ["tailscale", "check"], []],
  ["生成的命令 agents list", ["agents", "list"], []],
];

const DECIDING: readonly Case[] = [
  ...URL_AND_HOME_TAKERS.flatMap(([label, head, tail]) => [
    withArgs(`${label} --url`, ({ url }) => [...head, "--url", url, ...tail]),
    withArgs(`${label} --orca-home`, ({ dir }) => [...head, "--orca-home", dir, ...tail]),
  ]),
  withArgs("open --url=", ({ url }) => ["open", `--url=${url}`]), withArgs("pair --orca-home=", ({ dir }) => ["pair", `--orca-home=${dir}`]),
  withArgs("生成的命令 agents list --orca-home=", ({ dir }) => ["agents", "list", `--orca-home=${dir}`]), withArgs("serve --orca-home", ({ dir }) => ["serve", "--orca-home", dir]),
  withArgs("service status --orca-home", ({ dir }) => ["service", "status", "--orca-home", dir]), withArgs("命令前面的全局 --url（run 之前）", ({ url }) => ["--url", url, "run", "agy"]),
  withArgs("命令前面的全局 --orca-home（agents list 之前）", ({ dir }) => ["--orca-home", dir, "agents", "list"]), withArgs("service status --name", () => ["service", "status", "--name", OTHER_NAME]),
  withArgs("service uninstall --name=", () => ["service", "uninstall", `--name=${OTHER_NAME}`]), withArgs("service restart --name", () => ["service", "restart", "--name", OTHER_NAME]),
  { way: "环境变量 ORCA_URL（agents list）", build: ({ url }) => ({ args: ["agents", "list"], env: { ORCA_URL: url } }) },
  { way: "环境变量 ORCA_URL（run --name，本身该放行的参数也不例外）", build: ({ url }) => ({ args: ["run", "--name", "agent287", "agy"], env: { ORCA_URL: url } }) },
];

const DECIDING_OWNER: readonly Case[] = [
  withArgs("run --url 指到 47821", () => ["run", "--url", OWNER_URL, "agy"]), withArgs("push --url 指到 47821", () => ["push", "--url", OWNER_URL]),
  withArgs("gh 代理 --url 指到 47821", () => ["gh", "--url", OWNER_URL, "issue", "list"]), withArgs("setup --url 指到 47821", () => ["setup", "--url", OWNER_URL]),
  withArgs("run --orca-home <交办人那份的配置目录>", () => ["run", "--orca-home", ownerCopy().configDir, "agy"]),
  withArgs("命令前面的全局 --orca-home <交办人那份的配置目录>", () => ["--orca-home", ownerCopy().configDir, "agents", "list"]),
  withArgs("命令前面的全局 --url 指到 47821", () => ["--url", OWNER_URL, "run", "agy"]),
  withArgs("service status --name orca-board（交办人那份的服务名）", () => ["service", "status", "--name", "orca-board"]),
  { way: "环境变量 ORCA_URL 指到 47821（run）", build: () => ({ args: ["run", "agy"], env: { ORCA_URL: OWNER_URL } }) },
];

const PORT_47821 = new RegExp(String(OWNER_PORT), "u");
const owned = (c: Case): Case => ({ ...c, owner: true });

const DECIDING_MORE: readonly Case[] = [
  withArgs("命令前面的全局 --url（git 之前）", ({ url }) => ["--url", url, "git", "status"]), withArgs("命令前面的全局 --orca-home（git 之前）", ({ dir }) => ["--orca-home", dir, "git", "status"]),
  withArgs("run --name agy --url <地址> claude（agy 是 --name 的值，--url 还在 run 自己的选项里）", ({ url }) => ["run", "--name", "agy", "--url", url, "claude"]),
  withArgs("run --name agy --orca-home <目录> claude", ({ dir }) => ["run", "--name", "agy", "--orca-home", dir, "claude"]),
  withArgs("serve --url", ({ url }) => ["serve", "--url", url]), withArgs("service status --url", ({ url }) => ["service", "status", "--url", url]),
  withArgs("认不出的子命令 nosuch-287 --name", () => ["nosuch-287", "--name", OTHER_NAME]), withArgs("认不出的子命令 nosuch-287 --url", ({ url }) => ["nosuch-287", "--url", url]),
  withArgs("认不出的子命令 nosuch-287 --orca-home", ({ dir }) => ["nosuch-287", "--orca-home", dir]),
  ...[
    withArgs("命令前面的全局 --url 指到 47821（git 之前）", () => ["--url", OWNER_URL, "git", "status"]), withArgs("run --name agy --url 指到 47821 claude", () => ["run", "--name", "agy", "--url", OWNER_URL, "claude"]),
    withArgs("命令前面的全局 --orca-home <交办人那份的配置目录>（git 之前）", () => ["--orca-home", ownerCopy().configDir, "git", "status"]),
    withArgs("run --name agy --orca-home <交办人那份的配置目录> claude", () => ["run", "--name", "agy", "--orca-home", ownerCopy().configDir, "claude"]),
  ].map(owned),
  owned({ ...withArgs("tailscale check --port 47821（撞上交办人那份的端口，报错点名 47821）", () => ["tailscale", "check", "--port", String(OWNER_PORT)]), why: PORT_47821 }),
  owned({ ...withArgs("service status --port 47821（撞上交办人那份的端口，报错点名 47821）", () => ["service", "status", "--port", String(OWNER_PORT)]), why: PORT_47821 }),
];

async function judgeRefusal(c: Case): Promise<{ readonly verdict: Refusal; readonly output: string }> {
  return inSandbox(async (h) => {
    const call = c.build({ dir: join(h.sb.root, "elsewhere", "orca-home"), url: urlOf(await freePort()) });
    return judge(h, () => runEntry(h.sb, call.args, call.env), c.why ?? /--instance/u);
  });
}

it.concurrent.each(DECIDING)("#287 2 $way：照旧拒跑，退出码非 0，报错说明改用 --instance，不装服务、不建目录、不起进程", async (c) => {
  const { verdict, output } = await judgeRefusal(c);
  expect(verdict, output).toEqual(REFUSED_WITHOUT_ACTING);
});

it.concurrent.each(DECIDING_OWNER)("#287 2 $way（撞上交办人那份）：照旧拒跑，报错说明改用 --instance，不装服务、不建目录、不起进程", async (c) => {
  await requireEntryGuard();
  const { verdict, output } = await judgeRefusal(c);
  expect(verdict, output).toEqual(REFUSED_WITHOUT_ACTING);
});

it.concurrent.each(DECIDING_MORE)("287-1 2 $way：照旧拒跑，退出码非 0，报错说明改用 --instance（--port 的点名 47821），不装服务、不建目录、不起进程", async (c) => {
  if (c.owner === true) await requireEntryGuard();
  const { verdict, output } = await judgeRefusal(c);
  expect(verdict, output).toEqual(REFUSED_WITHOUT_ACTING);
});

// ---- 第 3 条：--clean 不管环境里带着什么都清掉本实例，不连那些地址，不读交办人的凭据文件 ----

/**
 * `owner`: points at the owner's copy (47821, the owner's credential path), the entry guard is checked first;
 * `env` gets `url` (this test's recording listener) and `tokenFile` (this test's credential whose backend address is that listener);
 * `config`: instance `config/config.toml` planted after the install.
 */
interface CleanCase { readonly way: string; readonly owner: boolean; readonly env: (at: { readonly url: string; readonly tokenFile: string }) => Readonly<Record<string, string>>; readonly config?: string }

const CLEANED = { code: 0, instanceDirLeft: false, disabledThisUnit: true, unitFilesLeft: [], callsForOtherUnits: [], connectionsToTestListener: 0, ownerCopyOrPortAccesses: [] };

/** Installs `--instance clean-287` (env untouched), then runs `--clean` with the case's env and reports what happened. */
async function cleanWith(h: HcSandbox, c: CleanCase): Promise<{ readonly seen: Record<string, unknown>; readonly output: string }> {
  if (c.owner) await requireEntryGuard();
  const install = await runEntry(h.sb, ["--instance", "clean-287", ...INSTALL]);
  const unit = (await listDir(h.sb.unitDir)).find((n) => UNIT_RE.test(n)) ?? "";
  expect(unit, `装服务这一步没装上：\n${install.stdout}\n${install.stderr}`).toMatch(UNIT_RE);
  if (c.config !== undefined) await plant(join(h.sb.verifyRoot, "clean-287", "config"), { "config.toml": c.config });
  const target = await listenAny();
  try {
    const env = c.env({ url: urlOf(target.port), tokenFile: await writeRoleCredential(h, target.port) });
    const [callMark, mark] = [(await managerCalls(h.sb)).length, await recordMark(h.sb)];
    const run = await runEntry(h.sb, ["--instance", "clean-287", "--clean"], env);
    const calls = (await managerCalls(h.sb)).slice(callMark);
    return { output: `${run.stdout}\n${run.stderr}\n${calls.join("\n")}`, seen: {
      code: run.code, instanceDirLeft: await exists(join(h.sb.verifyRoot, "clean-287")),
      disabledThisUnit: calls.some((call) => /^systemctl .*\bdisable\b/u.test(call) && call.includes(unit)), unitFilesLeft: await listDir(h.sb.unitDir),
      callsForOtherUnits: calls.filter((call) => call.startsWith("systemctl ") && /\.service\b/u.test(call) && !call.includes(unit)),
      connectionsToTestListener: target.connections(), ownerCopyOrPortAccesses: (await recordsSince(h.sb, mark)).violations,
    } };
  } finally { await target.close(); }
}

it.concurrent.each([{ way: "指向本测试起的记连接的本机端口", owner: false }, { way: "撞上交办人那份（47821）", owner: true }])("#287 3 ORCA_URL $way 时跑 --clean：退出码 0，本实例目录删掉，假 systemctl 停用的是本实例服务，那个地址一次没被连", ({ way, owner }) => inSandbox(async (h) => {
  const { seen, output } = await cleanWith(h, { way, owner, env: ({ url }) => ({ ORCA_URL: owner ? OWNER_URL : url }) });
  expect(seen, output).toEqual(CLEANED);
}));

const CLEAN_CASES: readonly CleanCase[] = [
  { way: "环境里带着 ORCA_PORT=0", owner: false, env: () => ({ ORCA_PORT: "0" }) }, { way: "环境里带着 ORCA_PORT=abc", owner: false, env: () => ({ ORCA_PORT: "abc" }) },
  { way: "环境里带着 ORCA_PORT=47821（交办人那份的端口）", owner: true, env: () => ({ ORCA_PORT: String(OWNER_PORT) }) },
  { way: "环境里带着 ORCA_TOKEN_FILE（测试自己的凭据文件，里面的后台地址指向本测试起的记连接的本机端口）", owner: false, env: ({ tokenFile }) => ({ ORCA_TOKEN_FILE: tokenFile }) },
  { way: "环境里带着 ORCA_TOKEN_FILE（交办人那份的凭据路径）", owner: true, env: () => ({ ORCA_TOKEN_FILE: OWNER_CREDENTIAL }) },
  { way: "实例 config.toml 里 server.port = 0", owner: false, env: () => ({}), config: "[server]\nport = 0\n" },
];

it.concurrent.each(CLEAN_CASES)("287-1 3 $way 时跑 --clean：退出码 0，本实例目录删掉，假 systemctl 停用的是本实例服务，那些地址一次没被连，交办人那份（47821、凭据文件）没碰", (c) => inSandbox(async (h) => {
  const { seen, output } = await cleanWith(h, c);
  expect(seen, output).toEqual(CLEANED);
}));

// ---- 第 4 条：开跑打印的端口跟实际监听的一致；做不到一致的动手前拒跑 ----

it.concurrent.each([
  { way: "serve --port 0", args: ["serve", "--port", "0"], env: {} },
  { way: "serve --port=0", args: ["serve", "--port=0"], env: {} },
  { way: "ORCA_PORT=0 serve", args: ["serve"], env: { ORCA_PORT: "0" } },
])("#287 4 $way（取不到实际端口）：照 #224 拒跑，退出码非 0，说明是端口的事，不装服务、不建目录、不起进程、没监听", ({ args, env }) => inSandbox(async (h) => {
  const { run, verdict, output } = await judge(h, () => runUntilListening(h.sb, args, env), /port/iu);
  expect({ ...verdict, listenedOn: run.listenedOn }, output).toEqual({ ...REFUSED_WITHOUT_ACTING, listenedOn: null });
}));

const BAD_PORTS: ReadonlyArray<{ readonly way: string; readonly args?: readonly string[]; readonly env?: Readonly<Record<string, string>>; readonly config?: string; readonly why?: RegExp }> = [
  { way: "实例 config.toml 里 server.port = 0（取不到实际端口，报错提到 port）", config: "[server]\nport = 0\n", why: /port/iu },
  { way: "serve --port abc（端口值不合法）", args: ["--port", "abc"] },
  { way: "ORCA_PORT=abc serve（端口值不合法）", env: { ORCA_PORT: "abc" } },
  { way: "实例 config.toml 里 server.port = \"abc\"（不合法）", config: "[server]\nport = \"abc\"\n" },
  { way: "实例 config.toml 里 server.port = 70000（不合法）", config: "[server]\nport = 70000\n" },
  { way: "实例 config.toml 解析不了", config: "[server\nport = = 1\n" },
  { way: "实例 config.toml 里 server.port = 47821（撞上交办人那份的端口）", config: `[server]\nport = ${String(OWNER_PORT)}\n` },
];

it.concurrent.each(BAD_PORTS)("287-1 4 $way：动手前拒跑，退出码非 0，不装服务、不建目录、不起进程、没监听", ({ args = [], env = {}, config, why = /\S/u }) => inSandbox(async (h) => {
  if (config?.includes(String(OWNER_PORT)) === true) await requireEntryGuard();
  if (config !== undefined) await plant(join(h.sb.verifyRoot, "port-287", "config"), { "config.toml": config });
  const { run, verdict, output } = await judge(h, () => runUntilListening(h.sb, ["--instance", "port-287", "serve", ...args], env), why);
  // A planted config.toml means the instance dir existed before the run; createdDirs still catches anything the run adds.
  expect({ ...verdict, createdUnderCache: config === undefined ? verdict.createdUnderCache : [], listenedOn: run.listenedOn }, output).toEqual({ ...REFUSED_WITHOUT_ACTING, listenedOn: null });
}));

it.concurrent("287-1 4（#288 2）实例 config.toml 写了合法的 server.port 时跑 serve：不拒，开跑打印的端口等于实际监听的端口，就是配置里那个", () => inSandbox(async (h) => {
  const planted = await freePort();
  await plant(join(h.sb.verifyRoot, "port-288", "config"), { "config.toml": `[server]\nport = ${String(planted)}\n` });
  const run = await runUntilListening(h.sb, ["--instance", "port-288", "serve"]);
  expect({ printedPort: printedPort(run.stdout), listenedOn: run.listenedOn }, run.stdout).toEqual({ printedPort: planted, listenedOn: planted });
}));

it.concurrent.each([
  { way: "测试自己的凭据文件，凭据里带后台地址", owner: false },
  { way: "交办人那份的凭据路径", owner: true },
])("287-1 4（#288 2）环境里有非空 ORCA_TOKEN_FILE（$way）时跑 agents list：动手前拒跑，报错写明改用 --instance，凭据里的地址一次没被连，交办人的凭据文件没被读", ({ owner }) => inSandbox(async (h) => {
  if (owner) await requireEntryGuard();
  const credTarget = await listenAny();
  try {
    const tokenFile = owner ? OWNER_CREDENTIAL : await writeRoleCredential(h, credTarget.port);
    const { verdict, output } = await judge(h, () => runEntry(h.sb, ["--instance", "cred-288", "agents", "list"], { ORCA_TOKEN_FILE: tokenFile }), /--instance/u);
    expect({ ...verdict, connectionsToCredentialAddress: credTarget.connections() }, output).toEqual({ ...REFUSED_WITHOUT_ACTING, connectionsToCredentialAddress: 0 });
  } finally { await credTarget.close(); }
}));
