import {
  parseLingerOutput,
  parseSystemctlShowOutput,
  probeServerHealth,
  waitForServiceReady,
  type CommandExecResult,
} from "./service-platform.ts";
import { renderSystemdEnvFile, renderSystemdUnit } from "./service-spec.ts";
import {
  buildMutationOutput,
  buildNotReadyError,
  formatManagerCommandError,
  type ServiceMutationOutput,
  type ServiceOpContext,
  type ServiceOpResult,
  type ServiceStatusOutput,
} from "./service-types.ts";

const SYSTEMCTL_TIMEOUT_MS = 10_000;
const LOGINCTL_TIMEOUT_MS = 2_000;

async function runSystemctl(
  ctx: ServiceOpContext,
  args: readonly string[],
): Promise<CommandExecResult> {
  return ctx.adapter.runCommand("systemctl", ["--user", ...args], SYSTEMCTL_TIMEOUT_MS);
}

async function checkLinuxLinger(ctx: ServiceOpContext): Promise<boolean | null> {
  const uid = ctx.adapter.getUid();
  const args =
    uid !== null
      ? ["show-user", String(uid), "-p", "Linger"]
      : ["show-user", "-p", "Linger"];
  const res = await ctx.adapter.runCommand("loginctl", args, LOGINCTL_TIMEOUT_MS);
  if (res.exitCode !== 0 || res.timedOut || res.spawnErrorCode !== null) {
    return null;
  }
  return parseLingerOutput(res.stdout);
}

function buildLingerHints(lingerEnabled: boolean | null): readonly string[] {
  return lingerEnabled === false ? ["loginctl enable-linger"] : [];
}

function isBenignSystemctlDisableError(res: CommandExecResult): boolean {
  const combined = `${res.stderr}\n${res.stdout}`.toLowerCase();
  return (
    combined.includes("not loaded") ||
    combined.includes("does not exist") ||
    combined.includes("no such file") ||
    combined.includes("not found")
  );
}

async function writeLinuxUnitFiles(ctx: ServiceOpContext): Promise<void> {
  if (ctx.spec.paths.envFile !== null) {
    await ctx.adapter.writeFileAtomic(
      ctx.spec.paths.envFile,
      renderSystemdEnvFile(ctx.spec.environment),
      0o600,
    );
  }
  await ctx.adapter.writeFileAtomic(
    ctx.spec.paths.serviceFile,
    renderSystemdUnit(ctx.spec),
    0o644,
  );
}

export async function installLinuxService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceMutationOutput>> {
  const unit = ctx.spec.identity.systemdUnit;
  await writeLinuxUnitFiles(ctx);

  const reload = await runSystemctl(ctx, ["daemon-reload"]);
  if (reload.exitCode !== 0) {
    return formatManagerCommandError("systemctl --user daemon-reload", reload, "systemctl not found");
  }
  const enable = await runSystemctl(ctx, ["enable", unit]);
  if (enable.exitCode !== 0) {
    return formatManagerCommandError(`systemctl --user enable ${unit}`, enable, "systemctl not found");
  }

  const wasActive = (await runSystemctl(ctx, ["is-active", unit])).exitCode === 0;
  const previousPid = wasActive
    ? (await probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl)).pid
    : null;
  const startVerb = wasActive ? "restart" : "start";
  const started = await runSystemctl(ctx, [startVerb, unit]);
  if (started.exitCode !== 0) {
    return formatManagerCommandError(`systemctl --user ${startVerb} ${unit}`, started, "systemctl not found");
  }

  const ready = await waitForServiceReady({
    baseUrl: ctx.baseUrl,
    adapter: ctx.adapter,
    timeoutMs: ctx.timeoutMs,
    previousPid,
  });
  if (!ready.ok) {
    return buildNotReadyError(`systemctl --user ${startVerb} ${unit}`, ctx.timeoutMs, false);
  }
  const lingerEnabled = await checkLinuxLinger(ctx);
  return {
    ok: true,
    data: buildMutationOutput({
      action: "install",
      ctx,
      manager: "systemd-user",
      domain: null,
      installed: true,
      previousPid,
      health: ready,
      lingerEnabled,
      hints: buildLingerHints(lingerEnabled),
    }),
  };
}

