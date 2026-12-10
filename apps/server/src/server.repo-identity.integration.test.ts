// #433 acceptance (part of #429): terminals opened in folders of the same code repository land in one project group.
// Real git repositories are built in a temporary folder, terminals are placed in them through a fake herdr-core, and
// the grouping is read from `/api/agents`. Terminals marked box2 run on a remote machine: their git runs only through
// the fake herdr-core's `machine.exec` (see the fixture), which is what criterion 6 needs.
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  BOX2,
  addWorktree,
  boardGroups,
  cloneRepo,
  createSandbox,
  disposeSandboxes,
  groupOf,
  makeRepo,
  partition,
  type RepoOptions,
  type RepoSandbox,
  type TerminalAt,
} from "./server-repo-identity-test-fixture.ts";

afterEach(() => {
  disposeSandboxes();
});

type Where = "here" | typeof BOX2;

interface Case {
  readonly where: Where;
  readonly machine: string;
  readonly origin: string | undefined;
  readonly outer: string;
}

const REMOTE_URL = "https://example.com/example-org/alpha-upstream.git";

/** Every machine x (A has a remote / A has none). box2 rows are criterion 6 for criteria 1 and 3. */
const CASES: readonly Case[] = [
  { where: "here", machine: "this machine", origin: REMOTE_URL, outer: "A has a remote" },
  { where: "here", machine: "this machine", origin: undefined, outer: "A has no remote" },
  { where: BOX2, machine: "remote machine box2, criterion 6", origin: REMOTE_URL, outer: "A has a remote" },
  { where: BOX2, machine: "remote machine box2, criterion 6", origin: undefined, outer: "A has no remote" },
];

function dirOn(sandbox: RepoSandbox, where: Where): string {
  return where === BOX2 ? sandbox.box2Disk : sandbox.here;
}

function at(where: Where, name: string, cwd: string): TerminalAt {
  return where === BOX2 ? { name, cwd, machine: BOX2 } : { name, cwd };
}

function withOrigin(origin: string | undefined, extra: RepoOptions = {}): RepoOptions {
  return origin === undefined ? extra : { ...extra, origin };
}

it.each(CASES)(
  "#433 criterion 1 (local clones) [$machine, $outer]: a clone by path, a clone by file:// URL and a clone of the clone share A's group",
  async ({ where, origin }) => {
    const sandbox = createSandbox();
    const dir = dirOn(sandbox, where);
    const a = makeRepo(join(dir, "alpha"), withOrigin(origin));
    const b = cloneRepo(a, join(dir, "beta-path-clone"));
    const c = cloneRepo(`file://${a}`, join(dir, "gamma-file-url-clone"));
    const d = cloneRepo(b, join(dir, "delta-clone-of-beta"));
    const groups = await boardGroups(sandbox, [
      at(where, "in-a", a), at(where, "in-b", b), at(where, "in-c", c), at(where, "in-d", d),
    ]);
    expect(partition(groups)).toEqual([["in-a", "in-b", "in-c", "in-d"]]);
  },
);

it("#433 criterion 2 (origin points nowhere): a repo whose origin is a missing local path is its own group, named after its main folder", async () => {
  const sandbox = createSandbox();
  const a = makeRepo(join(sandbox.here, "alpha"), { origin: REMOTE_URL });
  const e = makeRepo(join(sandbox.here, "dangling-path"), { origin: join(sandbox.here, "gone", "never-existed") });
  const f = makeRepo(join(sandbox.here, "dangling-file-url"), { origin: `file://${join(sandbox.here, "gone", "also-missing")}` });
  const groups = await boardGroups(sandbox, [
    { name: "in-a", cwd: a },
    { name: "in-e", cwd: e },
    { name: "in-e-sub", cwd: join(e, "src", "deep") },
    { name: "in-f", cwd: f },
  ]);
  expect(partition(groups)).toEqual([["in-a"], ["in-e", "in-e-sub"], ["in-f"]]);
  expect(groupOf(groups, "in-e").name).toBe("dangling-path");
  expect(groupOf(groups, "in-f").name).toBe("dangling-file-url");
});

