import { expect, it } from "vitest";
import {
  findRunningProcessesByCmdline,
  isProcessAlive,
  measureLoopbackTcpQueuedBytes,
  readLinuxProcessStartTicks,
  type CommandRunResult,
} from "./host-process-inspection-test-fixture.ts";

function makeErrorWithCode(message: string, code: string): Error {
  const err = new Error(message);
  Object.assign(err, { code });
  return err;
}

const SAMPLE_MACOS_LSOF_IPV4 = [
  "p29779",
  "f12",
  "n127.0.0.1:61853",
  "TST=LISTEN",
  "TQR=0",
  "TQS=0",
  "f13",
  "n127.0.0.1:61854->127.0.0.1:61853",
  "TST=ESTABLISHED",
  "TQR=392540",
  "TQS=12",
  "f14",
  "n127.0.0.1:61853->127.0.0.1:61854",
  "TST=ESTABLISHED",
  "TQR=34",
  "TQS=351788",
].join("\n");

const SAMPLE_MACOS_LSOF_IPV6 = [
  "p30345",
  "f12",
  "n[::1]:61905",
  "TST=LISTEN",
  "TQR=0",
  "TQS=0",
  "f13",
  "n[::1]:61906->[::1]:61905",
  "TST=ESTABLISHED",
  "TQR=131072",
  "TQS=0",
  "f14",
  "n[::1]:61905->[::1]:61906",
  "TST=ESTABLISHED",
  "TQR=0",
  "TQS=65536",
].join("\n");

const SAMPLE_MACOS_LSOF_ONE_END_ONLY = [
  "p29779",
  "f13",
  "n127.0.0.1:61854->127.0.0.1:61853",
  "TST=ESTABLISHED",
  "TQR=392540",
  "TQS=0",
].join("\n");

const SAMPLE_MACOS_LSOF_MISSING_TQS = [
  "p29779",
  "f13",
  "n127.0.0.1:61854->127.0.0.1:61853",
  "TST=ESTABLISHED",
  "TQR=392540",
  "TQS=0",
  "f14",
  "n127.0.0.1:61853->127.0.0.1:61854",
  "TST=ESTABLISHED",
  "TQR=0",
].join("\n");

const SAMPLE_MACOS_LSOF_MISSING_TQR = [
  "p29779",
  "f13",
  "n127.0.0.1:61854->127.0.0.1:61853",
  "TST=ESTABLISHED",
  "TQS=0",
  "f14",
  "n127.0.0.1:61853->127.0.0.1:61854",
  "TST=ESTABLISHED",
  "TQR=0",
  "TQS=351788",
].join("\n");

it("isProcessAlive: parses Linux /proc/<pid>/stat, handles vanished files, and throws on malformed stat", () => {
  const statLine = (state: string): string =>
    `4242 (my (weird) proc) ${state} 1 4242 4242 0 -1 4194304 1 0 0 0 0 0 0 0 20 0 1 0 123456 0 0`;
  expect(isProcessAlive(4242, { platform: "linux", existsSync: () => true, readFileSync: () => statLine("S") })).toBe(true);
  expect(isProcessAlive(4242, { platform: "linux", existsSync: () => true, readFileSync: () => statLine("Z") })).toBe(false);
  expect(isProcessAlive(4242, { platform: "linux", existsSync: () => true, readFileSync: () => statLine("X") })).toBe(false);
  expect(isProcessAlive(4242, { platform: "linux", existsSync: () => false })).toBe(false);
  expect(isProcessAlive(4242, {
    platform: "linux",
    existsSync: () => true,
    readFileSync: () => { throw makeErrorWithCode("gone", "ENOENT"); },
  })).toBe(false);
  expect(() =>
    isProcessAlive(4242, { platform: "linux", existsSync: () => true, readFileSync: () => "broken stat" }),
  ).toThrow(/Unable to parse process state/u);
});

