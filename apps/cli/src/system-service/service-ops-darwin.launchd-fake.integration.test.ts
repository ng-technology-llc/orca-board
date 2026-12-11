import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import {
  DEFAULT_DARWIN_LABEL,
  parseLaunchdPlistEnvironment,
} from "@orca-board/host-runtime";
import { afterEach, expect, it, vi } from "vitest";
import { CLI_EXIT_CODES } from "../shared/exit-codes.ts";
import { buildFakeLaunchctl } from "../shared/owner-copy-sandbox.e2e-helper.ts";
import { createDefaultCliDeps, runOrcaCli } from "../runner.ts";
import { createDefaultServicePlatformAdapter } from "./service-platform.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempSandbox(): Promise<{
  readonly root: string;
  readonly home: string;
  readonly orcaHome: string;
  readonly fakeBin: string;
  readonly logFile: string;
  readonly stateDir: string;
  readonly serverEntry: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "orca-darwin-fake-"));
  tempDirs.push(root);
  const home = join(root, "home");
  const orcaHome = join(root, "iso");
  const fakeBin = join(root, "fakebin");
  const stateDir = join(root, "launchd-state");
  const serverEntry = join(root, "server.mjs");
  await mkdir(home, { recursive: true, mode: 0o700 });
  await mkdir(fakeBin, { recursive: true, mode: 0o700 });
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(serverEntry, "export {};\n", "utf8");
  return { root, home, orcaHome, fakeBin, logFile: join(root, "managers.log"), stateDir, serverEntry };
}

it("drives real installDarwinService and uninstallDarwinService against stateful fake launchctl on any POSIX host", async () => {
  const sb = await makeTempSandbox();
  const launchctlPath = join(sb.fakeBin, "launchctl");
  await writeFile(
    launchctlPath,
    buildFakeLaunchctl(sb.logFile, sb.stateDir, true),
    { encoding: "utf8", mode: 0o755 },
  );
  await chmod(launchctlPath, 0o755);

  const env: Record<string, string> = {
    HOME: sb.home,
    PATH: `${sb.fakeBin}${delimiter}${process.env["PATH"] ?? "/usr/bin:/bin"}`,
    ORCA_HOME: sb.orcaHome,
    ORCA_ISOLATED_RUN: "1",
    ORCA_SERVER_ENTRY: sb.serverEntry,
    HC_SESSION: "orca-verify-deadbeef",
    XDG_RUNTIME_DIR: join(sb.root, "run"),
    ORCA_LANG: "en",
  };
  vi.stubEnv("PATH", env["PATH"] ?? "");
  vi.stubEnv("ORCA_ISOLATED_RUN", "1");

  const adapter = createDefaultServicePlatformAdapter({ platform: "darwin" });
  const installDeps = createDefaultCliDeps({
    env,
    homeDir: sb.home,
    writeStdout: () => undefined,
    writeStderr: () => undefined,
    serviceAdapter: adapter,
  });
  await runOrcaCli(["service", "install", "--timeout-ms", "500"], installDeps);

  const launchAgentsDir = join(sb.home, "Library", "LaunchAgents");
  const plists = await readdir(launchAgentsDir);
  expect(plists).toHaveLength(1);
  const plistName = plists[0] ?? "";
  expect(plistName).toMatch(/^io\.orca-board\.s-[0-9a-f]{8}\.plist$/u);

  const plistText = await readFile(join(launchAgentsDir, plistName), "utf8");
  const plistEnv = parseLaunchdPlistEnvironment(plistText);
  expect(plistEnv["ORCA_ISOLATED_RUN"]).toBe("1");
  expect(plistEnv["ORCA_HOME"]).toBe(sb.orcaHome);
  expect(plistEnv["HC_SESSION"]).toBe("orca-verify-deadbeef");
  expect(plistEnv["XDG_RUNTIME_DIR"]).toBe(join(sb.root, "run"));
  expect(plistEnv["ORCA_SERVICE_MODE"]).toBe("1");

  const label = plistName.replace(/\.plist$/u, "");
  const uninstallDeps = createDefaultCliDeps({
    env,
    homeDir: sb.home,
    writeStdout: () => undefined,
    writeStderr: () => undefined,
    serviceAdapter: adapter,
  });
  expect(await runOrcaCli(["service", "uninstall"], uninstallDeps)).toBe(CLI_EXIT_CODES.OK);
  expect(await readdir(launchAgentsDir)).toEqual([]);

  const logLines = (await readFile(sb.logFile, "utf8")).trim().split("\n");
  expect(logLines.some((line) => line.startsWith("launchctl bootstrap ") && line.includes(plistName))).toBe(true);
  expect(logLines.some((line) => line.startsWith("launchctl bootout ") && line.includes(`/${label}`))).toBe(true);
  expect(logLines.some((line) => line.includes(DEFAULT_DARWIN_LABEL))).toBe(false);
});
