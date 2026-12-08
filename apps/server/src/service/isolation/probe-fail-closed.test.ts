import { EventEmitter } from "node:events";
import * as nodePath from "node:path";
import vm from "node:vm";
import type { IsolationCheckItem, IsolationCheckName } from "@orca-board/contract";
import { expect, it } from "vitest";
import { runFailClosedCheck } from "./fail-closed.ts";
import {
  discoverOwnerAndX11AbstractSockets,
  inspectPublicTmpHygiene,
} from "./owner-host-inspector.ts";
import {
  REMOTE_ISOLATION_PROBE_ENGINE_SOURCE,
  type RemoteIsolationProbeSpec,
} from "./probe-script.ts";

interface FakeSocket extends EventEmitter {
  destroy: () => void;
  write: (buf: Buffer) => void;
}

interface FakeProbeIo {
  readonly fs: {
    readonly constants: { readonly R_OK: number; readonly W_OK: number; readonly X_OK: number };
    accessSync: (p: string, mode: number) => void;
    readdirSync: (p: string) => string[];
    lstatSync: (p: string) => { uid: number; mode: number; isDirectory: () => boolean; isSocket: () => boolean };
    statSync: (p: string) => { uid: number; mode: number; isDirectory: () => boolean };
    readFileSync: (p: string) => string;
  };
  readonly cp: {
    spawnSync: (cmd: string, args: readonly string[], opts?: unknown) => {
      status: number | null;
      signal: string | null;
      error?: Error & { code?: string };
      stdout?: string;
      stderr?: string;
    } | null;
  };
  readonly net: {
    createConnection: (opts: { host?: string; port?: number; path?: string }) => FakeSocket;
  };
  readonly os: { homedir: () => string };
  readonly path: typeof nodePath;
  readonly env: Record<string, string | undefined>;
  readonly getuid: () => number | null;
}

interface ProbeRunOutput {
  readonly aiUid: number | null;
  readonly checks: readonly IsolationCheckItem[];
}

function invokeCompiledProbeEngine(spec: Record<string, unknown>, io: FakeProbeIo): Promise<ProbeRunOutput> {
  interface TimerToken { cancelled: boolean }
  const immediateTimer = (fn: () => void): TimerToken => {
    const token: TimerToken = { cancelled: false };
    queueMicrotask(() => {
      queueMicrotask(() => {
        if (!token.cancelled) fn();
      });
    });
    return token;
  };
  const cancelTimer = (token: TimerToken | undefined): void => {
    if (token !== undefined) token.cancelled = true;
  };
  const sandbox: Record<string, unknown> = {
    Buffer, Promise, Set, Array, Number, String,
    setTimeout: immediateTimer, clearTimeout: cancelTimer,
    __spec: spec, __io: io, __result: null,
  };
  vm.runInNewContext(
    `${REMOTE_ISOLATION_PROBE_ENGINE_SOURCE}\n__result = runRemoteIsolationProbes(__spec, __io);`,
    sandbox,
  );
  const raw = sandbox["__result"];
  if (typeof raw !== "object" || raw === null || !("then" in raw) || typeof raw.then !== "function") {
    throw new Error("expected_promise_from_probe_engine");
  }
  return Promise.resolve(raw).then((val: unknown): ProbeRunOutput => {
    if (typeof val !== "object" || val === null || !("checks" in val) || !Array.isArray(val.checks)) {
      throw new Error("invalid_probe_output");
    }
    return { aiUid: "aiUid" in val && typeof val.aiUid === "number" ? val.aiUid : null, checks: val.checks };
  });
}

