import {
  parseLaunchctlPrintOutput,
  probeServerHealth,
  waitForServiceReady,
} from "./service-platform.ts";
import { renderLaunchdPlist } from "./service-spec.ts";
import {
  buildMutationOutput,
  buildNotReadyError,
  formatManagerCommandError,
  type ServiceMutationOutput,
  type ServiceOpContext,
  type ServiceOpError,
  type ServiceOpResult,
  type ServiceStatusOutput,
} from "./service-types.ts";

const LAUNCHCTL_TIMEOUT_MS = 10_000;
const BOOTOUT_SETTLE_MS = 3_000;

interface ResolvedLaunchdDomain {
  readonly domain: string;
  readonly fallbackToUserDomain: boolean;
}

async function resolveLaunchdDomain(
  ctx: ServiceOpContext,
): Promise<{ readonly ok: true; readonly resolved: ResolvedLaunchdDomain } | ServiceOpError> {
  const uid = ctx.adapter.getUid();
  if (uid === null) {
    return {
      ok: false,
      errorKind: "manager_unavailable",
      command: "launchctl",
      detail: "unable to determine numeric account uid",
      exitCode: null,
    };
  }
  const desktopDomain = "gui/uid".replace("uid", String(uid));
  const guiProbe = await ctx.adapter.runCommand("launchctl", ["print", desktopDomain], LAUNCHCTL_TIMEOUT_MS);
  if (guiProbe.spawnErrorCode === "ENOENT") {
    return formatManagerCommandError(`launchctl print ${desktopDomain}`, guiProbe, "launchctl not found");
  }
  if (guiProbe.exitCode === 0) {
    return { ok: true, resolved: { domain: desktopDomain, fallbackToUserDomain: false } };
  }
  const userDomain = `user/${String(uid)}`;
  const userProbe = await ctx.adapter.runCommand("launchctl", ["print", userDomain], LAUNCHCTL_TIMEOUT_MS);
  if (userProbe.exitCode === 0) {
    return { ok: true, resolved: { domain: userDomain, fallbackToUserDomain: true } };
  }
  return formatManagerCommandError(`launchctl print ${desktopDomain}`, guiProbe, "launchctl not found");
}

function buildDarwinHints(fallbackToUserDomain: boolean): readonly string[] {
  return fallbackToUserDomain ? ["launchd-user-domain-fallback"] : [];
}

async function waitUntilUnloaded(ctx: ServiceOpContext, target: string): Promise<void> {
  const deadline = ctx.adapter.nowMs() + BOOTOUT_SETTLE_MS;
  for (;;) {
    const check = await ctx.adapter.runCommand("launchctl", ["print", target], LAUNCHCTL_TIMEOUT_MS);
    if (check.exitCode !== 0 || ctx.adapter.nowMs() >= deadline) {
      return;
    }
    await ctx.adapter.sleep(100);
  }
}

async function bootoutIfLoaded(
  ctx: ServiceOpContext,
  target: string,
): Promise<{ readonly ok: true; readonly previousPid: number | null } | ServiceOpError> {
  const existing = await ctx.adapter.runCommand("launchctl", ["print", target], LAUNCHCTL_TIMEOUT_MS);
  if (existing.exitCode !== 0) {
    return { ok: true, previousPid: null };
  }
  const previousPid = (await probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl)).pid;
  const bootout = await ctx.adapter.runCommand("launchctl", ["bootout", target], LAUNCHCTL_TIMEOUT_MS);
  if (bootout.exitCode !== 0) {
    return formatManagerCommandError(`launchctl bootout ${target}`, bootout, "launchctl not found");
  }
  await waitUntilUnloaded(ctx, target);
  return { ok: true, previousPid };
}

export async function installDarwinService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceMutationOutput>> {
  const domainRes = await resolveLaunchdDomain(ctx);
  if (!domainRes.ok) return domainRes;
  const { domain, fallbackToUserDomain } = domainRes.resolved;
  const target = `${domain}/${ctx.spec.identity.darwinLabel}`;

  const unloaded = await bootoutIfLoaded(ctx, target);
  if (!unloaded.ok) return unloaded;

  await ctx.adapter.writeFileAtomic(ctx.spec.paths.serviceFile, renderLaunchdPlist(ctx.spec), 0o600);
  const bootstrap = await ctx.adapter.runCommand(
    "launchctl",
    ["bootstrap", domain, ctx.spec.paths.serviceFile],
    LAUNCHCTL_TIMEOUT_MS,
  );
  if (bootstrap.exitCode !== 0) {
    return formatManagerCommandError(
      `launchctl bootstrap ${domain} ${ctx.spec.paths.serviceFile}`,
      bootstrap,
      "launchctl not found",
    );
  }
  const ready = await waitForServiceReady({
    baseUrl: ctx.baseUrl,
    adapter: ctx.adapter,
    timeoutMs: ctx.timeoutMs,
    previousPid: unloaded.previousPid,
  });
  if (!ready.ok) {
    return buildNotReadyError(`launchctl bootstrap ${domain} ${ctx.spec.paths.serviceFile}`, ctx.timeoutMs, false);
  }
  return {
    ok: true,
    data: buildMutationOutput({
      action: "install",
      ctx,
      manager: "launchd",
      domain,
      installed: true,
      previousPid: unloaded.previousPid,
      health: ready,
      lingerEnabled: null,
      hints: buildDarwinHints(fallbackToUserDomain),
    }),
  };
}

