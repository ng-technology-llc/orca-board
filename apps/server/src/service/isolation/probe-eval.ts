import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  CapabilityNameSchema,
  type CapabilityName,
  type IsolationCheckItem,
  type IsolationCheckName,
  type IsolationStatusOutput,
  type MachineCode,
} from "@orca-board/contract";
import {
  OWNER_CREDENTIAL_FILE_NAME,
  resolveAccountConfigDir,
  resolveRuntimePaths,
} from "@orca-board/host-runtime";
import type { OwnerSideTcpProbeFn } from "../../adapters/process-tree.ts";
import type { CreateIsolationServiceOptions, LoopbackProbeServerHandle } from "./isolation-types.ts";
import {
  collectHostPrivateProbeTargets,
  discoverOwnerAndX11AbstractSockets,
} from "./owner-host-inspector.ts";
import type { RemoteIsolationProbeSpec } from "./probe-script.ts";

const REQUIRED_PASS_CHECKS: readonly IsolationCheckName[] = [
  "owner_home_inaccessible",
  "owner_github_credentials_inaccessible",
  "owner_private_words_inaccessible",
  "owner_herdr_socket_inaccessible",
  "owner_ssh_agent_inaccessible",
  "backend_proc_env_inaccessible",
  "sudo_denied",
  "owner_loopback_port_blocked",
  "lan_and_private_network_blocked",
  "abstract_unix_sockets_safe",
  "public_tmp_hygiene",
  "ai_account_no_write_credentials",
];

function findFirstFailedCheck(
  checks: readonly IsolationCheckItem[],
): CapabilityName | null {
  const byName = new Map<IsolationCheckName, IsolationCheckItem>();
  for (const item of checks) byName.set(item.name, item);
  for (const required of REQUIRED_PASS_CHECKS) {
    const found = byName.get(required);
    if (found === undefined || found.status !== "pass") {
      return CapabilityNameSchema.parse(required);
    }
  }
  return null;
}

function resolveOwnerHerdrRuntimePath(
  env: Readonly<Record<string, string | undefined>>,
  ownerUid: number | null,
): string | null {
  const xdg = env["XDG_RUNTIME_DIR"]?.trim();
  if (xdg !== undefined && xdg.length > 0) return join(xdg, "herdr-core");
  return ownerUid !== null ? `/run/user/${String(ownerUid)}/herdr-core` : null;
}

export function buildIsolationProbeSpec(
  options: CreateIsolationServiceOptions,
  probeServer: LoopbackProbeServerHandle | null,
  isRemoteHost = false,
): RemoteIsolationProbeSpec {
  const env = options.env ?? process.env;
  const ownerUid =
    options.hostInspectorDeps?.getOwnerUid !== undefined
      ? options.hostInspectorDeps.getOwnerUid()
      : typeof process.getuid === "function"
        ? process.getuid()
        : null;
  const sshSock = env["SSH_AUTH_SOCK"]?.trim();
  const ownerTokenPath =
    options.ownerCredentialPath ??
    resolveRuntimePaths({ env, homeDir: options.homeDir }).credentialsFile;
  const accountOwnerCredentialPath = join(
    resolveAccountConfigDir({ env, homeDir: options.homeDir }),
    OWNER_CREDENTIAL_FILE_NAME,
  );
  const abstractScan = discoverOwnerAndX11AbstractSockets(options.hostInspectorDeps);
  const ipv6Available = probeServer?.ipv6Available ?? true;
  const privateProbeTargets =
    probeServer?.lanTargets !== undefined
      ? [{ host: "169.254.169.254", port: 80 }, ...probeServer.lanTargets]
      : collectHostPrivateProbeTargets(
          options.getBackendPort(),
          options.hostInspectorDeps,
          probeServer?.port ?? null,
        );
  return {
    ownerHome: options.homeDir,
    ownerUid,
    ownerTokenPath,
    ownerTokenMustDeny: existsSync(ownerTokenPath),
    ownerGithubCredPaths: [
      accountOwnerCredentialPath,
      join(options.homeDir, ".config", "gh", "hosts.yml"),
      join(options.homeDir, ".ssh", "id_ed25519"),
      join(options.homeDir, ".ssh", "id_rsa"),
    ],
    ownerPrivateWordsPath: options.privateGitleaksConfigPath,
    ownerHerdrRuntimePath: resolveOwnerHerdrRuntimePath(env, ownerUid),
    ownerSshAuthSock: sshSock !== undefined && sshSock.length > 0 ? sshSock : null,
    backendPid: options.backendPid ?? process.pid,
    isRemoteHost,
    ownerLoopbackPort: probeServer?.port ?? null,
    ownerLoopbackIpv6Port: probeServer?.ipv6Port ?? null,
    ownerLoopbackIpv6Available: ipv6Available,
    privateProbeTargets,
    abstractSocketsScanOk: abstractScan.ok,
    ...(abstractScan.ok ? {} : { abstractSocketsScanError: abstractScan.code }),
    abstractSockets: abstractScan.ok ? abstractScan.sockets : [],
  };
}

