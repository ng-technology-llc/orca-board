import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { resolveReleaseWorkspaceDirs } from "./workspace-closure.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function writePkg(
  root: string,
  relDir: string,
  name: string,
  dependencies?: Readonly<Record<string, string>>,
): Promise<void> {
  await mkdir(join(root, relDir), { recursive: true });
  await writeFile(
    join(root, relDir, "package.json"),
    JSON.stringify({ name, ...(dependencies !== undefined ? { dependencies } : {}) }),
    "utf8",
  );
}

it("computes transitive workspace dependency closure and ignores unreferenced packages", async () => {
  const root = await mkdtemp(join(tmpdir(), "orca-ws-closure-"));
  tempDirs.push(root);
  await writePkg(root, "apps/cli", "@test/cli", { "@test/runtime": "workspace:*", zod: "catalog:" });
  await writePkg(root, "apps/server", "@test/server", { "@test/runtime": "workspace:*" });
  await writePkg(root, "apps/board", "@test/board", { "@test/unused": "workspace:*" });
  await writePkg(root, "packages/runtime", "@test/runtime", { "@test/core": "workspace:*" });
  await writePkg(root, "packages/core", "@test/core");
  await writePkg(root, "packages/unused", "@test/unused");

  const closure = await resolveReleaseWorkspaceDirs(root);
  expect(closure).toEqual(["apps/cli", "apps/server", "packages/core", "packages/runtime"]);
});

it("throws when a workspace dependency cannot be matched to an apps/ or packages/ directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "orca-ws-closure-bad-"));
  tempDirs.push(root);
  await writePkg(root, "apps/cli", "@test/cli", { "@test/missing": "workspace:*" });
  await writePkg(root, "apps/server", "@test/server");
  await mkdir(join(root, "packages"), { recursive: true });

  await expect(resolveReleaseWorkspaceDirs(root)).rejects.toThrow("@test/missing");
});
