import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import {
  checkLayout,
  createDefaultSource,
  formatViolationReport,
} from "./check-layout.ts";

const execFileAsync = promisify(execFile);

const LAYOUT_WORKSPACE_PACKAGES = [
  ["apps/board", "@orca-board/board"],
  ["apps/cli", "@orca-board/cli"],
  ["apps/server", "@orca-board/server"],
  ["packages/charters", "@orca-board/charters"],
  ["packages/contract", "@orca-board/contract"],
  ["packages/host-runtime", "@orca-board/host-runtime"],
  ["packages/i18n", "@orca-board/i18n"],
  ["packages/leak-scan", "@orca-board/leak-scan"],
  ["packages/outbound-args", "@orca-board/outbound-args"],
] as const;

it("真实临时 git 仓库集成：越界文件被拦（先红），移回合规位置后通过", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "orca-layout-test-"));
  try {
    await execFileAsync("git", ["init", "-q"], { cwd: tempDir });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: tempDir });
    await execFileAsync("git", ["config", "user.name", "Test"], { cwd: tempDir });

    for (const [dir, pkgName] of LAYOUT_WORKSPACE_PACKAGES) {
      await mkdir(join(tempDir, dir, "src"), { recursive: true });
      await writeFile(
        join(tempDir, dir, "package.json"),
        JSON.stringify({ name: pkgName, private: true, exports: { ".": "./src/index.ts" } }),
      );
      await writeFile(join(tempDir, dir, "src", "index.ts"), "export {};\n");
    }

    await mkdir(join(tempDir, "src"), { recursive: true });
    await writeFile(join(tempDir, "src", "orphan.ts"), "export {};\n");
    await execFileAsync("git", ["add", "."], { cwd: tempDir });

    const redResult = await checkLayout(createDefaultSource(tempDir));
    expect(redResult.ok).toBe(false);
    expect(formatViolationReport(redResult.violations)).toContain("src/");

    await execFileAsync("git", ["rm", "-f", "-q", "src/orphan.ts"], { cwd: tempDir });
    const greenResult = await checkLayout(createDefaultSource(tempDir));
    expect(greenResult.ok).toBe(true);
    expect(greenResult.violations).toEqual([]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