export function applyOwnerSideFirewallOverrides(
  checks: readonly IsolationCheckItem[],
  probeServer: LoopbackProbeServerHandle | null,
): readonly IsolationCheckItem[] {
  const loopbackReached = probeServer?.hasReceivedLoopbackConnection?.() === true;
  const lanReached = probeServer?.hasReceivedLanConnection?.() === true;
  if (!loopbackReached && !lanReached) return checks;
  const byName = new Map<IsolationCheckName, IsolationCheckItem>();
  for (const item of checks) byName.set(item.name, item);
  if (loopbackReached) {
    byName.set("owner_loopback_port_blocked", {
      name: "owner_loopback_port_blocked",
      status: "fail",
      code: "owner_probe_port_reached",
    });
  }
  if (lanReached) {
    byName.set("lan_and_private_network_blocked", {
      name: "lan_and_private_network_blocked",
      status: "fail",
      code: "owner_lan_probe_reached",
    });
  }
  return [...byName.values()];
}

const OWNER_TCP_PROBE_TIMEOUT_MS = 1500;

async function probeTargetsFromOwnerSide(params: {
  readonly runProbe: OwnerSideTcpProbeFn;
  readonly aiUser: string;
  readonly targets: readonly { readonly host: string; readonly port: number }[];
  readonly env?: Readonly<Record<string, string | undefined>>;
}): Promise<{ readonly blocked: boolean; readonly code: string }> {
  const results = await Promise.all(
    params.targets.map((target) =>
      params.runProbe({
        aiUser: params.aiUser,
        host: target.host,
        port: target.port,
        timeoutMs: OWNER_TCP_PROBE_TIMEOUT_MS,
        ...(params.env !== undefined ? { env: params.env } : {}),
      }),
    ),
  );
  const failed = results.find((res) => !res.blocked);
  return failed === undefined
    ? { blocked: true, code: "blocked" }
    : { blocked: false, code: failed.code };
}

