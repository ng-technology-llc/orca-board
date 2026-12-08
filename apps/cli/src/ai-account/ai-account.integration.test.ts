import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  renderAiAccountGhShimScript,
  renderAiAccountGitShimScript,
  renderAiAccountProvisionScript,
  renderLinuxAdminSetupScript,
  renderLinuxAdminUndoScript,
  renderLinuxNftablesHelperScript,
} from "./index.ts";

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

it("passes bash -n and sh -n syntax checks for all generated Linux setup, undo, firewall, provision, and shim scripts", () => {
  const dir = makeTempDir("orca-sh-syntax-");
  const bashScripts: ReadonlyArray<readonly [string, string]> = [
    [
      "setup.sh",
      renderLinuxAdminSetupScript({
        aiUser: "orca-ai",
        ownerUser: "alice",
        backendPort: 47821,
        allowTailscaleDns: true,
        remoteHostFrontGateEndpoints: [{ family: "ipv4", ip: "198.51.100.10", port: 443 }],
      }),
    ],
    ["undo.sh", renderLinuxAdminUndoScript({ aiUser: "orca-ai", ownerUser: "alice" })],
    [
      "provision.sh",
      renderAiAccountProvisionScript({
        aiUser: "orca-ai",
        orcaUrl: "http://127.0.0.1:47821",
        gitUserName: "orca-ai",
        gitNoreplyEmail: "12345+orca-ai@users.noreply.github.com",
      }),
    ],
    ["nftables.sh", renderLinuxNftablesHelperScript()],
  ];
  for (const [name, content] of bashScripts) {
    const filePath = join(dir, name);
    writeFileSync(filePath, content, { encoding: "utf8", mode: 0o700 });
    expect(() => execFileSync("bash", ["-n", filePath], { stdio: "pipe" })).not.toThrow();
  }

  const shScripts: ReadonlyArray<readonly [string, string]> = [
    ["git-shim.sh", renderAiAccountGitShimScript("/usr/bin/git")],
    ["gh-shim.sh", renderAiAccountGhShimScript()],
  ];
  for (const [name, content] of shScripts) {
    const filePath = join(dir, name);
    writeFileSync(filePath, content, { encoding: "utf8", mode: 0o700 });
    expect(() => execFileSync("sh", ["-n", filePath], { stdio: "pipe" })).not.toThrow();
  }
});

it("routes git push and git -C push through orca push shim while passing non-push git commands to real git", () => {
  const dir = makeTempDir("orca-shim-exec-");
  const orcaLog = join(dir, "orca.log");
  const realGitLog = join(dir, "real-git.log");

  const fakeOrca = join(dir, "orca");
  writeFileSync(
    fakeOrca,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(orcaLog)}\n`,
    { encoding: "utf8", mode: 0o755 },
  );
  chmodSync(fakeOrca, 0o755);

  const fakeRealGit = join(dir, "real-git");
  writeFileSync(
    fakeRealGit,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(realGitLog)}\n`,
    { encoding: "utf8", mode: 0o755 },
  );
  chmodSync(fakeRealGit, 0o755);

  const gitShim = join(dir, "git");
  writeFileSync(gitShim, renderAiAccountGitShimScript(fakeRealGit), { encoding: "utf8", mode: 0o755 });
  chmodSync(gitShim, 0o755);

  const ghShim = join(dir, "gh");
  writeFileSync(ghShim, renderAiAccountGhShimScript(), { encoding: "utf8", mode: 0o755 });
  chmodSync(ghShim, 0o755);

  const env = { PATH: `${dir}:/usr/bin:/bin` };
  execFileSync(gitShim, ["push", "origin", "feat/97"], { env, stdio: "pipe" });
  execFileSync(gitShim, ["-C", "/srv/ai-repo", "push", "--force-with-lease", "origin", "feat/97"], { env, stdio: "pipe" });
  execFileSync(gitShim, ["status", "-sb"], { env, stdio: "pipe" });
  execFileSync(ghShim, ["pr", "view", "153", "--comments"], { env, stdio: "pipe" });

  const orcaCalls = readFileSync(orcaLog, "utf8").trim().split("\n");
  expect(orcaCalls).toEqual([
    "push --from-git -- push origin feat/97",
    "push --from-git -- -C /srv/ai-repo push --force-with-lease origin feat/97",
    "gh -- pr view 153 --comments",
  ]);
  const realGitCalls = readFileSync(realGitLog, "utf8").trim().split("\n");
  expect(realGitCalls).toEqual(["status -sb"]);
});