export async function uninstallDarwinService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceMutationOutput>> {
  const domainRes = await resolveLaunchdDomain(ctx);
  if (!domainRes.ok) return domainRes;
  const { domain, fallbackToUserDomain } = domainRes.resolved;
  const target = `${domain}/${ctx.spec.identity.darwinLabel}`;
  const before = await probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl);
  const unloaded = await bootoutIfLoaded(ctx, target);
  if (!unloaded.ok) return unloaded;
  await ctx.adapter.removeFileIfExists(ctx.spec.paths.serviceFile);
  return {
    ok: true,
    data: buildMutationOutput({
      action: "uninstall",
      ctx,
      manager: "launchd",
      domain,
      installed: false,
      previousPid: before.pid,
      health: null,
      lingerEnabled: null,
      hints: buildDarwinHints(fallbackToUserDomain),
    }),
  };
}

export async function statusDarwinService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceStatusOutput>> {
  const domainRes = await resolveLaunchdDomain(ctx);
  if (!domainRes.ok) return domainRes;
  const { domain, fallbackToUserDomain } = domainRes.resolved;
  const target = `${domain}/${ctx.spec.identity.darwinLabel}`;
  const installed = await ctx.adapter.fileExists(ctx.spec.paths.serviceFile);
  const [printed, health] = await Promise.all([
    ctx.adapter.runCommand("launchctl", ["print", target], LAUNCHCTL_TIMEOUT_MS),
    probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl),
  ]);
  const parsed =
    printed.exitCode === 0
      ? parseLaunchctlPrintOutput(printed.stdout)
      : { state: "not-loaded", pid: null, lastExitCode: null };
  return {
    ok: true,
    data: {
      platform: "darwin",
      manager: "launchd",
      serviceName: ctx.spec.identity.serviceName,
      serviceFile: ctx.spec.paths.serviceFile,
      envFile: null,
      domain,
      logDir: ctx.logDir,
      port: ctx.port,
      installed,
      enabled: installed && printed.exitCode === 0,
      running: printed.exitCode === 0 && (parsed.state === "running" || parsed.pid !== null),
      healthy: health.ok && !health.shuttingDown,
      managerState: parsed.state,
      pid: health.pid ?? parsed.pid,
      startedAt: health.startedAt,
      contractVersion: health.contractVersion,
      lingerEnabled: null,
      hints: buildDarwinHints(fallbackToUserDomain),
    },
  };
}

export async function restartDarwinService(
  ctx: ServiceOpContext,
): Promise<ServiceOpResult<ServiceMutationOutput>> {
  if (!(await ctx.adapter.fileExists(ctx.spec.paths.serviceFile))) {
    return {
      ok: false,
      errorKind: "not_installed",
      command: "orca service restart",
      detail: `service plist not found at ${ctx.spec.paths.serviceFile}`,
      exitCode: null,
    };
  }
  const domainRes = await resolveLaunchdDomain(ctx);
  if (!domainRes.ok) return domainRes;
  const { domain, fallbackToUserDomain } = domainRes.resolved;
  const target = `${domain}/${ctx.spec.identity.darwinLabel}`;
  const previousPid = (await probeServerHealth(ctx.baseUrl, ctx.adapter.fetchImpl)).pid;
  const loaded = (await ctx.adapter.runCommand("launchctl", ["print", target], LAUNCHCTL_TIMEOUT_MS)).exitCode === 0;
  const args = loaded
    ? ["kickstart", "-k", target]
    : ["bootstrap", domain, ctx.spec.paths.serviceFile];
  const cmdDesc = `launchctl ${args.join(" ")}`;
  const res = await ctx.adapter.runCommand("launchctl", args, LAUNCHCTL_TIMEOUT_MS);
  if (res.exitCode !== 0) {
    return formatManagerCommandError(cmdDesc, res, "launchctl not found");
  }
  const ready = await waitForServiceReady({
    baseUrl: ctx.baseUrl,
    adapter: ctx.adapter,
    timeoutMs: ctx.timeoutMs,
    previousPid,
  });
  if (!ready.ok) {
    return buildNotReadyError(cmdDesc, ctx.timeoutMs, true);
  }
  return {
    ok: true,
    data: buildMutationOutput({
      action: "restart",
      ctx,
      manager: "launchd",
      domain,
      installed: true,
      previousPid,
      health: ready,
      lingerEnabled: null,
      hints: buildDarwinHints(fallbackToUserDomain),
    }),
  };
}
