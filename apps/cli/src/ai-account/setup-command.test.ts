import { expect, it } from "vitest";
import { resolveCliConfig } from "../config.ts";
import { CLI_EXIT_CODES } from "../exit-codes.ts";
import { createDefaultServicePlatformAdapter } from "../service-platform.ts";
import {
  checkSetupTerminalGuard,
  executeSetupCommand,
  parseSetupCommandArgs,
} from "./setup-command.ts";

it("parses orca setup flags, blocks inside herdr terminal, and rejects non-linux platforms", async () => {
  expect(checkSetupTerminalGuard({ HC_TERMINAL_ID: "t1" })?.exitCode).toBe(CLI_EXIT_CODES.AUTH);

  const parsed = parseSetupCommandArgs([
    "--ai-user", "orca-ai",
    "--owner-user", "alice",
    "--machine-name", "ai-box",
    "--host-front-gate", "198.51.100.10:443",
    "--connect",
  ]);
  expect(parsed.ok && !parsed.help ? parsed.options.machineName : null).toBe("ai-box");
  expect(parsed.ok && !parsed.help ? parsed.options.connect : false).toBe(true);

  const cfg = await resolveCliConfig({
    env: { ORCA_HOME: "/tmp/orca-setup-darwin" },
    homeDir: "/tmp/h",
    readFileOutcome: () => Promise.resolve({ ok: false, kind: "not_found", code: "ENOENT" }),
  });
  expect(cfg.ok).toBe(true);
  if (!cfg.ok || !parsed.ok || parsed.help) return;

  const darwinRes = await executeSetupCommand({
    options: parsed.options,
    env: {},
    config: cfg.config,
    adapter: createDefaultServicePlatformAdapter({ platform: "darwin" }),
  });
  expect(darwinRes.ok).toBe(false);
  expect(!darwinRes.ok ? darwinRes.failure.exitCode : -1).toBe(CLI_EXIT_CODES.USAGE);
});

it("writes plaintext Linux setup, undo, and provision scripts without running sudo and connects via hc when requested", async () => {
  const written = new Map<string, { content: string; mode: number }>();
  const cmds: Array<{ bin: string; args: readonly string[] }> = [];
  const adapter = createDefaultServicePlatformAdapter({
    platform: "linux",
    writeFileAtomic: (filePath, content, mode) => {
      written.set(filePath, { content, mode });
      return Promise.resolve();
    },
    runCommand: (bin, args) => {
      cmds.push({ bin, args });
      return Promise.resolve({ exitCode: 0, stdout: "ok", stderr: "", timedOut: false, spawnErrorCode: null });
    },
  });
  const cfg = await resolveCliConfig({
    env: { ORCA_HOME: "/tmp/orca-setup-linux" },
    homeDir: "/tmp/h",
    readFileOutcome: () => Promise.resolve({ ok: false, kind: "not_found", code: "ENOENT" }),
  });
  const parsed = parseSetupCommandArgs(["--owner-user", "alice", "--output-dir", "/tmp/out-scripts", "--connect"]);
  expect(cfg.ok && parsed.ok && !parsed.help).toBe(true);
  if (!cfg.ok || !parsed.ok || parsed.help) return;

  const res = await executeSetupCommand({ options: parsed.options, env: {}, config: cfg.config, adapter });
  expect(res.ok).toBe(true);
  if (!res.ok) return;
  expect(res.output.connected).toBe(true);
  expect(written.get("/tmp/out-scripts/orca-ai-setup.sh")?.mode).toBe(0o700);
  expect(written.get("/tmp/out-scripts/orca-ai-undo.sh")?.mode).toBe(0o700);
  expect(written.get("/tmp/out-scripts/orca-ai-provision.sh")?.mode).toBe(0o700);
  expect(cmds).toHaveLength(1);
  expect(cmds[0]?.bin).toBe("hc");
  expect(cmds[0]?.args.slice(0, 4)).toEqual(["machine", "add", "--name", "orca-ai"]);
});
