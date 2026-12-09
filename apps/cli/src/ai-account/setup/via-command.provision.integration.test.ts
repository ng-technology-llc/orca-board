import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { renderAiAccountProvisionScript } from "./via-command.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const PUBLIC_TOOLCHAIN = ["hc", "node", "pnpm", "gitleaks", "claude", "agy"] as const;

function runProvisionInFreshAiHome(tools: readonly string[]): {
  readonly status: number | null;
  readonly aiHome: string;
} {
  const aiHome = mkdtempSync(join(tmpdir(), "orca-provision-"));
  tempDirs.push(aiHome);
  const localBin = join(aiHome, ".local", "bin");
  mkdirSync(localBin, { recursive: true, mode: 0o700 });
  for (const tool of tools) {
    writeFileSync(join(localBin, tool), `#!/bin/sh\necho "${tool} 1.0.0"\n`, { mode: 0o755 });
  }
  const scriptPath = join(aiHome, "orca-ai-provision.sh");
  writeFileSync(
    scriptPath,
    renderAiAccountProvisionScript({ aiUser: "orca-ai", orcaUrl: "http://127.0.0.1:47821" }),
    { mode: 0o700 },
  );
  const res = spawnSync("bash", [scriptPath], {
    env: { HOME: aiHome, USER: "orca-ai", PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
    encoding: "utf8",
  });
  return { status: res.status, aiHome };
}

it("exits non-zero and installs no git shim when orca is missing from the AI account", () => {
  const { status, aiHome } = runProvisionInFreshAiHome(PUBLIC_TOOLCHAIN);
  expect(status).not.toBe(0);
  expect(existsSync(join(aiHome, ".local", "bin", "git"))).toBe(false);
});

it("installs the git and gh shims that delegate to orca when orca and the toolchain are present", () => {
  const { status, aiHome } = runProvisionInFreshAiHome([...PUBLIC_TOOLCHAIN, "orca"]);
  expect(status).toBe(0);
  expect(readFileSync(join(aiHome, ".local", "bin", "git"), "utf8")).toContain("exec orca git");
  expect(readFileSync(join(aiHome, ".local", "bin", "gh"), "utf8")).toContain("exec orca gh");
});
