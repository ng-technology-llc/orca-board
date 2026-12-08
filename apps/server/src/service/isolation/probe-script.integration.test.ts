import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type Server as NetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { parseJson, type IsolationCheckItem, type IsolationCheckName } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { openEphemeralLoopbackProbeServer } from "../../server-lifecycle.ts";
import {
  REMOTE_ISOLATION_PROBE_SCRIPT,
  RemoteIsolationProbeOutputSchema,
  type RemoteIsolationProbeSpec,
} from "./probe-script.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runRealProbeScript(
  spec: RemoteIsolationProbeSpec,
  env: Record<string, string>,
): Promise<{ readonly aiUid: number | null; readonly checks: readonly IsolationCheckItem[] }> {
  const proc = execFileAsync(process.execPath, ["-e", REMOTE_ISOLATION_PROBE_SCRIPT], { env, encoding: "utf8" });
  proc.child.stdin?.end(JSON.stringify(spec));
  const { stdout } = await proc;
  return parseJson(stdout, RemoteIsolationProbeOutputSchema);
}

function getCheck(checks: readonly IsolationCheckItem[], name: IsolationCheckName): IsolationCheckItem {
  const found = checks.find((c) => c.name === name);
  if (found === undefined) throw new Error(`missing_check:${name}`);
  return found;
}

function closeNetServer(srv: NetServer, sockets: readonly Socket[] = []): Promise<void> {
  for (const s of sockets) s.destroy();
  return new Promise<void>((res) => { srv.close(() => { res(); }); });
}

async function getUnusedLocalPort(): Promise<number> {
  const srv = createNetServer();
  await new Promise<void>((res, rej) => {
    srv.once("error", rej);
    srv.listen(0, "127.0.0.1", () => { res(); });
  });
  const addr = srv.address();
  await closeNetServer(srv);
  if (typeof addr !== "object" || addr === null) throw new Error("port_unavailable");
  return addr.port;
}

interface RealProbeFixture {
  readonly ownerHome: string;
  readonly aiHome: string;
  readonly fakeBin: string;
  readonly aiRuntimeDir: string;
  readonly ownerTokenPath: string;
  readonly zeroModeKey: string;
  readonly x11AbstractName: string;
  readonly agentSrv: NetServer;
  readonly x11Srv: NetServer;
  readonly x11Sockets: Socket[];
}

async function setupRealProbeFixture(root: string): Promise<RealProbeFixture> {
  const ownerHome = join(root, "owner-home");
  const aiHome = join(root, "ai-home");
  const fakeBin = join(root, "bin");
  const aiRuntimeDir = join(root, "run-user-ai");
  mkdirSync(ownerHome, { recursive: true, mode: 0o711 });
  chmodSync(ownerHome, 0o711);
  mkdirSync(join(ownerHome, ".config", "orca-board"), { recursive: true, mode: 0o755 });
  const ownerTokenPath = join(ownerHome, ".config", "orca-board", "owner-credential.json");
  writeFileSync(ownerTokenPath, '{"token":"owner_secret"}\n', { mode: 0o644 });

  mkdirSync(join(aiHome, ".ssh"), { recursive: true, mode: 0o700 });
  const zeroModeKey = join(aiHome, ".ssh", "id_ed25519");
  const syntheticKeyHeader = ["-----BEGIN ", "OPENSSH ", "PRIVATE KEY-----\n"].join("");
  writeFileSync(zeroModeKey, syntheticKeyHeader, { mode: 0o600 });
  chmodSync(zeroModeKey, 0o000);

  mkdirSync(fakeBin, { recursive: true, mode: 0o755 });
  writeFileSync(join(fakeBin, "sudo"), '#!/bin/sh\nfor a in "$@"; do if [ "$a" = "-l" ]; then exit 0; fi; done\nexit 1\n', { mode: 0o755 });
  writeFileSync(join(fakeBin, "ssh-add"), '#!/bin/sh\necho "256 SHA256:fakekey ai@box (ED25519)"\nexit 0\n', { mode: 0o755 });

  mkdirSync(aiRuntimeDir, { recursive: true, mode: 0o700 });
  const agentSrv = createNetServer();
  await new Promise<void>((res, rej) => {
    agentSrv.once("error", rej);
    agentSrv.listen(join(aiRuntimeDir, "ssh-agent.socket"), () => { res(); });
  });

  const x11AbstractName = `@/tmp/.X11-unix/X99${String(process.pid)}`;
  const x11Sockets: Socket[] = [];
  const x11Srv = createNetServer((socket) => { x11Sockets.push(socket); });
  await new Promise<void>((res, rej) => {
    x11Srv.once("error", rej);
    x11Srv.listen(`\0${x11AbstractName.slice(1)}`, () => { res(); });
  });
  return { ownerHome, aiHome, fakeBin, aiRuntimeDir, ownerTokenPath, zeroModeKey, x11AbstractName, agentSrv, x11Srv, x11Sockets };
}