it.each(CASES)(
  "#433 criterion 3 (nested repo) [$machine, $outer]: a remote-less repo N ignored inside A joins A's group (N and its subfolder); a nested repo with its own remote stays apart",
  async ({ where, origin }) => {
    const sandbox = createSandbox();
    const a = makeRepo(join(dirOn(sandbox, where), "outer"), withOrigin(origin, { ignored: ["tools/"] }));
    const n = makeRepo(join(a, "tools", "nested-local"));
    const own = makeRepo(join(a, "tools", "nested-own-remote"), { origin: "https://example.com/example-org/nested-own-remote.git" });
    const groups = await boardGroups(sandbox, [
      at(where, "in-a", a), at(where, "in-n", n), at(where, "in-n-sub", join(n, "src", "deep")), at(where, "in-own", own),
    ]);
    expect(partition(groups)).toEqual([["in-a", "in-n", "in-n-sub"], ["in-own"]]);
  },
);

it.each(CASES.filter((c) => c.where === "here"))(
  "#433 criterion 4 (unchanged) [$outer]: A's main folder, a subfolder and a worktree placed outside A stay one group",
  async ({ origin }) => {
    const sandbox = createSandbox();
    const a = makeRepo(join(sandbox.here, "alpha"), withOrigin(origin));
    const wt = addWorktree(a, join(sandbox.here, "alpha-worktree-outside"), "feature-wt");
    const groups = await boardGroups(sandbox, [
      { name: "in-a", cwd: a }, { name: "in-a-sub", cwd: join(a, "src", "deep") }, { name: "in-wt", cwd: wt },
    ]);
    expect(partition(groups)).toEqual([["in-a", "in-a-sub", "in-wt"]]);
  },
);

it("#433 criterion 4 (unchanged): the same repo on two machines, origin written as SSH on one and HTTPS on the other, is one group", async () => {
  const sandbox = createSandbox();
  const here = makeRepo(join(sandbox.here, "shared-here"), { origin: "git@example.com:example-org/shared-repo.git" });
  const there = makeRepo(join(sandbox.box2Disk, "shared-there"), { origin: "https://example.com/example-org/shared-repo.git" });
  const groups = await boardGroups(sandbox, [
    { name: "on-here", cwd: here },
    { name: "on-box2", cwd: there, machine: BOX2 },
  ]);
  expect(partition(groups)).toEqual([["on-box2", "on-here"]]);
});

it("#433 criterion 4 (unchanged): different repos stay different groups", async () => {
  const sandbox = createSandbox();
  const x = makeRepo(join(sandbox.here, "repo-x"), { origin: "https://example.com/example-org/repo-x.git" });
  const y = makeRepo(join(sandbox.here, "repo-y"), { origin: "https://example.com/example-org/repo-y.git" });
  const z = makeRepo(join(sandbox.here, "repo-z"));
  const w = makeRepo(join(sandbox.here, "repo-w"));
  const groups = await boardGroups(sandbox, [
    { name: "in-w", cwd: w }, { name: "in-x", cwd: x }, { name: "in-y", cwd: y }, { name: "in-z", cwd: z },
  ]);
  expect(partition(groups)).toEqual([["in-w"], ["in-x"], ["in-y"], ["in-z"]]);
});

type RemoteStart = "main folder" | "worktree" | "differently named clone";
const REMOTE_STARTS: readonly RemoteStart[] = ["main folder", "worktree", "differently named clone"];

it.each(REMOTE_STARTS)(
  "#433 criterion 5 (stable name): a project with a remote is named after the remote URL's last segment when the first terminal is in its %s",
  async (start) => {
    const sandbox = createSandbox();
    const a = makeRepo(join(sandbox.here, "checkout-alpha"), { origin: "https://example.com/example-org/stable-name.git" });
    const wt = addWorktree(a, join(sandbox.here, "alpha-wt-elsewhere"), "feature-wt");
    const clone = cloneRepo(a, join(sandbox.here, "renamed-clone"));
    const cwd = start === "main folder" ? a : start === "worktree" ? wt : clone;
    const groups = await boardGroups(sandbox, [{ name: "first", cwd }]);
    expect(groupOf(groups, "first").name).toBe("stable-name");
  },
);

it.each(["main folder", "worktree"] as const)(
  "#433 criterion 5 (stable name): a project without a remote is named after its main folder when the first terminal is in its %s",
  async (start) => {
    const sandbox = createSandbox();
    const a = makeRepo(join(sandbox.here, "beta-local"));
    const wt = addWorktree(a, join(sandbox.here, "beta-wt-elsewhere"), "feature-wt");
    const groups = await boardGroups(sandbox, [{ name: "first", cwd: start === "main folder" ? a : wt }]);
    expect(groupOf(groups, "first").name).toBe("beta-local");
  },
);
