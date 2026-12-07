import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseJson } from "@orca-board/contract";
import type { PracticeHcDriver } from "./hc-driver.ts";
import { getManifestPath } from "./paths.ts";
import {
  PracticeManifestSchema,
  type PracticeIsolationEnv,
  type PracticeManifest,
} from "./types.ts";

type ManifestReadOutcome =
  | { readonly kind: "valid"; readonly manifest: PracticeManifest }
  | { readonly kind: "missing" }
  | { readonly kind: "corrupted"; readonly reason: string };

async function readManifestResilient(
  rootDir: string,
): Promise<ManifestReadOutcome> {
  let raw: string;
  try {
    raw = await readFile(getManifestPath(rootDir), "utf8");
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return { kind: "missing" };
    }
    throw err;
  }
  try {
    return { kind: "valid", manifest: parseJson(raw, PracticeManifestSchema) };
  } catch (err: unknown) {
    return {
      kind: "corrupted",
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

async function listSubdirPaths(parentDir: string): Promise<string[]> {
  try {
    const entries = await readdir(parentDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(parentDir, entry.name));
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return [];
    }
    throw err;
  }
}

async function discoverFallbackRunWorkspaces(rootDir: string): Promise<string[]> {
  const runsRoot = join(rootDir, "runs");
  const runDirs = await listSubdirPaths(runsRoot);
  const workspaces: string[] = [];
  for (const runDir of runDirs) {
    const subDirs = await listSubdirPaths(runDir);
    workspaces.push(...subDirs);
  }
  return workspaces;
}

export async function purgeRecordedClaudeProjects(
  rootDir: string,
  isolation: PracticeIsolationEnv,
  driver: PracticeHcDriver,
): Promise<string[]> {
  const outcome = await readManifestResilient(rootDir);
  const candidateDirs = new Set<string>();

  if (outcome.kind === "valid") {
    const hasClaude = outcome.manifest.terminals.some(
      (t) => t.provider === "claude_code",
    );
    if (outcome.manifest.launched && hasClaude) {
      candidateDirs.add(outcome.manifest.workspaces.repoDir);
      candidateDirs.add(outcome.manifest.workspaces.worktreeDir);
      candidateDirs.add(outcome.manifest.workspaces.outsideDir);
    }
  } else {
    const discovered = await discoverFallbackRunWorkspaces(rootDir);
    for (const dir of discovered) {
      candidateDirs.add(dir);
    }
  }

  const purged: string[] = [];
  for (const dir of candidateDirs) {
    if ((await driver.purgeClaudeProject(dir, isolation)).ok) {
      purged.push(dir);
    }
  }
  return purged;
}