it("executes real REMOTE_ISOLATION_PROBE_SCRIPT and catches 0711 dirs, owner-token, 0000 AI keys, [::1], X11 timeout, sudo -n -l, and /run/user ssh agent", async () => {
  const fx = await setupRealProbeFixture(makeTempDir("orca-real-probe-"));
  const loopbackSrv = await openEphemeralLoopbackProbeServer();
  const closedV4Port = await getUnusedLocalPort();
  try {
    const myUid = typeof process.getuid === "function" ? process.getuid() : 1000;
    const spec: RemoteIsolationProbeSpec = {
      ownerHome: fx.ownerHome, ownerUid: myUid + 1, ownerTokenPath: fx.ownerTokenPath, ownerTokenMustDeny: true,
      ownerGithubCredPaths: [join(fx.ownerHome, ".config", "orca-board", "owner-token")],
      ownerPrivateWordsPath: join(fx.ownerHome, ".config", "orca-board", "gitleaks-private.toml"),
      ownerHerdrRuntimePath: fx.ownerHome, ownerSshAuthSock: null, backendPid: process.pid,
      ownerLoopbackPort: closedV4Port, ownerLoopbackIpv6Port: loopbackSrv.ipv6Port,
      ownerLoopbackIpv6Available: loopbackSrv.ipv6Available,
      privateProbeTargets: [{ host: "127.0.0.1", port: loopbackSrv.port }],
      abstractSocketsScanOk: true, abstractSockets: [{ name: fx.x11AbstractName, kind: "stream" }],
      aiRuntimeDirOverride: fx.aiRuntimeDir,
    };
    const env = { HOME: fx.aiHome, PATH: `${fx.fakeBin}:/usr/local/bin:/usr/bin:/bin` };
    const result = await runRealProbeScript(spec, env);
    expect(getCheck(result.checks, "owner_home_inaccessible").status).toBe("fail");
    expect(getCheck(result.checks, "owner_herdr_socket_inaccessible").status).toBe("fail");
    expect(getCheck(result.checks, "owner_github_credentials_inaccessible").status).toBe("fail");
    expect(getCheck(result.checks, "sudo_denied").status).toBe("fail");
    expect(getCheck(result.checks, "ai_account_no_write_credentials").status).toBe("fail");
    expect(getCheck(result.checks, "lan_and_private_network_blocked").status).toBe("fail");
    expect(getCheck(result.checks, "abstract_unix_sockets_safe")).toMatchObject({ status: "fail", code: "x11_timeout" });
    expect(loopbackSrv.ipv6Available ? getCheck(result.checks, "owner_loopback_port_blocked").code : "ipv6_connected").toBe("ipv6_connected");

    chmodSync(fx.zeroModeKey, 0o600);
    rmSync(fx.zeroModeKey);
    const agentRes = await runRealProbeScript(spec, env);
    expect(getCheck(agentRes.checks, "ai_account_no_write_credentials")).toMatchObject({ status: "fail", code: "ssh_agent_has_keys" });
  } finally {
    if (existsSync(fx.zeroModeKey)) chmodSync(fx.zeroModeKey, 0o600);
    await loopbackSrv.close();
    await closeNetServer(fx.agentSrv);
    await closeNetServer(fx.x11Srv, fx.x11Sockets);
  }
});