it("isProcessAlive: checks process state via ps on macOS and excludes zombies and exited processes", () => {
  const seenCalls: { command: string; args: readonly string[] }[] = [];
  const runWith = (result: CommandRunResult) => (command: string, args: readonly string[]): CommandRunResult => {
    seenCalls.push({ command, args });
    return result;
  };
  expect(isProcessAlive(9001, {
    platform: "darwin",
    runCommand: runWith({ status: 0, stdout: "Ss  \n", stderr: "" }),
  })).toBe(true);
  expect(seenCalls).toEqual([{ command: "ps", args: ["-o", "stat=", "-p", "9001"] }]);
  expect(isProcessAlive(9001, {
    platform: "darwin",
    runCommand: runWith({ status: 0, stdout: "Z+  \n", stderr: "" }),
  })).toBe(false);
  expect(isProcessAlive(9001, {
    platform: "darwin",
    runCommand: runWith({ status: 1, stdout: "", stderr: "" }),
  })).toBe(false);
  expect(isProcessAlive(0, { platform: "darwin" })).toBe(false);
});

it("isProcessAlive: throws when ps fails unexpectedly or writes stderr on macOS", () => {
  expect(() =>
    isProcessAlive(9001, {
      platform: "darwin",
      runCommand: () => ({ status: 2, stdout: "", stderr: "invalid option" }),
    }),
  ).toThrow(/ps failed for pid 9001/u);
  expect(() =>
    isProcessAlive(9001, {
      platform: "darwin",
      runCommand: () => ({ status: 1, stdout: "", stderr: "ps: operation not permitted" }),
    }),
  ).toThrow(/ps failed for pid 9001/u);
  expect(() =>
    isProcessAlive(9001, {
      platform: "darwin",
      runCommand: () => ({ status: 0, stdout: "   \n", stderr: "" }),
    }),
  ).toThrow(/Unable to parse process state/u);
});

it("findRunningProcessesByCmdline: matches Linux /proc/<pid>/cmdline, skips vanished PIDs, and rethrows EACCES", () => {
  const files = new Map<string, string>([
    ["/proc/101/cmdline", ["/usr/bin/node", "/tmp/fake-hc-480", "connect", ""].join("\0")],
    ["/proc/102/cmdline", ["/usr/bin/sleep", "60", ""].join("\0")],
  ]);
  const matched = findRunningProcessesByCmdline("/tmp/fake-hc-480", {
    platform: "linux",
    readdirSync: () => ["101", "102", "103", "self", "net"],
    readFileSync: (path) => {
      const value = files.get(path);
      if (value === undefined) throw makeErrorWithCode("vanished", "ENOENT");
      return value;
    },
  });
  expect(matched).toEqual(["101 /usr/bin/node /tmp/fake-hc-480 connect"]);
  expect(() =>
    findRunningProcessesByCmdline("/tmp/fake-hc-480", {
      platform: "linux",
      readdirSync: () => ["201"],
      readFileSync: () => { throw makeErrorWithCode("denied", "EACCES"); },
    }),
  ).toThrow(/denied/u);
});

it("findRunningProcessesByCmdline: matches macOS ps -ww -axo output with long paths and excludes zombies", () => {
  const needle = "/var/folders/aa/bb+cc(1)/T/orca-stop-inflight-480/fake-hc-stop-inflight-480";
  const psOutput = [
    "    1 Ss   /sbin/launchd",
    `32584 S    /opt/homebrew/bin/node ${needle} connect`,
    `32585 Z+   /opt/homebrew/bin/node ${needle} connect`,
    "32586 S    /usr/bin/sleep 60",
  ].join("\n");
  const calls: { command: string; args: readonly string[] }[] = [];
  const matched = findRunningProcessesByCmdline(needle, {
    platform: "darwin",
    runCommand: (command, args) => {
      calls.push({ command, args });
      return { status: 0, stdout: psOutput, stderr: "" };
    },
  });
  expect(calls).toEqual([{ command: "ps", args: ["-ww", "-axo", "pid=,stat=,args="] }]);
  expect(matched).toEqual([`32584 /opt/homebrew/bin/node ${needle} connect`]);
});

