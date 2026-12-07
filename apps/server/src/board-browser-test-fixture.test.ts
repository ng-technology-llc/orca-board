import { expect, it } from "vitest";
import { resolveBoardBrowserExecutable } from "./board-browser-test-fixture.ts";

function makeMemoryFs(files: readonly string[], dirs: Readonly<Record<string, readonly string[]>> = {}) {
  const fileSet = new Set(files);
  return {
    existsSync: (target: string): boolean => fileSet.has(target) || target in dirs,
    readdirSync: (target: string): readonly string[] => dirs[target] ?? [],
  };
}

it("prefers exact pinned Playwright revision over lexicographically larger or other cached revisions", () => {
  const cacheDir = "/home/dev/.cache/ms-playwright";
  const pinnedShell = `${cacheDir}/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;
  const olderLexLarger = `${cacheDir}/chromium_headless_shell-999/chrome-headless-shell-linux64/chrome-headless-shell`;
  const newerOther = `${cacheDir}/chromium_headless_shell-1300/chrome-headless-shell-linux64/chrome-headless-shell`;
  const fs = makeMemoryFs(
    [pinnedShell, olderLexLarger, newerOther, "/usr/bin/google-chrome"],
    {
      [cacheDir]: [
        "chromium_headless_shell-999",
        "chromium_headless_shell-1255",
        "chromium_headless_shell-1300",
      ],
    },
  );
  const resolved = resolveBoardBrowserExecutable({
    platform: "linux",
    arch: "x64",
    homeDir: "/home/dev",
    env: {},
    bundledExecutablePath: `${cacheDir}/chromium-1255/chrome-linux64/chrome`,
    ...fs,
  });
  expect(resolved).toBe(pinnedShell);
});

it("sorts fallback cached revisions numerically (1255 > 999 and 10000 > 9999)", () => {
  const cacheDir = "/home/dev/.cache/ms-playwright";
  const rev999 = `${cacheDir}/chromium_headless_shell-999/chrome-headless-shell-linux64/chrome-headless-shell`;
  const rev9999 = `${cacheDir}/chromium_headless_shell-9999/chrome-headless-shell-linux64/chrome-headless-shell`;
  const rev10000 = `${cacheDir}/chromium_headless_shell-10000/chrome-headless-shell-linux64/chrome-headless-shell`;
  const fs = makeMemoryFs([rev999, rev9999, rev10000], {
    [cacheDir]: [
      "chromium_headless_shell-999",
      "chromium_headless_shell-9999",
      "chromium_headless_shell-10000",
    ],
  });
  const resolved = resolveBoardBrowserExecutable({
    platform: "linux",
    arch: "x64",
    homeDir: "/home/dev",
    env: { CI: "true", GITHUB_ACTIONS: "true" },
    bundledExecutablePath: `${cacheDir}/chromium-1255/chrome-linux64/chrome`,
    ...fs,
  });
  expect(resolved).toBe(rev10000);
});

it("fails loudly on GitHub Actions CI instead of silently falling back to /usr/bin/google-chrome", () => {
  const cacheDir = "/home/runner/.cache/ms-playwright";
  const fs = makeMemoryFs(["/usr/bin/google-chrome"], { [cacheDir]: [] });
  expect(() =>
    resolveBoardBrowserExecutable({
      platform: "linux",
      arch: "x64",
      homeDir: "/home/runner",
      env: { CI: "true", GITHUB_ACTIONS: "true", GITHUB_RUN_ID: "47811794288" },
      bundledExecutablePath: `${cacheDir}/chromium-1255/chrome-linux64/chrome`,
      ...fs,
    }),
  ).toThrow(/chromium_headless_shell-1255.*install-chromium-headless-shell\.sh/u);
});

it("resolves macOS ~/Library/Caches, PLAYWRIGHT_BROWSERS_PATH, and /Applications fallback", () => {
  const macCache = "/Users/dev/Library/Caches/ms-playwright";
  const macArmShell = `${macCache}/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
  const fsMac = makeMemoryFs([macArmShell], { [macCache]: ["chromium_headless_shell-1255"] });
  expect(
    resolveBoardBrowserExecutable({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: {},
      bundledExecutablePath: `${macCache}/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      ...fsMac,
    }),
  ).toBe(macArmShell);

  const customCache = "/opt/pw-browsers";
  const customShell = `${customCache}/chromium_headless_shell-1255/chrome-headless-shell-mac-x64/chrome-headless-shell`;
  const fsCustom = makeMemoryFs([customShell], { [customCache]: ["chromium_headless_shell-1255"] });
  expect(
    resolveBoardBrowserExecutable({
      platform: "darwin",
      arch: "x64",
      homeDir: "/Users/dev",
      env: { PLAYWRIGHT_BROWSERS_PATH: customCache },
      bundledExecutablePath: `${customCache}/chromium-1255/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      ...fsCustom,
    }),
  ).toBe(customShell);

  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  expect(
    resolveBoardBrowserExecutable({
      platform: "darwin",
      arch: "arm64",
      homeDir: "/Users/dev",
      env: {},
      bundledExecutablePath: `${macCache}/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      ...makeMemoryFs([macChrome]),
    }),
  ).toBe(macChrome);
});

it("resolves Linux arm64 with XDG_CACHE_HOME and gives actionable remediation when missing", () => {
  const xdgCache = "/tmp/xdg-cache/ms-playwright";
  const armShell = `${xdgCache}/chromium_headless_shell-1255/chrome-headless-shell-linux-arm64/chrome-headless-shell`;
  expect(
    resolveBoardBrowserExecutable({
      platform: "linux",
      arch: "arm64",
      homeDir: "/home/dev",
      env: { XDG_CACHE_HOME: "/tmp/xdg-cache" },
      bundledExecutablePath: `${xdgCache}/chromium-1255/chrome-linux-arm64/chrome`,
      ...makeMemoryFs([armShell], { [xdgCache]: ["chromium_headless_shell-1255"] }),
    }),
  ).toBe(armShell);

  const armChrome = `${xdgCache}/chromium-1248/chrome-linux-arm64/chrome`;
  expect(
    resolveBoardBrowserExecutable({
      platform: "linux",
      arch: "arm64",
      homeDir: "/home/dev",
      env: { XDG_CACHE_HOME: "/tmp/xdg-cache" },
      bundledExecutablePath: `${xdgCache}/chromium-1255/chrome-linux-arm64/chrome`,
      ...makeMemoryFs([armChrome], { [xdgCache]: ["chromium-1248"] }),
    }),
  ).toBe(armChrome);

  expect(() =>
    resolveBoardBrowserExecutable({
      platform: "linux",
      arch: "arm64",
      homeDir: "/home/dev",
      env: { XDG_CACHE_HOME: "/tmp/xdg-cache" },
      bundledExecutablePath: `${xdgCache}/chromium-1255/chrome-linux-arm64/chrome`,
      ...makeMemoryFs([]),
    }),
  ).toThrow(/install-chromium-headless-shell\.sh[\s\S]*ORCA_PLAYWRIGHT_EXECUTABLE_PATH/u);

  expect(() =>
    resolveBoardBrowserExecutable({
      platform: "linux",
      arch: "x64",
      homeDir: "/home/dev",
      env: { ORCA_PLAYWRIGHT_EXECUTABLE_PATH: "/nonexistent/chrome" },
      bundledExecutablePath: `${xdgCache}/chromium-1255/chrome-linux64/chrome`,
      ...makeMemoryFs([]),
    }),
  ).toThrow(/ORCA_PLAYWRIGHT_EXECUTABLE_PATH/u);
});
