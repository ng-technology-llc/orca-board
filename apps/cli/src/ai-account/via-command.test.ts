import { expect, it } from "vitest";
import {
  buildHardenedHerdrViaCommand,
  buildHcMachineAddArgv,
  renderAiAccountGhShimScript,
  renderAiAccountGitShimScript,
  renderAiAccountProvisionScript,
} from "./via-command.ts";

it("builds hardened env -i --via commands for local, private runtime dir, and remote SSH targets", () => {
  const local = buildHardenedHerdrViaCommand({ aiUser: "orca-ai" });
  expect(local).toContain("sudo -n -u orca-ai env -i");
  expect(local).toContain("'HOME=/home/orca-ai'");
  expect(local).toContain("'PATH=/home/orca-ai/.local/bin:/usr/local/bin:/usr/bin:/bin'");
  expect(local).toContain(`'cd "$HOME" && eval "$1"'`);
  expect(local).not.toContain("XDG_RUNTIME_DIR");

  const fallback = buildHardenedHerdrViaCommand({ aiUser: "orca-ai", usePrivateRuntimeDir: true });
  expect(fallback).toContain("'XDG_RUNTIME_DIR=/home/orca-ai/.local/state/orca-runtime'");
  expect(fallback).toContain("mkdir -p -m 0700");

  const remote = buildHardenedHerdrViaCommand({ aiUser: "orca-ai", remoteHost: "dev@worker-box" });
  expect(remote).toMatch(/^ssh -o BatchMode=yes 'dev@worker-box' sudo -n -u orca-ai env -i/u);

  const argv = buildHcMachineAddArgv({ aiUser: "orca-ai", machineName: "orca-ai", hcSession: "iso" });
  expect(argv.slice(0, 6)).toEqual(["machine", "add", "--name", "orca-ai", "--session", "iso"]);
  expect(argv[6]).toBe("--via");
});

it("renders AI-account git/gh shims and provision script with telemetry off, bwrap disabled, and noreply git email", () => {
  const gitShim = renderAiAccountGitShimScript();
  expect(gitShim).toContain('if [ "$subcmd" = "push" ]; then');
  expect(gitShim).toContain('exec orca push --from-git -- "$@"');
  expect(gitShim).toContain('exec "$REAL_GIT" "$@"');

  const ghShim = renderAiAccountGhShimScript();
  expect(ghShim).toContain('exec orca gh -- "$@"');

  const prov = renderAiAccountProvisionScript({
    aiUser: "orca-ai",
    orcaUrl: "http://127.0.0.1:47821",
    gitUserName: "Alice",
    gitNoreplyEmail: "12345+alice@users.noreply.github.com",
  });
  expect(prov).toContain('"enabled": false');
  expect(prov).toContain("DISABLE_TELEMETRY");
  expect(prov).toContain("12345+alice@users.noreply.github.com");
  expect(prov).not.toContain("sudo ");

  expect(() =>
    renderAiAccountProvisionScript({
      aiUser: "orca-ai",
      orcaUrl: "http://127.0.0.1:47821",
      gitNoreplyEmail: "alice@example.com",
    }),
  ).toThrow(/noreply/u);
});
