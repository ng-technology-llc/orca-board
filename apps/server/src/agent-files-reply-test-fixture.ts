import { resolve } from "node:path";
import { expect } from "vitest";
import { z } from "zod";
import type { ExecCall, FilesReply, GitRun } from "./agent-files-test-fixture.ts";

// #514 acceptance helpers that read replies and recorded git / exec calls.

const OkReplySchema = z.object({
  root: z.string(),
  files: z.array(z.object({ path: z.string() })),
  truncated: z.boolean(),
  fetchedAt: z.union([z.string(), z.number()]),
});
export type OkReply = z.infer<typeof OkReplySchema>;

/** The 2xx answer, parsed; fails the test on any other status. `fetchedAt` must read as a point in time. */
export function okReply(reply: FilesReply): OkReply {
  expect(reply.status >= 200 && reply.status < 300, `status ${String(reply.status)}: ${JSON.stringify(reply.body)}`).toBe(true);
  const parsed = OkReplySchema.parse(reply.body);
  expect(Number.isNaN(new Date(parsed.fetchedAt).getTime()), `fetchedAt ${String(parsed.fetchedAt)}`).toBe(false);
  return parsed;
}

export function paths(reply: OkReply): readonly string[] {
  return reply.files.map((file) => file.path);
}

export function sortedPaths(reply: OkReply): readonly string[] {
  return [...paths(reply)].sort();
}

/** The `code` of a non-2xx reply. */
export function errorCode(reply: FilesReply): string {
  expect(reply.status >= 200 && reply.status < 300, `expected an error, got ${JSON.stringify(reply.body)}`).toBe(false);
  return z.object({ code: z.string() }).parse(reply.body).code;
}

/** Git calls that list the repository's files. */
export function listings(runs: readonly GitRun[]): readonly GitRun[] {
  return runs.filter((run) => run.argv.includes("ls-files"));
}

/** The folder a git call works in: its `-C` argument when given (resolved against its cwd), otherwise its cwd. */
export function gitFolder(run: GitRun): string {
  const at = run.argv.indexOf("-C");
  const target = at >= 0 ? run.argv[at + 1] : undefined;
  return target === undefined ? run.cwd : resolve(run.cwd, target);
}

/** True when `folder` is `repo` or inside it. */
export function isInside(folder: string, repo: string): boolean {
  return folder === repo || folder.startsWith(`${repo}/`);
}

/** An exec call that runs git (directly, by path, or through a shell). */
export function runsGit(call: ExecCall): boolean {
  return call.argv.some((arg) => /(^|[\s/])git(\s|$)/u.test(arg));
}
