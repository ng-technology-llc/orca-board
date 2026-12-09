// #188 验收预写：第 3 条发版打包。要拷的工作区包 = 命令工具和后台在 package.json 里的工作区依赖闭包（本测试自己从 package.json 算），
// 默认配置文件随 host-runtime 进包；打包工具源码里不再手写包目录清单和 defaults.toml 的位置。
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { prepareStagedReleaseApp } from "../staging.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const RELEASE_TOOLS_DIR = resolve(import.meta.dirname, "..");
const PackageJsonSchema = z.object({ name: z.string(), dependencies: z.record(z.string(), z.string()).optional() });
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function workspacePackageDirs(root: string): Map<string, string> {
  const byName = new Map<string, string>();
  for (const group of ["apps", "packages"]) {
    for (const entry of existsSync(join(root, group)) ? readdirSync(join(root, group)) : []) {
      const pkgFile = join(root, group, entry, "package.json");
      if (existsSync(pkgFile)) byName.set(parseJson(readFileSync(pkgFile, "utf8"), PackageJsonSchema).name, `${group}/${entry}`);
    }
  }
  return byName;
}

function workspaceClosure(root: string, startDirs: readonly string[]): string[] {
  const byName = workspacePackageDirs(root);
  const seen = new Set<string>();
  const queue = [...startDirs];
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    const pkg = parseJson(readFileSync(join(root, dir, "package.json"), "utf8"), PackageJsonSchema);
    const workspaceDeps = Object.entries(pkg.dependencies ?? {}).filter(([, version]) => version.startsWith("workspace:"));
    queue.push(...workspaceDeps.map(([name]) => byName.get(name) ?? `unknown-workspace-package:${name}`));
  }
  return [...seen].sort();
}

function stagedCodePackages(stagingAppDir: string): string[] {
  return ["apps", "packages"]
    .flatMap((group) => (existsSync(join(stagingAppDir, group)) ? readdirSync(join(stagingAppDir, group)).map((entry) => `${group}/${entry}`) : []))
    .filter((dir) => existsSync(join(stagingAppDir, dir, "package.json")) && existsSync(join(stagingAppDir, dir, "src")))
    .sort();
}

function stagedDefaultsToml(stagingAppDir: string): string[] {
  return readdirSync(stagingAppDir, { recursive: true, encoding: "utf8" })
    .filter((rel) => !/(?:^|\/)node_modules\//u.test(rel) && rel.endsWith("defaults.toml"))
    .map((rel) => relative(stagingAppDir, join(stagingAppDir, rel)))
    .sort();
}

it("criterion 3: the CLI + backend workspace dependency closure includes packages/host-runtime", () => {
  expect(workspaceClosure(REPO_ROOT, ["apps/cli", "apps/server"])).toContain("packages/host-runtime");
});

it("criterion 3: the staged release app copies exactly the CLI + backend workspace dependency closure, with the one defaults.toml from host-runtime", async () => {
  const work = await mkdtemp(join(tmpdir(), "orca-acceptance-staging-"));
  tempDirs.push(work);
  const publicKeyPath = join(work, "release-signing.pub.pem");
  await writeFile(publicKeyPath, generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }));
  const stagingAppDir = join(work, "app");
  await prepareStagedReleaseApp({ repoRoot: REPO_ROOT, stagingAppDir, publicKeyPath });
  expect(stagedCodePackages(stagingAppDir)).toEqual(workspaceClosure(REPO_ROOT, ["apps/cli", "apps/server"]));
  const defaults = stagedDefaultsToml(stagingAppDir);
  expect(defaults).toHaveLength(1);
  expect(defaults[0]?.startsWith("packages/host-runtime/")).toBe(true);
});

it("criterion 3: release tooling no longer hand-writes the workspace package list or the defaults.toml location", () => {
  const releaseSources = readdirSync(RELEASE_TOOLS_DIR, { recursive: true, encoding: "utf8" })
    .filter((rel) => rel.endsWith(".ts") && !rel.endsWith(".test.ts"))
    .map((rel) => join(RELEASE_TOOLS_DIR, rel));
  const hits = releaseSources.flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return [/["'`]packages\/[a-z0-9-]+/u, /defaults\.toml/u].filter((p) => p.test(text)).map((p) => `${relative(REPO_ROOT, file)} ~ ${p.source}`);
  });
  expect(hits).toEqual([]);
});
