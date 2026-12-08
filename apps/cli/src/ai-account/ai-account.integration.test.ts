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

function setupMockNftablesFixtures(dir: string): {
  readonly binDir: string;
  readonly helperPath: string;
  readonly nftCaptured: string;
} {
  const binDir = join(dir, "bin");
  const confFile = join(dir, "orca-ai-firewall.conf");
  const nftCaptured = join(dir, "nft-rules.txt");
  const helperPath = join(dir, "orca-ai-firewall.sh");
  execFileSync("mkdir", ["-p", binDir]);
  writeFileSync(
    confFile,
    "AI_USER='orca-ai'\nBACKEND_PORT=47821\nALLOW_TAILSCALE_DNS=0\nREMOTE_FRONT_GATE_V4=''\nREMOTE_FRONT_GATE_V6=''\n",
    "utf8",
  );
  writeFileSync(join(binDir, "id"), "#!/bin/sh\necho 1099\n", { mode: 0o755 });
  chmodSync(join(binDir, "id"), 0o755);
  const fakeIpScript = [
    "#!/bin/sh",
    'case "$*" in',
    '  "-4 route show scope link") echo "192.168.50.0/24 dev eth0 proto kernel scope link src 192.168.50.10"; echo "0.0.0.0/1 via 10.8.0.1 dev tun0" ;;',
    '  "-4 route show default") echo "default via 192.168.50.1 dev eth0 proto dhcp" ;;',
    '  "-4 route show") echo "0.0.0.0/1 via 10.8.0.1 dev tun0"; echo "128.0.0.0/1 via 10.8.0.1 dev tun0" ;;',
    '  "-4 -o addr show scope global") echo "2: eth0 inet 192.168.50.10/24 brd 192.168.50.255 scope global eth0" ;;',
    '  "-6 route show scope link") echo "fe80::/64 dev eth0 proto kernel metric 256" ;;',
    '  "-6 route show proto kernel") echo "2001:db8:1::/64 dev eth0 proto kernel metric 256"; echo "2000::/3 dev tun0 metric 100" ;;',
    '  "-6 route show default") echo "default from 2001:db8:1::/64 via fe80::1 dev eth0 proto ra metric 100" ;;',
    '  "-6 route show") echo "2000::/3 dev tun0 metric 100" ;;',
    '  "-6 -o addr show scope global") echo "2: eth0 inet6 2001:db8:1::10/64 scope global dynamic" ;;',
    "esac",
    "",
  ].join("\n");
  writeFileSync(join(binDir, "ip"), fakeIpScript, { mode: 0o755 });
  chmodSync(join(binDir, "ip"), 0o755);
  writeFileSync(join(binDir, "nft"), `#!/bin/sh\ncat > ${JSON.stringify(nftCaptured)}\n`, { mode: 0o755 });
  chmodSync(join(binDir, "nft"), 0o755);
  const helperScript = renderLinuxNftablesHelperScript().replace(
    "CONF_FILE='/etc/orca-board/orca-ai-firewall.conf'",
    `CONF_FILE=${JSON.stringify(confFile)}`,
  );
  writeFileSync(helperPath, helperScript, { mode: 0o755 });
  return { binDir, helperPath, nftCaptured };
}

it("excludes VPN split default routes from nftables blocked sets while capturing scope link subnets and IPv6 default from via gateways", () => {
  const { binDir, helperPath, nftCaptured } = setupMockNftablesFixtures(makeTempDir("orca-nft-routes-"));
  execFileSync("bash", [helperPath, "baseline"], {
    env: { PATH: `${binDir}:/usr/local/bin:/usr/bin:/bin` },
    stdio: "pipe",
  });
  const renderedRules = readFileSync(nftCaptured, "utf8");
  expect(renderedRules).not.toContain("0.0.0.0/1");
  expect(renderedRules).not.toContain("128.0.0.0/1");
  expect(renderedRules).not.toContain("2000::/3");
  expect(renderedRules).toContain("192.168.50.0/24");
  expect(renderedRules).toContain("192.168.50.1/32");
  expect(renderedRules).toContain("fe80::1/128");
  expect(renderedRules).toContain("2001:db8:1::/64");
});
