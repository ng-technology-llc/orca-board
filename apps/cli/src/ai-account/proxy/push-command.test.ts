import { CONTRACT_VERSION, deriveRemoteProjectId, parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { CLI_EXIT_CODES } from "../../shared/exit-codes.ts";
import { createDefaultServicePlatformAdapter } from "../../system-service/service-platform.ts";
import { executePushCommand, parsePushCommandArgs, resolveConsistentProjectId } from "./push-command.ts";

function createFakeGitAdapter() {
  return createDefaultServicePlatformAdapter({
    runCommand: (bin, args) => {
      expect(bin).toBe("/usr/bin/git");
      if (args.includes("--show-toplevel")) {
        return Promise.resolve({ exitCode: 0, stdout: "/home/orca-ai/repo\n", stderr: "", timedOut: false, spawnErrorCode: null });
      }
      if (args.includes("--abbrev-ref")) {
        return Promise.resolve({ exitCode: 0, stdout: "feat/97-ai-account\n", stderr: "", timedOut: false, spawnErrorCode: null });
      }
      return Promise.resolve({ exitCode: 0, stdout: "https://github.com/org/demo.git\n", stderr: "", timedOut: false, spawnErrorCode: null });
    },
  });
}

it("parses direct orca push and --from-git push flags while blocking tags, notes, deletions, and raw force", () => {
  const fromGit = parsePushCommandArgs([
    "--from-git", "--", "-C", "/srv/ai-repo", "push", "-u", "--force-with-lease", "origin", "HEAD:feat/97-ai-account",
  ]);
  expect(fromGit).toEqual({
    ok: true,
    help: false,
    options: {
      repoPath: "/srv/ai-repo",
      remote: "origin",
      sourceRef: "HEAD",
      hasExplicitSource: true,
      branch: "feat/97-ai-account",
      forceWithLease: true,
    },
  });

  for (const bad of [
    ["--from-git", "--", "push", "--tags", "origin"],
    ["--from-git", "--", "push", "--all"],
    ["--from-git", "--", "push", "origin", ":feat/delete-me"],
    ["--from-git", "--", "push", "origin", "refs/notes/commits"],
    ["--from-git", "--", "push", "-f", "origin", "feat/x"],
    ["--from-git", "--", "push", "https://evil.example/repo.git", "feat/x"],
  ]) {
    const res = parsePushCommandArgs(bad);
    expect(res.ok).toBe(false);
    expect(!res.ok ? res.failure.exitCode : -1).toBe(CLI_EXIT_CODES.AUTH);
  }
});

it("forwards orca push to frontGate.pushCode with resolved git metadata", async () => {
  const bodies: string[] = [];
  const pushed = await executePushCommand({
    options: { forceWithLease: false },
    apiBaseUrl: "http://127.0.0.1:47821/api",
    token: "orca_role_token_0123456789abcdef0123456789",
    contractVersion: CONTRACT_VERSION,
    env: {},
    cwd: "/home/orca-ai/repo/sub",
    adapter: createFakeGitAdapter(),
    fetchImpl: async (req) => {
      bodies.push(await req.text());
      return new Response(
        JSON.stringify({
          outcome: "pushed",
          projectId: "repo:0123456789abcdef01234567",
          branch: "feat/97-ai-account",
          pushedCommitCount: 2,
          headSha: "a".repeat(40),
          approvedBlockId: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  expect(pushed.ok && !pushed.blocked).toBe(true);
  const reqJson = parseJson(bodies[0] ?? "{}", z.object({ branch: z.string(), source: z.object({ kind: z.string(), repoPath: z.string() }) }));
  expect(reqJson).toEqual({ branch: "feat/97-ai-account", source: { kind: "machine_repo", repoPath: "/home/orca-ai/repo" } });
});

it("flags blocked frontGate.pushCode responses cleanly", async () => {
  const demoProjectId = deriveRemoteProjectId("https://github.com/org/demo.git");
  if (demoProjectId === null) throw new Error("expected_demo_project_id");
  const blocked = await executePushCommand({
    options: { forceWithLease: false, projectId: demoProjectId, branch: "feat/97-ai-account", repoPath: "/home/orca-ai/repo" },
    apiBaseUrl: "http://127.0.0.1:47821/api",
    token: "orca_role_token_0123456789abcdef0123456789",
    contractVersion: CONTRACT_VERSION,
    env: {},
    cwd: "/home/orca-ai/repo",
    adapter: createFakeGitAdapter(),
    fetchImpl: () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            outcome: "blocked",
            projectId: demoProjectId,
            branch: "feat/97-ai-account",
            blockId: "fgb:abc12345",
            contentFingerprint: "b".repeat(64),
            allowable: false,
            findings: [{ category: "secret", location: "commit:1:a.ts:1", allowable: false }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
  });
  expect(blocked.ok && blocked.blocked).toBe(true);
});

it("rejects conflicting project IDs across --project, ORCA_PROJECT_ID, repo origin, and gh target repo", () => {
  const projA = deriveRemoteProjectId("https://github.com/acme/demo.git");
  const projB = deriveRemoteProjectId("https://github.com/other/repo.git");
  if (projA === null || projB === null) throw new Error("expected_project_ids");

  expect(resolveConsistentProjectId({ flagProjectId: projA, env: { ORCA_PROJECT_ID: projA }, remoteUrl: "https://github.com/acme/demo.git" })).toEqual({
    ok: true,
    projectId: projA,
  });
  expect(resolveConsistentProjectId({ flagProjectId: projA, env: {}, remoteUrl: "https://github.com/other/repo.git" })).toMatchObject({ ok: false });
  expect(resolveConsistentProjectId({ env: { ORCA_PROJECT_ID: projA }, remoteUrl: "https://github.com/other/repo.git" })).toMatchObject({ ok: false });
  expect(resolveConsistentProjectId({ flagProjectId: projA, env: { ORCA_PROJECT_ID: projB }, remoteUrl: null })).toMatchObject({ ok: false });
  expect(resolveConsistentProjectId({ env: { ORCA_PROJECT_ID: "not-a-valid-id" }, remoteUrl: "https://github.com/acme/demo.git" })).toMatchObject({ ok: false });
  expect(resolveConsistentProjectId({ flagProjectId: projA, env: {}, remoteUrl: "/tmp/local-bare.git" })).toMatchObject({ ok: false });
});
