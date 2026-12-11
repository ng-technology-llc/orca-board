import { lstat, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cruiseTempWorkspace, initBaseCruiseOptions } from "./check-deps-fixture.ts";
import {
  createSmallLayoutRepo,
  runSmallChecksInProcess,
  writeFiles,
} from "./layout-acceptance.e2e-helper.ts";

const WORK_PREFIX = join(tmpdir(), "orca-deps-symlink-guard-");
const workDirs: string[] = [];

beforeAll(async () => {
  await initBaseCruiseOptions();
});

afterEach(async () => {
  for (const dir of workDirs.splice(0)) {
    if (dir.startsWith(WORK_PREFIX)) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function createSymlinkedTempRoot(): Promise<string> {
  const work = await mkdtemp(WORK_PREFIX);
  workDirs.push(work);
  const realDir = join(work, "real");
  const linkDir = join(work, "link");
  await mkdir(realDir);
  await symlink(realDir, linkDir, "dir");
  if (!(await lstat(linkDir)).isSymbolicLink() || (await realpath(linkDir)) === linkDir) {
    throw new Error(`未能建立符号链接临时目录：${linkDir}`);
  }
  return linkDir;
}

describe("符号链接临时目录下的进程内依赖检查（#495 回归防护）", () => {
  it("cruiseTempWorkspace 在符号链接临时目录下不误报包内/tools 相对导入，且仍拦下跨包违规", async () => {
    const linkedTmp = await createSymlinkedTempRoot();

    const clean = await cruiseTempWorkspace(
      {
        "apps/server/src/adapters/store.ts": "export const val = 1;\n",
        "apps/server/src/service/status.ts":
          'import { val } from "../adapters/store.ts";\nexport const status = val;\n',
        "tools/shared.ts": "export const shared = 1;\n",
        "tools/entry.ts":
          'import { shared } from "./shared.ts";\nexport const entry = shared;\n',
      },
      ["apps", "packages", "tools"],
      { tempRoot: linkedTmp },
    );
    expect(clean.exitCode, clean.errLongOutput).toBe(0);
    expect(clean.result.summary.violations).toEqual([]);

    const violation = await cruiseTempWorkspace(
      {
        "apps/board/src/index.ts":
          'import * as rt from "@orca-board/host-runtime";\nexport const leaked = rt;\n',
      },
      ["apps", "packages", "tools"],
      { tempRoot: linkedTmp },
    );
    expect(violation.exitCode).not.toBe(0);
    const rules = violation.result.summary.violations.map((v) => v.rule.name);
    expect(rules).toContain("board-no-host-runtime");
  });

  it("layout-acceptance.e2e-helper 在符号链接临时目录下跑 check:deps 不误报且仍拦下 testing/ 越界引用", async () => {
    const linkedTmp = await createSymlinkedTempRoot();
    const small = await createSmallLayoutRepo({
      prefix: join(linkedTmp, "orca-small-symlink-"),
      includeHostRuntime: false,
    });
    const fixturePath = "packages/host-runtime/src/testing/fake-env.ts";
    const testImporterPath = "packages/host-runtime/src/env/env.test.ts";
    const prodImporterPath = "packages/host-runtime/src/env/env-probe.ts";

    await writeFiles(small.repo, {
      [fixturePath]: 'export const FAKE_ENV = { ORCA_PORT: "1" };\n',
      [testImporterPath]: 'import { FAKE_ENV } from "../testing/fake-env.ts";\nexport const USED = FAKE_ENV;\n',
    });
    const allowed = await runSmallChecksInProcess(small, ["check:deps"]);
    expect(allowed.failed, allowed.output).toBe(false);

    await writeFiles(small.repo, {
      [prodImporterPath]: 'import { FAKE_ENV } from "../testing/fake-env.ts";\nexport const PROBE = FAKE_ENV;\n',
    });
    const blocked = await runSmallChecksInProcess(small, ["check:deps"]);
    expect(blocked.failed, blocked.output).toBe(true);
    expect(blocked.output).toContain(prodImporterPath);
  });
});
