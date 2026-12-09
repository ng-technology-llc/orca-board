// #216 验收：打回的测试（第 10 条：现有测试不放宽断言）。
// segment5.e2e.test.ts 原来断言后台拉起的 hc 子进程里没有 DBUS_SESSION_BUS_ADDRESS（`dbus: z.null()`），
// 证明产品代码剥掉了宿主的服务管理器地址。本分支把它改成「等于运行器给的地址」，产品代码不剥也照样过，等于丢了这条断言。
// 这里要求：
// 1. 后台照 segment5 的写法起 hc，宿主环境里带着服务管理器地址：hc 子进程里读到 `dbus: null`（原断言原样），
//    同时 hc 子进程里有补上的标记，`systemctl --user` 连不到服务管理器；
// 2. 测试进程自己起的子进程，环境里没有 DBUS_SESSION_BUS_ADDRESS：子进程里也没有，标记照样补上，`systemctl --user` 照样连不上；
// 3. segment5.e2e.test.ts 那条 hc 环境断言原样（`dbus: z.null()`）。
// 安全：子进程里只跑只读的 `systemctl --user show-environment`，只记退出码和输出字节数；测试进程先要有标记才往下跑；
// 后台用端口 0、临时 ORCA_HOME；临时目录都由 mkdtemp 建，删之前核对前缀。
import { spawn } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { startServer } from "./index.ts";

const MARKER = "ORCA_ISOLATED_RUN";
const PREFIX = "orca-216-hc-dbus-";
const HERE = dirname(fileURLToPath(import.meta.url));
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), PREFIX));
  cleanups.push(async () => {
    if (basename(root).startsWith(PREFIX)) await rm(root, { recursive: true, force: true });
  });
  return root;
}

function requireMarker(): void {
  expect(process.env[MARKER] ?? "", `测试进程自己要先有 ${MARKER}`).toMatch(/\S/u);
}

/** 子进程里跑：记下环境里的标记和服务管理器地址，再用自己的环境跑一次只读的 systemctl --user show-environment。 */
const REPORT_LINES = [
  'import { spawnSync } from "node:child_process";',
  'import { writeFileSync } from "node:fs";',
  "const report = (file) => {",
  '  const r = spawnSync("systemctl", ["--user", "show-environment"], { encoding: "utf8", timeout: 5000 });',
  "  writeFileSync(file, JSON.stringify({",
  "    session: process.env.HC_SESSION ?? \"\", ssh: process.env.SSH_AUTH_SOCK ?? null,",
  "    dbus: process.env.DBUS_SESSION_BUS_ADDRESS ?? null, gh: process.env.GITHUB_TOKEN ?? null,",
  `    marker: process.env[${JSON.stringify(MARKER)}] ?? null,`,
  '    systemctlConnected: r.status === 0 || (r.stdout ?? "").length > 0,',
  "  }), \"utf8\");",
  "};",
];

const ReportSchema = z.object({
  session: z.string(),
  ssh: z.null(),
  dbus: z.null(),
  gh: z.null(),
  marker: z.string().nullable(),
  systemctlConnected: z.boolean(),
});

async function writeFakeHc(root: string, dumpFile: string): Promise<string> {
  const bin = join(root, "fake-hc");
  const script = [
    "#!/usr/bin/env node",
    ...REPORT_LINES,
    'import { createInterface } from "node:readline";',
    `report(${JSON.stringify(dumpFile)});`,
    "const writeMsg = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const { id, method } = JSON.parse(line);",
    "  if (method === 'events.subscribe') { writeMsg({ jsonrpc: '2.0', id, result: { seq: 1, terminals: [] } }); return; }",
    "  if (method === 'terminal.list') { writeMsg({ jsonrpc: '2.0', id, result: { terminals: [], hidden_finished: 0, machines: [] } }); return; }",
    "  if (method === 'machine.list') { writeMsg({ jsonrpc: '2.0', id, result: { machines: [] } }); return; }",
    "  writeMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: 'not in this fake' } });",
    "});",
  ].join("\n");
  await writeFile(bin, `${script}\n`, "utf8");
  await chmod(bin, 0o755);
  return bin;
}

function waitForFile(file: string): Promise<string> {
  return vi.waitFor(async () => {
    const text = await readFile(file, "utf8");
    if (text.trim().length === 0) throw new Error("empty");
    return text;
  }, { timeout: 8_000, interval: 50 });
}

it("#216 10 后台照 segment5 的写法起 hc：hc 子进程里没有服务管理器地址（dbus: null 原样），有标记，systemctl --user 连不上", async () => {
  requireMarker();
  const root = await tempRoot();
  const dumpFile = join(root, "hc-env.json");
  const fakeHc = await writeFakeHc(root, dumpFile);
  const sessionName = `orca-216-hc-dbus-${String(process.pid)}`;
  const hostEnv: Record<string, string | undefined> = {
    PATH: process.env["PATH"], HOME: root, ORCA_HOME: join(root, "orca-home"),
    ORCA_PORT: "0", ORCA_HC_BIN: fakeHc, HC_SESSION: sessionName,
    SSH_AUTH_SOCK: "/tmp/owner-ssh.sock", DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/owner-dbus",
    GITHUB_TOKEN: "ghp_owner_secret",
  };
  const server = await startServer({ configOptions: { env: hostEnv, homeDir: root }, boardDistDir: "" });
  cleanups.push(() => server.stop());
  const seen = parseJson(await waitForFile(dumpFile), ReportSchema);
  expect(seen.session).toBe(sessionName);
  expect({ marker: seen.marker, systemctlConnected: seen.systemctlConnected }).toEqual({ marker: process.env[MARKER], systemctlConnected: false });
});

it("#216 10 测试进程起的子进程，环境里没有 DBUS_SESSION_BUS_ADDRESS：子进程里也没有，有标记，systemctl --user 连不上", async () => {
  requireMarker();
  const root = await tempRoot();
  const dumpFile = join(root, "child-env.json");
  const script = join(root, "report.mjs");
  await writeFile(script, [...REPORT_LINES, `report(${JSON.stringify(dumpFile)});`, ""].join("\n"), "utf8");
  await new Promise<void>((done, fail) => {
    const child = spawn(process.execPath, [script], { env: { PATH: process.env["PATH"] }, stdio: "ignore" });
    child.once("error", fail);
    child.once("close", () => { done(); });
  });
  const seen = parseJson(await readFile(dumpFile, "utf8"), ReportSchema);
  expect({ dbus: seen.dbus, marker: seen.marker, systemctlConnected: seen.systemctlConnected }).toEqual({ dbus: null, marker: process.env[MARKER], systemctlConnected: false });
});

it("#216 10 segment5.e2e.test.ts 里 hc 环境那条断言原样（dbus: z.null()），没改成「等于运行器的地址」", async () => {
  const source = await readFile(resolve(HERE, "segment5.e2e.test.ts"), "utf8");
  expect(source).toContain("z.object({ session: z.string(), ssh: z.null(), dbus: z.null(), gh: z.null() })");
  expect(source).not.toContain('expect(hcDump.dbus).toBe(process.env["DBUS_SESSION_BUS_ADDRESS"]');
});
