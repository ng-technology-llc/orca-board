import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { GithubCliAdapter } from "./adapters/github-cli.ts";
import { fakeHcExecResult } from "./adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import { startServer } from "./index.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function createStubHerdrClient(): HerdrClientPort {
  return {
    start: () => Promise.resolve(),
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.resolve(fakeHcExecResult()),
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
}

it("creates one shared GithubCliAdapter for issues and CI and disposes it once on stop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-gh-dispose-"));
  tempDirs.push(dir);

  const dispose = vi.fn<() => void>();
  const readJson = vi.fn<GithubCliAdapter["readJson"]>(() =>
    Promise.resolve({ ok: false, reason: "failed" }),
  );
  const readApi = vi.fn<GithubCliAdapter["readApi"]>(() =>
    Promise.resolve({ ok: false, reason: "failed" }),
  );
  const githubCli: GithubCliAdapter = { readJson, readApi, dispose };
  const createGithubCliAdapter = vi.fn(() => githubCli);

  const server = await startServer({
    configOptions: {
      env: {
        ORCA_HOME: dir,
        ORCA_PORT: "0",
      },
    },
    herdrClient: createStubHerdrClient(),
    createGithubCliAdapter,
  });

  expect(createGithubCliAdapter).toHaveBeenCalledTimes(1);
  expect(dispose).not.toHaveBeenCalled();

  await server.stop();
  expect(dispose).toHaveBeenCalledTimes(1);
});