it("readLinuxProcessStartTicks: reads field 22 on Linux, throws on malformed stat, and returns null on macOS", () => {
  const statRaw =
    "777 (node (test)) S 1 777 777 0 -1 4194304 10 0 0 0 1 2 0 0 20 0 1 0 9876543 0 0";
  expect(readLinuxProcessStartTicks(777, { platform: "linux", readFileSync: () => statRaw })).toBe(9876543);
  expect(readLinuxProcessStartTicks(777, { platform: "darwin" })).toBeNull();
  expect(() =>
    readLinuxProcessStartTicks(777, { platform: "linux", readFileSync: () => "broken stat" }),
  ).toThrow(/Unable to parse start ticks/u);
});

it("measureLoopbackTcpQueuedBytes: sums server tx_queue and client rx_queue from Linux /proc/net/tcp", () => {
  const procNetTcp = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode",
    "   0: 0100007F:2000 0100007F:1000 01 00001000:00000010 00:00000000 00000000 1000 0 100",
    "   1: 0100007F:1000 0100007F:2000 01 00000020:00002000 00:00000000 00000000 1000 0 101",
  ].join("\n");
  const queued = measureLoopbackTcpQueuedBytes(0x1000, 0x2000, {
    platform: "linux",
    existsSync: (p) => p === "/proc/net/tcp",
    readFileSync: () => procNetTcp,
  });
  expect(queued).toBe(0x1000 + 0x2000);
});

it("measureLoopbackTcpQueuedBytes: sums server TQS and client TQR from macOS lsof -F nT for IPv4 and IPv6", () => {
  const calls: { command: string; args: readonly string[] }[] = [];
  expect(measureLoopbackTcpQueuedBytes(61854, 61853, {
    platform: "darwin",
    runCommand: (command, args) => {
      calls.push({ command, args });
      return { status: 0, stdout: SAMPLE_MACOS_LSOF_IPV4, stderr: "" };
    },
  })).toBe(351788 + 392540);
  expect(calls).toEqual([{ command: "lsof", args: ["-nP", "-F", "nT", "-iTCP:61853"] }]);

  expect(measureLoopbackTcpQueuedBytes(61906, 61905, {
    platform: "darwin",
    runCommand: () => ({ status: 0, stdout: SAMPLE_MACOS_LSOF_IPV6, stderr: "" }),
  })).toBe(131072 + 65536);
});

it("measureLoopbackTcpQueuedBytes: throws on macOS when endpoints, TQR/TQS fields, or lsof command fail", () => {
  expect(() =>
    measureLoopbackTcpQueuedBytes(61854, 61853, {
      platform: "darwin",
      runCommand: () => ({ status: 1, stdout: "", stderr: "" }),
    }),
  ).toThrow(/not found once per end in lsof -iTCP:61853/u);
  expect(() =>
    measureLoopbackTcpQueuedBytes(61854, 61853, {
      platform: "darwin",
      runCommand: () => ({ status: 1, stdout: "", stderr: "lsof: permission denied" }),
    }),
  ).toThrow(/lsof failed for TCP port 61853/u);
  expect(() =>
    measureLoopbackTcpQueuedBytes(61854, 61853, {
      platform: "darwin",
      runCommand: () => ({ status: 0, stdout: SAMPLE_MACOS_LSOF_ONE_END_ONLY, stderr: "" }),
    }),
  ).toThrow(/serverEnd=0, clientEnd=1/u);
  expect(() =>
    measureLoopbackTcpQueuedBytes(61854, 61853, {
      platform: "darwin",
      runCommand: () => ({ status: 0, stdout: SAMPLE_MACOS_LSOF_MISSING_TQS, stderr: "" }),
    }),
  ).toThrow(/serverEnd=0, clientEnd=1/u);
  expect(() =>
    measureLoopbackTcpQueuedBytes(61854, 61853, {
      platform: "darwin",
      runCommand: () => ({ status: 0, stdout: SAMPLE_MACOS_LSOF_MISSING_TQR, stderr: "" }),
    }),
  ).toThrow(/serverEnd=1, clientEnd=0/u);
});
