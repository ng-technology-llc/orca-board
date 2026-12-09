import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createVitest } from "vitest/node";
import { checkVitestIsolationConfig } from "./test-runner-isolation-config.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FAKE_GLOBAL_SETUP = join(REPO_ROOT, "tools", "testing", "runner-isolation", "test-runner-isolation-global-setup.ts");
const FAKE_SETUP_FILE = join(REPO_ROOT, "tools", "testing", "runner-isolation", "test-runner-isolation-setup.ts");

describe("checkVitestIsolationConfig on real repository config", () => {
  it("passes when unit, integration, and e2e all inherit globalSetup and setupFiles", async () => {
    const vitest = await createVitest(
      { config: join(REPO_ROOT, "vitest.config.ts"), root: REPO_ROOT, watch: false, run: true },
      {},
      {},
    );
    try {
      const result = checkVitestIsolationConfig({
        repoRoot: REPO_ROOT,
        rootGlobalSetup: [vitest.config.globalSetup].flat(),
        projects: vitest.projects.map((project) => ({
          name: project.name,
          setupFiles: project.config.setupFiles,
        })),
      });
      expect(result).toEqual({ ok: true, violations: [] });
    } finally {
      await vitest.close();
    }
  });
});

describe("checkVitestIsolationConfig failure cases", () => {
  it("fails when a fourth project is added", () => {
    const result = checkVitestIsolationConfig({
      repoRoot: REPO_ROOT,
      rootGlobalSetup: [FAKE_GLOBAL_SETUP],
      projects: [
        { name: "unit", setupFiles: [FAKE_SETUP_FILE] },
        { name: "integration", setupFiles: [FAKE_SETUP_FILE] },
        { name: "e2e", setupFiles: [FAKE_SETUP_FILE] },
        { name: "smoke", setupFiles: [FAKE_SETUP_FILE] },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.violations.join("\n")).toMatch(/smoke/u);
  });

  it("fails when a project disables inheritance or drops setupFiles", () => {
    const result = checkVitestIsolationConfig({
      repoRoot: REPO_ROOT,
      rootGlobalSetup: [FAKE_GLOBAL_SETUP],
      projects: [
        { name: "unit", setupFiles: [FAKE_SETUP_FILE] },
        { name: "integration", setupFiles: [] },
        { name: "e2e", setupFiles: [FAKE_SETUP_FILE] },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.violations.join("\n")).toMatch(/integration/u);
  });

  it("fails when root globalSetup is missing", () => {
    const result = checkVitestIsolationConfig({
      repoRoot: REPO_ROOT,
      rootGlobalSetup: [],
      projects: [
        { name: "unit", setupFiles: [FAKE_SETUP_FILE] },
        { name: "integration", setupFiles: [FAKE_SETUP_FILE] },
        { name: "e2e", setupFiles: [FAKE_SETUP_FILE] },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.violations.join("\n")).toMatch(/globalSetup/u);
  });
});
