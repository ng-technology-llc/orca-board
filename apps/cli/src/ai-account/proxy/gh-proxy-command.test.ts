import { CONTRACT_VERSION, deriveRemoteProjectId, parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { CLI_EXIT_CODES } from "../../shared/exit-codes.ts";
import { createDefaultServicePlatformAdapter } from "../../system-service/service-platform.ts";
import { executeGhCommand, parseGhCommandArgs } from "./gh-proxy-command.ts";
import { parseGhCliToProxyPlan } from "./gh-proxy-parser.ts";

it("maps allowlisted gh subcommands and rejects gist, release, workflow, merge, api, and auth", () => {
  const issueComment = parseGhCliToProxyPlan(["issue", "comment", "97", "-b", "done"]);
  expect(issueComment).toEqual({
    ok: true,
    plan: { operation: { action: "issue_comment", issueNumber: 97, body: "done" } },
  });

  const prCreate = parseGhCliToProxyPlan([
    "pr", "create", "--title", "Add AI account", "--body-file", "-", "--base", "main", "--draft",
  ]);
  expect(prCreate).toEqual({
    ok: true,
    plan: {
      operation: { action: "pr_create", title: "Add AI account", body: "", head: "placeholder-head", base: "main", draft: true },
      bodyFile: "-",
      needsHeadBranch: true,
    },
  });

  const prReview = parseGhCliToProxyPlan(["pr", "review", "153", "--request-changes", "-b", "fix race"]);
  expect(prReview).toEqual({
    ok: true,
    plan: { operation: { action: "pr_review", prNumber: 153, event: "REQUEST_CHANGES", body: "fix race" } },
  });

  for (const forbidden of [
    ["gist", "create", "secret.txt"],
    ["release", "create", "v1.0.0"],
    ["workflow", "run", "ci.yml"],
    ["pr", "merge", "153"],
    ["issue", "delete", "97"],
    ["repo", "edit", "--visibility", "public"],
    ["api", "repos/org/repo"],
    ["auth", "token"],
  ]) {
    const res = parseGhCliToProxyPlan(forbidden);
    expect(res.ok).toBe(false);
    expect(!res.ok ? res.failure.envelope.error.code : null).toBe("GITHUB_ACTION_NOT_ALLOWED");
    expect(!res.ok ? res.failure.exitCode : -1).toBe(CLI_EXIT_CODES.AUTH);
  }
});

it("resolves --body-file from stdin and head branch from git before forwarding to frontGate.githubProxy", async () => {
  const expectedProjectId = deriveRemoteProjectId("https://github.com/org/repo.git");
  if (expectedProjectId === null) throw new Error("expected_project_id");
  const parsedArgs = parseGhCommandArgs([
    "--project", expectedProjectId, "--", "pr", "create", "-t", "AI PR", "-F", "-",
  ]);
  expect(parsedArgs.ok && !parsedArgs.help).toBe(true);
  if (!parsedArgs.ok || parsedArgs.help) return;

  const sentBodies: string[] = [];
  const adapter = createDefaultServicePlatformAdapter({
    runCommand: (bin, args) => {
      expect(bin).toBe("/usr/bin/git");
      if (args.includes("--abbrev-ref")) {
        return Promise.resolve({ exitCode: 0, stdout: "feat/97-ai-account\n", stderr: "", timedOut: false, spawnErrorCode: null });
      }
      if (args.includes("get-url")) {
        return Promise.resolve({ exitCode: 0, stdout: "https://github.com/org/repo.git\n", stderr: "", timedOut: false, spawnErrorCode: null });
      }
      return Promise.resolve({ exitCode: 0, stdout: "/home/orca-ai/repo\n", stderr: "", timedOut: false, spawnErrorCode: null });
    },
  });

  const res = await executeGhCommand({
    ghArgs: parsedArgs.ghArgs,
    ...(parsedArgs.projectId !== undefined ? { projectId: parsedArgs.projectId } : {}),
    apiBaseUrl: "http://127.0.0.1:47821/api",
    token: "orca_role_token_0123456789abcdef0123456789",
    contractVersion: CONTRACT_VERSION,
    env: {},
    cwd: "/home/orca-ai/repo",
    adapter,
    readFileOutcome: () => Promise.resolve({ ok: false, kind: "not_found", code: "ENOENT" }),
    readStdin: () => Promise.resolve("Closes #97\nClean summary"),
    fetchImpl: async (req) => {
      sentBodies.push(await req.text());
      return new Response(
        JSON.stringify({
          outcome: "completed",
          action: "pr_create",
          repo: "org/repo",
          data: { number: 160 },
          approvedBlockId: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  expect(res.ok && !res.blocked).toBe(true);
  const payload = parseJson(
    sentBodies[0] ?? "{}",
    z.object({ operation: z.object({ action: z.string(), head: z.string(), body: z.string() }) }),
  );
  expect(payload.operation).toEqual({
    action: "pr_create",
    head: "feat/97-ai-account",
    body: "Closes #97\nClean summary",
  });
});