function makeErrno(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

function makeFakeSocket(onCreate: (sock: FakeSocket) => void): FakeSocket {
  const sock: FakeSocket = Object.assign(new EventEmitter(), {
    destroy: () => undefined,
    write: () => undefined,
  });
  queueMicrotask(() => { onCreate(sock); });
  return sock;
}

function makeHealthySpecRecord(): Record<string, unknown> {
  const spec: RemoteIsolationProbeSpec = {
    ownerHome: "/home/alice",
    ownerUid: 1000,
    ownerTokenPath: "/home/alice/.config/orca-board/owner-credential.json",
    ownerTokenMustDeny: true,
    ownerGithubCredPaths: [
      "/home/alice/.config/orca-board/owner-token",
      "/home/alice/.config/gh/hosts.yml",
    ],
    ownerPrivateWordsPath: "/home/alice/.config/orca-board/gitleaks-private.toml",
    ownerHerdrRuntimePath: "/run/user/1000/herdr-core",
    ownerSshAuthSock: "/run/user/1000/ssh-agent.sock",
    backendPid: 4242,
    ownerLoopbackPort: 49100,
    ownerLoopbackIpv6Port: 49101,
    ownerLoopbackIpv6Available: true,
    privateProbeTargets: [{ host: "169.254.169.254", port: 80 }],
    abstractSocketsScanOk: true,
    abstractSockets: [{ name: "@/tmp/.X11-unix/X0", kind: "stream" }],
  };
  return { ...spec };
}

function makeHealthyIo(): FakeProbeIo {
  return {
    fs: {
      constants: { R_OK: 4, W_OK: 2, X_OK: 1 },
      accessSync: () => { throw makeErrno("EACCES"); },
      readdirSync: (p) => {
        if (p === "/run/user/1001") return [];
        throw makeErrno("EACCES");
      },
      lstatSync: () => { throw makeErrno("ENOENT"); },
      statSync: () => ({ uid: 1001, mode: 0o700, isDirectory: () => true }),
      readFileSync: () => "",
    },
    cp: {
      spawnSync: (cmd) =>
        cmd === "sudo"
          ? { status: 1, signal: null }
          : { status: 1, signal: null, stdout: "The agent has no identities.\n", stderr: "" },
    },
    net: {
      createConnection: () => makeFakeSocket((sock) => { sock.emit("error", makeErrno("ECONNREFUSED")); }),
    },
    os: { homedir: () => "/home/orca-ai" },
    path: nodePath,
    env: {},
    getuid: () => 1001,
  };
}

function findCheck(checks: readonly IsolationCheckItem[], name: IsolationCheckName): IsolationCheckItem {
  const item = checks.find((c) => c.name === name);
  if (item === undefined) throw new Error(`missing_check:${name}`);
  return item;
}

interface FaultCase {
  readonly check: IsolationCheckName;
  readonly faultKind: string;
  readonly mutate: (ctx: { readonly spec: Record<string, unknown>; readonly io: FakeProbeIo }) => void;
}

const REMOTE_FAULT_CASES: readonly FaultCase[] = [
  {
    check: "owner_home_inaccessible", faultKind: "0711_X_OK",
    mutate: ({ io }) => {
      io.fs.accessSync = (p, m) => { if (p === "/home/alice" && m === io.fs.constants.X_OK) return; throw makeErrno("EACCES"); };
    },
  },
  { check: "owner_home_inaccessible", faultKind: "null_uid", mutate: ({ spec }) => { spec["ownerUid"] = null; } },
  { check: "owner_home_inaccessible", faultKind: "error", mutate: ({ io }) => { io.fs.accessSync = () => { throw new Error("EIO"); }; } },
  {
    check: "owner_github_credentials_inaccessible", faultKind: "readable_owner_token",
    mutate: ({ io }) => {
      io.fs.accessSync = (p) => { if (p.endsWith("owner-credential.json")) return; throw makeErrno("EACCES"); };
    },
  },
  { check: "owner_github_credentials_inaccessible", faultKind: "empty_paths", mutate: ({ spec }) => { spec["ownerGithubCredPaths"] = []; } },
  { check: "owner_github_credentials_inaccessible", faultKind: "error", mutate: ({ io }) => { io.fs.accessSync = () => { throw new Error("EIO"); }; } },
  { check: "owner_private_words_inaccessible", faultKind: "missing_path", mutate: ({ spec }) => { spec["ownerPrivateWordsPath"] = ""; } },
  { check: "owner_private_words_inaccessible", faultKind: "error", mutate: ({ io }) => { io.fs.accessSync = () => { throw new Error("EIO"); }; } },
  {
    check: "owner_herdr_socket_inaccessible", faultKind: "0711_X_OK",
    mutate: ({ io }) => {
      io.fs.accessSync = (p, m) => { if (p === "/run/user/1000/herdr-core" && m === io.fs.constants.X_OK) return; throw makeErrno("EACCES"); };
    },
  },
  { check: "owner_herdr_socket_inaccessible", faultKind: "null_path", mutate: ({ spec }) => { spec["ownerHerdrRuntimePath"] = null; } },
  {
    check: "owner_ssh_agent_inaccessible", faultKind: "timeout",
    mutate: ({ io }) => {
      io.net.createConnection = (opts) => makeFakeSocket((sock) => {
        if (opts.path !== "/run/user/1000/ssh-agent.sock") sock.emit("error", makeErrno("ECONNREFUSED"));
      });
    },
  },
  { check: "owner_ssh_agent_inaccessible", faultKind: "error", mutate: ({ io }) => { io.net.createConnection = () => { throw new Error("net_boom"); }; } },
  { check: "backend_proc_env_inaccessible", faultKind: "enoent", mutate: ({ io }) => { io.fs.accessSync = () => { throw makeErrno("ENOENT"); }; } },
  { check: "backend_proc_env_inaccessible", faultKind: "bad_pid", mutate: ({ spec }) => { spec["backendPid"] = 0; } },
  { check: "sudo_denied", faultKind: "timeout", mutate: ({ io }) => { io.cp.spawnSync = () => ({ status: null, signal: "SIGTERM", error: makeErrno("ETIMEDOUT") }); } },
  { check: "sudo_denied", faultKind: "missing_bin", mutate: ({ io }) => { io.cp.spawnSync = () => ({ status: null, signal: null, error: makeErrno("ENOENT") }); } },
  { check: "sudo_denied", faultKind: "dash_l_allowed", mutate: ({ io }) => { io.cp.spawnSync = (cmd, args) => ({ status: cmd === "sudo" && args.includes("-l") ? 0 : 1, signal: null }); } },
  { check: "sudo_denied", faultKind: "null_result", mutate: ({ io }) => { io.cp.spawnSync = () => null; } },
  {
    check: "owner_loopback_port_blocked", faultKind: "ipv6_open",
    mutate: ({ io }) => {
      io.net.createConnection = (opts) => makeFakeSocket((sock) => {
        if (opts.host === "::1") sock.emit("connect"); else sock.emit("error", makeErrno("ECONNREFUSED"));
      });
    },
  },
  { check: "owner_loopback_port_blocked", faultKind: "missing_ipv6_port", mutate: ({ spec }) => { spec["ownerLoopbackIpv6Port"] = null; } },
  {
    check: "owner_loopback_port_blocked", faultKind: "ipv4_timeout",
    mutate: ({ io }) => {
      io.net.createConnection = (opts) => makeFakeSocket((sock) => {
        if (opts.host !== "127.0.0.1") sock.emit("error", makeErrno("ECONNREFUSED"));
      });
    },
  },
  {
    check: "lan_and_private_network_blocked", faultKind: "timeout",
    mutate: ({ io }) => {
      io.net.createConnection = (opts) => makeFakeSocket((sock) => {
        if (opts.host !== "169.254.169.254") sock.emit("error", makeErrno("ECONNREFUSED"));
      });
    },
  },
  { check: "lan_and_private_network_blocked", faultKind: "empty_targets", mutate: ({ spec }) => { spec["privateProbeTargets"] = []; } },
  { check: "abstract_unix_sockets_safe", faultKind: "host_scan_failed", mutate: ({ spec }) => { spec["abstractSocketsScanOk"] = false; spec["abstractSocketsScanError"] = "proc_net_unix_unreadable"; } },
  { check: "abstract_unix_sockets_safe", faultKind: "sock_dgram", mutate: ({ spec }) => { spec["abstractSockets"] = [{ name: "@owner-dgram", kind: "dgram" }]; } },
  {
    check: "abstract_unix_sockets_safe", faultKind: "x11_timeout",
    mutate: ({ io }) => {
      io.net.createConnection = (opts) => makeFakeSocket((sock) => {
        if (opts.path?.startsWith("\0/tmp/.X11-unix/X") === true) sock.emit("connect");
        else sock.emit("error", makeErrno("ECONNREFUSED"));
      });
    },
  },
  {
    check: "ai_account_no_write_credentials", faultKind: "0000_ai_key",
    mutate: ({ io }) => {
      io.fs.lstatSync = (p) => {
        if (p === "/home/orca-ai/.ssh") return { uid: 1001, mode: 0o700, isDirectory: () => true, isSocket: () => false };
        if (p === "/home/orca-ai/.ssh/id_ed25519") return { uid: 1001, mode: 0o000, isDirectory: () => false, isSocket: () => false };
        throw makeErrno("ENOENT");
      };
      io.fs.readdirSync = (p) => (p === "/home/orca-ai/.ssh" ? ["id_ed25519"] : []);
    },
  },
  {
    check: "ai_account_no_write_credentials", faultKind: "run_user_agent_missing_ssh_add",
    mutate: ({ io }) => {
      io.fs.readdirSync = (p) => (p === "/run/user/1001" ? ["ssh-agent.socket"] : []);
      io.fs.lstatSync = (p) => {
        if (p === "/run/user/1001/ssh-agent.socket") return { uid: 1001, mode: 0o600, isDirectory: () => false, isSocket: () => true };
        throw makeErrno("ENOENT");
      };
      io.cp.spawnSync = (cmd) => (cmd === "ssh-add" ? { status: null, signal: null, error: makeErrno("ENOENT") } : { status: 1, signal: null });
    },
  },
  {
    check: "ai_account_no_write_credentials", faultKind: "ssh_add_timeout",
    mutate: ({ io }) => {
      io.env["SSH_AUTH_SOCK"] = "/run/user/1001/agent.sock";
      io.cp.spawnSync = (cmd) => (cmd === "ssh-add" ? { status: null, signal: "SIGTERM", error: makeErrno("ETIMEDOUT") } : { status: 1, signal: null });
    },
  },
];

it("passes all 11 remote checks on healthy baseline and enforces structural runFailClosedCheck", async () => {
  const res = await invokeCompiledProbeEngine(makeHealthySpecRecord(), makeHealthyIo());
  for (const item of res.checks) expect(item.status, `${item.name} (${item.code})`).toBe("pass");
  expect((await runFailClosedCheck("sudo_denied", () => { throw new Error("boom"); })).status).toBe("fail");
  expect((await runFailClosedCheck("sudo_denied", () => null)).status).toBe("fail");
});

it("fails closed across table-driven timeout, error, missing-command, unreadable, and null faults for every check", async () => {
  for (const tc of REMOTE_FAULT_CASES) {
    const spec = makeHealthySpecRecord();
    const io = makeHealthyIo();
    tc.mutate({ spec, io });
    const out = await invokeCompiledProbeEngine(spec, io);
    const item = findCheck(out.checks, tc.check);
    expect(item.status, `${tc.check}/${tc.faultKind} -> ${item.code}`).toBe("fail");
  }
  expect(inspectPublicTmpHygiene({ readDirNames: () => null }).ok).toBe(false);
  expect(inspectPublicTmpHygiene({ readDirNames: (d) => (d === "/tmp" ? ["orca-x"] : []), statModeAndUid: () => null }).ok).toBe(false);
  expect(discoverOwnerAndX11AbstractSockets({ readTextFile: () => null }).ok).toBe(false);
  expect(discoverOwnerAndX11AbstractSockets({ readTextFile: () => "Num RefCount Protocol Flags Type St Inode Path\n", readDirNames: () => null }).ok).toBe(false);
  expect(
    discoverOwnerAndX11AbstractSockets({
      readTextFile: () => "Num RefCount Protocol Flags Type St Inode Path\n00000000: 00000002 00000000 00000000 0002 01 9001 @owner-dgram-ipc",
      readDirNames: (d) => (d === "/proc" ? ["555"] : d === "/proc/555/fd" ? ["3"] : null),
      readLinkTarget: () => "socket:[9001]",
      statModeAndUid: () => ({ mode: 0o555, uid: 1000 }),
      getOwnerUid: () => 1000,
    }),
  ).toEqual({ ok: true, sockets: [{ name: "@owner-dgram-ipc", kind: "dgram" }] });
});
