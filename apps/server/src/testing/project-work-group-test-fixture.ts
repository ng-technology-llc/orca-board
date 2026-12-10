import { join } from "node:path";
import { deriveRemoteProjectId } from "@orca-board/contract";
import type { RunningServer } from "../index.ts";
import type { CoreTerminalSpec } from "./project-other-group-core-test-fixture.ts";
import {
  OTHER_KIND, groupsHolding, makeFolder, makeRepo, readAgents, type SeenAgents, type SeenGroup,
} from "./project-other-group-test-fixture.ts";

// Shared setup for the work-group tests (#460): terminals on one computer with the same `group` label are one
// work group, and the whole group goes to the project its members work in. Builds on the #434 fixture
// (in-process fake herdr-core, temporary git repositories, `/api/agents` read back as groups).
//
// Repositories are the issue's "repo A", "repo C" and "repo D". Each has a made-up remote, so each is one
// `remote_repo` project whose id comes from the remote URL. Those ids sort as C < A < D
// (repo:dfc7… < repo:e982… < repo:f33d…); a test that relies on the order checks it first.

export type RepoKey = "A" | "C" | "D";

const REPO_KEYS: readonly RepoKey[] = ["A", "C", "D"];

const ORIGINS: Readonly<Record<RepoKey, string>> = {
  A: "https://example.com/example-org/alpha-repo.git",
  C: "https://example.com/example-org/gamma-repo.git",
  D: "https://example.com/example-org/depot-repo.git",
};

function projectIdOf(key: RepoKey): string {
  const id = deriveRemoteProjectId(ORIGINS[key]);
  if (id === null) throw new Error(`no project id for the remote of repo ${key}`);
  return id;
}

/** Project id of each repository, as `/api/agents` reports it. */
export const PROJECT_IDS: Readonly<Record<RepoKey, string>> = { A: projectIdOf("A"), C: projectIdOf("C"), D: projectIdOf("D") };

export interface Folders {
  /** Repos A, C and D, each made on first use. */
  readonly A: string;
  readonly C: string;
  readonly D: string;
  /** Another repository at `<root>/<relPath>` with repo `key`'s remote, like a second clone: the same project. */
  readonly cloneOf: (key: RepoKey, relPath: string) => string;
  /** A folder outside every repository ("X" in the issue). */
  readonly loose: (name: string) => string;
}

/** Folders under `root`: repos A, C and D at `work/<name>`, made only when a test asks for them. */
export function makeFolders(root: string): Folders {
  const cloneOf = (key: RepoKey, relPath: string): string => makeRepo(join(root, relPath), ORIGINS[key]);
  const made = new Map<RepoKey, string>();
  const repo = (key: RepoKey, name: string): string => {
    const known = made.get(key);
    if (known !== undefined) return known;
    const dir = cloneOf(key, `work/${name}`);
    made.set(key, dir);
    return dir;
  };
  return {
    get A() { return repo("A", "alpha-repo"); },
    get C() { return repo("C", "gamma-repo"); },
    get D() { return repo("D", "depot-repo"); },
    cloneOf,
    loose: (name) => makeFolder(join(root, "loose", name)),
  };
}

export type TerminalKind = "claude" | "shell";

/** One terminal; `labels` are its herdr-core labels (`group`, `role`), none when left out. */
export function terminal(
  address: string, kind: TerminalKind, cwd: string, parent: string | null, labels: Readonly<Record<string, string>> = {},
): CoreTerminalSpec {
  return { address, name: `${kind}-${address.replace("/", "-")}`, kind, cwd, parent, labels };
}

export type CrewRole = "lead" | "worker" | "reviewer" | "verifier";

export interface CrewSpec {
  readonly kind: TerminalKind;
  readonly group: string;
  /** Addresses of lead L, worker W, reviewer R and verifier V. */
  readonly at: Readonly<Record<CrewRole, string>>;
  /** Parent of L (the base B in the issue). */
  readonly leadParent: string | null;
  readonly leadCwd: string;
  readonly workerCwd: string;
  /** Where R and V work. */
  readonly checkerCwd: string;
  /** `role` label value per member; a member left out has no `role` label. */
  readonly roles?: Partial<Readonly<Record<CrewRole, string>>>;
}

/** The crew of criterion 1: L (parent `leadParent`), and W, R, V (parent L), all labelled `group=<group>`. */
export function crew(spec: CrewSpec): CoreTerminalSpec[] {
  const labels = (member: CrewRole): Record<string, string> => {
    const role = spec.roles?.[member];
    return role === undefined ? { group: spec.group } : { group: spec.group, role };
  };
  return [
    terminal(spec.at.lead, spec.kind, spec.leadCwd, spec.leadParent, labels("lead")),
    terminal(spec.at.worker, spec.kind, spec.workerCwd, spec.at.lead, labels("worker")),
    terminal(spec.at.reviewer, spec.kind, spec.checkerCwd, spec.at.lead, labels("reviewer")),
    terminal(spec.at.verifier, spec.kind, spec.checkerCwd, spec.at.lead, labels("verifier")),
  ];
}

function labelOf(group: SeenGroup): string {
  if (group.kind === OTHER_KIND) return "other";
  return REPO_KEYS.find((key) => PROJECT_IDS[key] === group.id) ?? `${group.kind}:${group.name ?? group.id}`;
}

/** Where `id` is: "A" / "C" / "D", "other", another project as `kind:name`, "absent", or "in N groups". */
function placeOf(seen: SeenAgents, id: string): string {
  const found = groupsHolding(seen, id);
  const [only] = found;
  if (only === undefined) return "absent";
  return found.length === 1 ? labelOf(only) : `in ${String(found.length)} groups`;
}

/** Every non-empty group as label → sorted member ids; a label seen twice gets a `#2` suffix. */
function layoutOf(seen: SeenAgents): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const group of seen.groups) {
    if (group.members.length === 0) continue;
    let label = labelOf(group);
    for (let n = 2; label in out; n += 1) label = `${labelOf(group)}#${String(n)}`;
    out[label] = [...group.members].sort();
  }
  return out;
}

/** How long to keep reading `/api/agents` for an expected answer (same order as the #434 tests). */
export const SETTLE = { timeout: 2_500, interval: 25 } as const;

/** Reads `/api/agents` once and returns its non-empty groups as `layoutOf` does. */
export async function readLayout(server: RunningServer): Promise<Record<string, readonly string[]>> {
  return layoutOf(await readAgents(server));
}

/** Reads `/api/agents` once and returns where each of `ids` is: id → place (see `placeOf`). */
export async function readPlaces(server: RunningServer, ids: readonly string[]): Promise<Record<string, string>> {
  const seen = await readAgents(server);
  return Object.fromEntries(ids.map((id) => [id, placeOf(seen, id)]));
}

/** `expected` (label → member ids) with each member list sorted, to compare with `layoutOf`. */
export function layout(expected: Readonly<Record<string, readonly string[]>>): Record<string, readonly string[]> {
  return Object.fromEntries(Object.entries(expected).map(([label, ids]) => [label, [...ids].sort()]));
}