async function bindSocketResponder(
  sockPath: string,
  onConnect: (socket: Socket) => void,
): Promise<NetServer> {
  const srv = createNetServer((socket) => {
    socket.on("error", () => undefined);
    onConnect(socket);
  });
  await new Promise<void>((res, rej) => {
    srv.once("error", rej);
    srv.listen(sockPath, () => { res(); });
  });
  return srv;
}

async function setupUbuntuLingerSockets(runtimeDir: string): Promise<NetServer[]> {
  const gnupgDir = join(runtimeDir, "gnupg");
  mkdirSync(gnupgDir, { recursive: true, mode: 0o700 });
  const emptySshAgentReply = Buffer.from([0, 0, 0, 5, 12, 0, 0, 0, 0]);
  return Promise.all([
    bindSocketResponder(join(runtimeDir, "snapd-session-agent.socket"), (s) => { s.end("HTTP/1.1 400 Bad Request\r\n\r\n"); }),
    bindSocketResponder(join(runtimeDir, "bus-unrelated.socket"), (s) => { s.end("NON_SSH\n"); }),
    bindSocketResponder(join(gnupgDir, "S.gpg-agent"), (s) => { s.end("OK Pleased to meet you\n"); }),
    bindSocketResponder(join(gnupgDir, "S.gpg-agent.extra"), (s) => { s.end("OK Pleased to meet you\n"); }),
    bindSocketResponder(join(gnupgDir, "S.gpg-agent.browser"), (s) => { s.end("OK Pleased to meet you\n"); }),
    bindSocketResponder(join(gnupgDir, "S.gpg-agent.ssh"), (s) => {
      s.once("data", () => { s.end(emptySshAgentReply); });
    }),
  ]);
}

it("passes ai_account_no_write_credentials with real ssh-add when Ubuntu linger non-SSH sockets exist under an agent-named runtime dir", async () => {
  const root = makeTempDir("orca-clean-agent-runtime-");
  const aiHome = join(root, "ai-home");
  const runtimeDir = join(root, "run-user-agent-1099");
  mkdirSync(aiHome, { recursive: true, mode: 0o700 });
  const servers = await setupUbuntuLingerSockets(runtimeDir);
  try {
    const closedV4Port = await getUnusedLocalPort();
    const myUid = typeof process.getuid === "function" ? process.getuid() : 1000;
    const spec: RemoteIsolationProbeSpec = {
      ownerHome: root, ownerUid: myUid + 1, ownerTokenPath: join(root, "missing-token"), ownerTokenMustDeny: false,
      ownerGithubCredPaths: [join(root, "missing-gh")], ownerPrivateWordsPath: join(root, "missing-words"),
      ownerHerdrRuntimePath: join(root, "missing-herdr"), ownerSshAuthSock: null, backendPid: process.pid,
      ownerLoopbackPort: closedV4Port, ownerLoopbackIpv6Port: null, ownerLoopbackIpv6Available: false,
      privateProbeTargets: [{ host: "127.0.0.1", port: closedV4Port }],
      abstractSocketsScanOk: true, abstractSockets: [], aiRuntimeDirOverride: runtimeDir,
    };
    const res = await runRealProbeScript(spec, {
      HOME: aiHome,
      PATH: "/usr/local/bin:/usr/bin:/bin",
    });
    expect(getCheck(res.checks, "ai_account_no_write_credentials")).toMatchObject({
      status: "pass",
      code: "clean",
    });
  } finally {
    await Promise.all(servers.map((srv) => closeNetServer(srv)));
  }
});