export async function uninstallLinuxService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceMutationOutput>> {
  const unit = ctx.spec.identity.systemdUnit;
  const before = await probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl);
  const disable = await runSystemctl(ctx, ["disable", "--now", unit]);
  if (disable.exitCode !== 0 && !isBenignSystemctlDisableError(disable)) {
    return formatManagerCommandError(`systemctl --user disable --now ${unit}`, disable, "systemctl not found");
  }
  await ctx.adapter.removeFileIfExists(ctx.spec.paths.serviceFile);
  if (ctx.spec.paths.envFile !== null) {
    await ctx.adapter.removeFileIfExists(ctx.spec.paths.envFile);
  }
  const reload = await runSystemctl(ctx, ["daemon-reload"]);
  if (reload.exitCode !== 0) {
    return formatManagerCommandError("systemctl --user daemon-reload", reload, "systemctl not found");
  }
  await runSystemctl(ctx, ["reset-failed", unit]);
  return {
    ok: true,
    data: buildMutationOutput({
      action: "uninstall",
      ctx,
      manager: "systemd-user",
      domain: null,
      installed: false,
      previousPid: before.pid,
      health: null,
      lingerEnabled: null,
      hints: [],
    }),
  };
}

export async function statusLinuxService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceStatusOutput>> {
  const unit = ctx.spec.identity.systemdUnit;
  const installed = await ctx.adapter.fileExists(ctx.spec.paths.serviceFile);
  const show = await runSystemctl(ctx, [
    "show",
    unit,
    "--property=LoadState,ActiveState,SubState,UnitFileState,MainPID,ExecMainStatus",
  ]);
  if (show.spawnErrorCode === "ENOENT") {
    return formatManagerCommandError(`systemctl --user show ${unit}`, show, "systemctl not found");
  }
  const parsed =
    show.exitCode === 0
      ? parseSystemctlShowOutput(show.stdout)
      : { loadState: "not-found", activeState: "inactive", subState: "dead", unitFileState: "disabled", mainPid: null, execMainStatus: null };
  const [health, lingerEnabled] = await Promise.all([
    probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl),
    checkLinuxLinger(ctx),
  ]);
  return {
    ok: true,
    data: {
      platform: "linux",
      manager: "systemd-user",
      serviceName: ctx.spec.identity.serviceName,
      serviceFile: ctx.spec.paths.serviceFile,
      envFile: ctx.spec.paths.envFile,
      domain: null,
      logDir: ctx.logDir,
      port: ctx.port,
      installed,
      enabled: parsed.unitFileState === "enabled",
      running: parsed.activeState === "active",
      healthy: health.ok && !health.shuttingDown,
      managerState: `${parsed.activeState}/${parsed.subState}`,
      pid: health.pid ?? parsed.mainPid,
      startedAt: health.startedAt,
      contractVersion: health.contractVersion,
      lingerEnabled,
      hints: buildLingerHints(lingerEnabled),
    },
  };
}

export async function restartLinuxService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceMutationOutput>> {
  if (!(await ctx.adapter.fileExists(ctx.spec.paths.serviceFile))) {
    return {
      ok: false,
      errorKind: "not_installed",
      command: "orca service restart",
      detail: `service unit not found at ${ctx.spec.paths.serviceFile}`,
      exitCode: null,
    };
  }
  const unit = ctx.spec.identity.systemdUnit;
  const previousPid = (await probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl)).pid;
  const restarted = await runSystemctl(ctx, ["restart", unit]);
  if (restarted.exitCode !== 0) {
    return formatManagerCommandError(`systemctl --user restart ${unit}`, restarted, "systemctl not found");
  }
  const ready = await waitForServiceReady({
    baseUrl: ctx.baseUrl,
    adapter: ctx.adapter,
    timeoutMs: ctx.timeoutMs,
    previousPid,
  });
  if (!ready.ok) {
    return buildNotReadyError(`systemctl --user restart ${unit}`, ctx.timeoutMs, true);
  }
  const lingerEnabled = await checkLinuxLinger(ctx);
  return {
    ok: true,
    data: buildMutationOutput({
      action: "restart",
      ctx,
      manager: "systemd-user",
      domain: null,
      installed: true,
      previousPid,
      health: ready,
      lingerEnabled,
      hints: buildLingerHints(lingerEnabled),
    }),
  };
}
