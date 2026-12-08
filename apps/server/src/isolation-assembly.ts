import { hostname } from "node:os";
import type { ServerConfig } from "./adapters/config.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import type { ServerLogger } from "./adapters/logger.ts";
import {
  runOwnerSudoTcpProbe,
  type OwnerSideTcpProbeFn,
} from "./adapters/process-tree.ts";
import type { IsolationStoragePort } from "./adapters/sqlite-isolation.ts";
import {
  openEphemeralLoopbackProbeServer,
  type EphemeralLoopbackProbeServer,
} from "./server-lifecycle.ts";
import type { BoardService } from "./service/board-service.ts";
import {
  createIsolationService,
  type IsolationService,
} from "./service/isolation/isolation-service.ts";
import type { RegisteredMachineSummary } from "./service/isolation/isolation-types.ts";
import {
  collectPrivateNonLoopbackIpv4Addresses,
  type OwnerHostInspectorDeps,
} from "./service/isolation/owner-host-inspector.ts";

export type { IsolationService };

export function assembleIsolationService(params: {
  readonly config: ServerConfig;
  readonly boardService: BoardService;
  readonly herdrClient: HerdrClientPort;
  readonly isolationStore?: IsolationStoragePort;
  readonly listRegisteredMachines?: () => readonly RegisteredMachineSummary[];
  readonly logger: ServerLogger;
  readonly homeDir: string;
  readonly getBackendPort: () => number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly openLoopbackProbeServer?: () => Promise<EphemeralLoopbackProbeServer>;
  readonly runOwnerSideTcpProbe?: OwnerSideTcpProbeFn;
  readonly hostInspectorDeps?: OwnerHostInspectorDeps;
  readonly now?: () => Date;
}): IsolationService {
  const defaultOpenProbe = (): Promise<EphemeralLoopbackProbeServer> =>
    openEphemeralLoopbackProbeServer(
      collectPrivateNonLoopbackIpv4Addresses(params.hostInspectorDeps?.getNetworkInterfaces),
    );
  return createIsolationService({
    boardService: params.boardService,
    herdrClient: params.herdrClient,
    logger: params.logger,
    homeDir: params.homeDir,
    ownerCredentialPath: params.config.paths.credentialsFile,
    privateGitleaksConfigPath: params.config.frontGate.privateGitleaksConfigPath,
    getBackendPort: params.getBackendPort,
    ...(params.config.isolation.ai_account_machine !== undefined
      ? { configuredAiMachine: params.config.isolation.ai_account_machine }
      : {}),
    ...(params.listRegisteredMachines !== undefined
      ? { listRegisteredMachines: params.listRegisteredMachines }
      : {}),
    ...(params.env !== undefined ? { env: params.env } : {}),
    localHostname: hostname(),
    remoteExecTimeoutSeconds: params.config.herdr.remote_exec_timeout_seconds,
    openLoopbackProbeServer: params.openLoopbackProbeServer ?? defaultOpenProbe,
    runOwnerSideTcpProbe: params.runOwnerSideTcpProbe ?? runOwnerSudoTcpProbe,
    ...(params.isolationStore !== undefined
      ? { isolationStore: params.isolationStore }
      : {}),
    onStatusChanged: (status) => {
      params.boardService.notifyIsolationChanged?.(status);
    },
    ...(params.hostInspectorDeps !== undefined
      ? { hostInspectorDeps: params.hostInspectorDeps }
      : {}),
    ...(params.now !== undefined ? { now: params.now } : {}),
  });
}
