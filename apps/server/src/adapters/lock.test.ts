import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { acquireExclusiveLock, ServerAlreadyRunningError } from "./lock.ts";

const createdDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("prevents a second instance while the lock holder PID is alive", () => {
  const dir = makeTempDir("orca-lock-");
  const lockFile = join(dir, "state", "server.lock");
  const first = acquireExclusiveLock({ lockFile, port: 47821, pid: 1001, isPidAlive: (pid) => pid === 1001 });
  expect(() =>
    acquireExclusiveLock({ lockFile, port: 47821, pid: 1002, isPidAlive: (pid) => pid === 1001 }),
  ).toThrow(ServerAlreadyRunningError);
  first.release();

  const second = acquireExclusiveLock({ lockFile, port: 47821, pid: 1002, isPidAlive: () => false });
  expect(second.metadata.pid).toBe(1002);
  second.release();
});

it("reclaims a stale lock file left by a dead process", () => {
  const dir = makeTempDir("orca-stale-lock-");
  const lockFile = join(dir, "server.lock");
  writeFileSync(lockFile, JSON.stringify({ pid: 999999, port: 47821, startedAt: "2026-12-06T00:00:00.000Z" }), "utf8");

  const lock = acquireExclusiveLock({ lockFile, port: 47821, pid: 2001, isPidAlive: () => false });
  expect(lock.metadata.pid).toBe(2001);
  lock.release();
});

it("does not steal a freshly created 0-byte lock file during concurrent startup (review #6)", () => {
  const dir = makeTempDir("orca-zero-lock-");
  const lockFile = join(dir, "server.lock");
  writeFileSync(lockFile, "", "utf8");

  expect(() =>
    acquireExclusiveLock({ lockFile, port: 47821, pid: 2002, isPidAlive: () => false }),
  ).toThrow(ServerAlreadyRunningError);
});
