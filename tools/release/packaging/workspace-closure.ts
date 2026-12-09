import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";

const WORKSPACE_ENTRY_DIRS = ["apps/cli", "apps/server"] as const;
const WORKSPACE_GROUPS = ["apps", "packages"] as const;

const WorkspacePackageJsonSchema = z.object({
  name: z.string().min(1),
  dependencies: z.record(z.string(), z.string()).optional(),
});

async function readWorkspacePackageIndex(
  repoRoot: string,
): Promise<ReadonlyMap<string, string>> {
  const byName = new Map<string, string>();
  for (const group of WORKSPACE_GROUPS) {
    const entries = await readdir(join(repoRoot, group), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const relDir = `${group}/${entry.name}`;
      const pkgText = await readFile(join(repoRoot, relDir, "package.json"), "utf8");
      const pkg = parseJson(pkgText, WorkspacePackageJsonSchema);
      byName.set(pkg.name, relDir);
    }
  }
  return byName;
}

export async function resolveReleaseWorkspaceDirs(
  repoRoot: string,
  entryDirs: readonly string[] = WORKSPACE_ENTRY_DIRS,
): Promise<readonly string[]> {
  const byName = await readWorkspacePackageIndex(repoRoot);
  const visited = new Set<string>();
  const queue = [...entryDirs];
  for (let relDir = queue.shift(); relDir !== undefined; relDir = queue.shift()) {
    if (visited.has(relDir)) continue;
    visited.add(relDir);
    const pkgText = await readFile(join(repoRoot, relDir, "package.json"), "utf8");
    const pkg = parseJson(pkgText, WorkspacePackageJsonSchema);
    for (const [depName, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (!spec.startsWith("workspace:")) continue;
      const depDir = byName.get(depName);
      if (depDir === undefined) {
        throw new Error(`无法解析发版工作区依赖：${depName}（声明于 ${relDir}/package.json）`);
      }
      queue.push(depDir);
    }
  }
  return [...visited].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