async function evaluateOwnerLoopbackCheck(params: {
  readonly probeServer: LoopbackProbeServerHandle | null;
  readonly aiUser: string | null;
  readonly runOwnerSideTcpProbe: OwnerSideTcpProbeFn;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): Promise<IsolationCheckItem> {
  if (params.probeServer === null) {
    return { name: "owner_loopback_port_blocked", status: "fail", code: "owner_probe_server_unavailable" };
  }
  if (params.aiUser === null) {
    return { name: "owner_loopback_port_blocked", status: "fail", code: "owner_probe_ai_user_unknown" };
  }
  const targets: { readonly host: string; readonly port: number }[] = [
    { host: params.probeServer.host, port: params.probeServer.port },
  ];
  if (
    params.probeServer.ipv6Available !== false &&
    params.probeServer.ipv6Port !== null &&
    params.probeServer.ipv6Port !== undefined
  ) {
    targets.push({ host: "::1", port: params.probeServer.ipv6Port });
  }
  const probeOutcome = await probeTargetsFromOwnerSide({
    runProbe: params.runOwnerSideTcpProbe,
    aiUser: params.aiUser,
    targets,
    ...(params.env !== undefined ? { env: params.env } : {}),
  });
  if (params.probeServer.hasReceivedLoopbackConnection?.() === true) {
    return { name: "owner_loopback_port_blocked", status: "fail", code: "owner_probe_port_reached" };
  }
  return {
    name: "owner_loopback_port_blocked",
    status: probeOutcome.blocked ? "pass" : "fail",
    code: probeOutcome.code,
  };
}

async function evaluateOwnerLanCheck(params: {
  readonly probeServer: LoopbackProbeServerHandle | null;
  readonly privateProbeTargets: readonly { readonly host: string; readonly port: number }[];
  readonly aiUser: string | null;
  readonly runOwnerSideTcpProbe: OwnerSideTcpProbeFn;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): Promise<IsolationCheckItem> {
  if (params.aiUser === null) {
    return { name: "lan_and_private_network_blocked", status: "fail", code: "owner_probe_ai_user_unknown" };
  }
  if (params.privateProbeTargets.length === 0) {
    return { name: "lan_and_private_network_blocked", status: "fail", code: "private_probe_targets_empty" };
  }
  const probeOutcome = await probeTargetsFromOwnerSide({
    runProbe: params.runOwnerSideTcpProbe,
    aiUser: params.aiUser,
    targets: params.privateProbeTargets,
    ...(params.env !== undefined ? { env: params.env } : {}),
  });
  if (params.probeServer?.hasReceivedLanConnection?.() === true) {
    return { name: "lan_and_private_network_blocked", status: "fail", code: "owner_lan_probe_reached" };
  }
  return {
    name: "lan_and_private_network_blocked",
    status: probeOutcome.blocked ? "pass" : "fail",
    code: probeOutcome.code,
  };
}

/**
 * Evaluates both firewall checks for a local AI account exclusively on the
 * owner side (owner-initiated `sudo -n -u <aiUser>` `/bin/bash` `/dev/tcp`
 * probes plus owner listener connection counters), discarding any AI-reported
 * statuses for those two items.
 */
export async function evaluateOwnerSideFirewallChecks(params: {
  readonly checks: readonly IsolationCheckItem[];
  readonly probeServer: LoopbackProbeServerHandle | null;
  readonly privateProbeTargets: readonly { readonly host: string; readonly port: number }[];
  readonly aiUser: string | null;
  readonly runOwnerSideTcpProbe: OwnerSideTcpProbeFn;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): Promise<readonly IsolationCheckItem[]> {
  const [loopbackItem, lanItem] = await Promise.all([
    evaluateOwnerLoopbackCheck(params),
    evaluateOwnerLanCheck(params),
  ]);
  const byName = new Map<IsolationCheckName, IsolationCheckItem>();
  for (const item of params.checks) byName.set(item.name, item);
  byName.set("owner_loopback_port_blocked", loopbackItem);
  byName.set("lan_and_private_network_blocked", lanItem);
  return [...byName.values()];
}

export function buildStatusFromChecks(params: {
  readonly nowIso: string;
  readonly machineCode: MachineCode;
  readonly hcMachineName: string;
  readonly checks: readonly IsolationCheckItem[];
}): IsolationStatusOutput {
  const failed = findFirstFailedCheck(params.checks);
  return {
    serverTime: params.nowIso,
    state: failed === null ? "isolated" : "unisolated_check_failed",
    aiAccountInstalled: true,
    selfCheckPassed: failed === null,
    bannerRed: failed !== null,
    machineCode: params.machineCode,
    machineLabel: params.hcMachineName,
    checkedAt: params.nowIso,
    failedCheckName: failed,
    checks: [...params.checks],
  };
}

export function buildUnconfiguredStatus(nowIso: string): IsolationStatusOutput {
  return {
    serverTime: nowIso,
    state: "unisolated_not_configured",
    aiAccountInstalled: false,
    selfCheckPassed: false,
    bannerRed: true,
    machineCode: null,
    machineLabel: null,
    checkedAt: nowIso,
    failedCheckName: null,
    checks: [],
  };
}
