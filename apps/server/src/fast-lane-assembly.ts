import type { ServerConfig } from "./adapters/config.ts";
import { createGithubApiRunner } from "./adapters/front-gate/github-cli-adapter.ts";
import type { FrontGateStoragePort } from "./adapters/front-gate/outbound-types.ts";
import { createGithubMergeAdapter, type GithubMergeGatePort } from "./adapters/github-merge-adapter.ts";
import type { ServerLogger } from "./adapters/logger.ts";
import type { SqliteStoreBundle } from "./adapters/sqlite-store-bundle.ts";
import type { StoragePort } from "./adapters/sqlite-types.ts";
import type { ApiRouteHandler } from "./api/orpc-shared.ts";
import { createWorkGroupRouteHandler } from "./api/work-group-route.ts";
import type { AuthService } from "./service/auth-service.ts";
import type { BoardService } from "./service/board-service.ts";
import {
  createFastLaneRelayService,
  createHubService,
  createTaskAccountingService,
  type FastLaneRelayService,
  type HubExternalSnapshotPort,
  type HubFactProbePort,
  type HubService,
  type TaskAccountingService,
} from "./service/hub/index.ts";
import type { HubRoleRuntimeService, RoleTranscriptSourcePort } from "./service/hub/runtime/index.ts";

export interface AssembleFastLaneOptions {
  readonly config: ServerConfig;
  readonly loadLiveConfig: () => ServerConfig;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly store: StoragePort;
  readonly hubStateWriter: SqliteStoreBundle["stateWriter"];
  readonly frontGateStore: FrontGateStoragePort;
  readonly authService: AuthService;
  readonly boardService: BoardService;
  readonly roleRuntime: HubRoleRuntimeService;
  readonly transcriptSource: RoleTranscriptSourcePort;
  readonly githubMergeGate?: GithubMergeGatePort;
  readonly logger: ServerLogger;
  readonly now?: () => Date;
}

export interface AssembledFastLane {
  readonly hubService: HubService;
  readonly taskAccountingService: TaskAccountingService;
  readonly fastLaneRelayService: FastLaneRelayService;
  readonly workGroupRoute: ApiRouteHandler;
}

function createDefaultFactProbe(boardService: BoardService): HubFactProbePort {
  return {
    probeAgentFacts(params) {
      const runtime = boardService.getAgentRuntime(params.agentId);
      if (runtime === null || runtime.terminal === null || runtime.terminal.state !== "live") {
        return Promise.resolve({
          status: "missing",
          statusChangedAtMs: null,
          processAlive: false,
          screenDigest: null,
          conversationLastWriteMs: null,
        });
      }
      return Promise.resolve({
        status: runtime.summary.status,
        statusChangedAtMs: Date.parse(runtime.summary.statusSince),
        processAlive: true,
        screenDigest: null,
        conversationLastWriteMs: Date.parse(runtime.summary.statusSince),
      });
    },
  };
}

function createDefaultExternalSnapshot(boardService: BoardService): HubExternalSnapshotPort {
  return {
    fetchHerdrSnapshot() {
      const terminals = boardService
        .listAgents({ kind: "owner" })
        .projects.flatMap((group) => group.agents)
        .map((agent) => ({
          agentId: agent.id,
          terminalId: agent.terminalId,
          status: agent.status,
          busy: agent.status === "working",
          turn: agent.turnSeq,
          alive: agent.status !== "error",
          statusChangedAtMs: Date.parse(agent.statusSince),
        }));
      return Promise.resolve({ seq: 0, terminals });
    },
    fetchGitHubSnapshot() {
      return Promise.resolve([]);
    },
  };
}

export function assembleFastLane(options: AssembleFastLaneOptions): AssembledFastLane {
  const hubCfg = options.config.hub;
  const hubService = createHubService({
    hubStore: options.store.hub,
    stateWriter: options.hubStateWriter,
    runtime: options.roleRuntime,
    factProbe: createDefaultFactProbe(options.boardService),
    externalSnapshot: createDefaultExternalSnapshot(options.boardService),
    limits: {
      stuckAlarmMs: hubCfg.stuck_alarm_minutes * 60_000,
      maxWakesPerRole: hubCfg.max_wakes_per_role,
      roleTimeoutMs: hubCfg.role_timeout_minutes * 60_000,
      maxBypassTurnsPerRole: hubCfg.max_bypass_turns_per_role,
      reconcileTimeoutMs: hubCfg.reconcile_timeout_ms,
    },
    logger: options.logger,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  const taskAccountingService = createTaskAccountingService({
    store: options.store.taskAccounting,
    getCacheReadWeightBps: () => options.loadLiveConfig().hub.cache_read_token_weight_bps,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  const githubMergeGate =
    options.githubMergeGate ??
    createGithubMergeAdapter(
      createGithubApiRunner({
        ghBin: options.config.frontGate.gh_bin,
        ...(options.env !== undefined ? { env: options.env } : {}),
      }),
    );

  const fastLaneRelayService = createFastLaneRelayService({
    hub: hubService,
    store: options.store,
    frontGateStore: options.frontGateStore,
    githubMergeGate,
    roleControl: {
      spawnRole: (input, extra) => options.roleRuntime.spawnRole(input, extra),
      stopRole: (input) => options.roleRuntime.stopRole(input),
      readRoleConversationText: (req) =>
        options.transcriptSource.readTranscriptText({ ...req, window: "head_and_tail" }),
    },
    accounting: taskAccountingService,
    loadLiveConfig: options.loadLiveConfig,
    logger: options.logger,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });

  const workGroupRoute = createWorkGroupRouteHandler({
    authService: options.authService,
    fastLaneRelayService,
    logger: options.logger,
  });

  return { hubService, taskAccountingService, fastLaneRelayService, workGroupRoute };
}
