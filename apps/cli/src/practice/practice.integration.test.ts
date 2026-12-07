import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createPracticeFixture } from "./fixture.ts";
import { createDefaultHcDriver } from "./hc-driver.ts";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("practice fixture and loopback auth stub integration", () => {
  it("creates a real git repo, shared-common-dir worktree, passing mini-program, and non-git folder", async () => {
    const root = makeTempDir("orca-practice-int-");
    const ws = await createPracticeFixture({ rootDir: root, runId: "int001" });

    const repoCommon = await execFileAsync(
      "git",
      ["-C", ws.repoDir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { timeout: 5000 },
    );
    const wtCommon = await execFileAsync(
      "git",
      ["-C", ws.worktreeDir, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { timeout: 5000 },
    );
    expect(wtCommon.stdout.trim()).toBe(repoCommon.stdout.trim());

    let outsideIsGit = true;
    try {
      await execFileAsync("git", ["-C", ws.outsideDir, "rev-parse", "--git-dir"], {
        timeout: 5000,
      });
    } catch (err: unknown) {
      if (err instanceof Error) {
        outsideIsGit = false;
      } else {
        throw err;
      }
    }
    expect(outsideIsGit).toBe(false);

    const testOut = await execFileAsync(process.execPath, ["--test"], {
      cwd: ws.repoDir,
      timeout: 5000,
    });
    expect(testOut.stdout).toContain("splits bill evenly with tip");

    const readme = readFileSync(join(ws.repoDir, "README.md"), "utf8");
    expect(readme).not.toContain("/home/");
    expect(readme).toContain("Snack Calc");
  });

  it("serves HTTP 401 authentication_error on loopback auth stub and closes cleanly", async () => {
    const driver = createDefaultHcDriver();
    const stub = await driver.startLoopbackAuthStub();
    try {
      expect(stub.baseUrl.startsWith("http://127.0.0.1:")).toBe(true);
      const response = await fetch(`${stub.baseUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "test" }),
      });
      expect(response.status).toBe(401);
      const body = await response.text();
      expect(body).toContain("authentication_error");
    } finally {
      await stub.close();
    }
  });
});
