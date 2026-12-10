import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { OpenAPIHandler } from "@orpc/openapi/node";
import { implement } from "@orpc/server";
import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  contract,
  type AgentSummary,
  type ListAgentsOutput,
} from "@orca-board/contract";

export const TEST_OWNER_TOKEN = "owner_token_0123456789abcdef0123456789abcdef";
export const TEST_ROLE_TOKEN = "role_token_abcdef0123456789abcdef0123456789";
export const TEST_ONE_TIME_CODE = "one_time_code_0123456789abcdef";

const OWNER_AGENT: AgentSummary = {
  id: "m1:t1",
  terminalId: "m1:t1",
  machineCode: "m1",
  machineLabel: "workstation",
  projectId: "repo:0123456789abcdef",
  name: "worker-1",
  parentTerminalId: null,
  roleLabel: null,
  groupLabel: null,
  provider: "claude_code",
  status: "working",
  waitingKind: null,
  statusSince: "2026-12-06T12:00:00Z",
  activity: "Running tests",
  turnSeq: 2,
};

const ROLE_AGENT: AgentSummary = { ...OWNER_AGENT, machineLabel: null };

export interface FakeBackendContext {
  readonly authHeader: string | undefined;
  readonly versionHeader: string | undefined;
}

interface FakeBackendRequestRecord {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
  readonly contractVersion: string | undefined;
}

export interface FakeBackendHandle {
  readonly baseUrl: string;
  readonly apiBaseUrl: string;
  readonly port: number;
  readonly requests: FakeBackendRequestRecord[];
  readonly close: () => Promise<void>;
}

export interface FakeBackendOptions {
  readonly serverContractVersion?: string;
}

function readSingleHeader(
  req: IncomingMessage,
  name: string,
): string | undefined {
  const raw = req.headers[name];
  return typeof raw === "string" ? raw : undefined;
}

function buildListOutput(agent: AgentSummary): ListAgentsOutput {
  return {
    serverTime: "2026-12-06T12:01:00Z",
    latestSeq: 5,
    projects: [
      {
        kind: "remote_repo",
        id: "repo:0123456789abcdef",
        machineCode: null,
        name: "orca-board",
        agents: [agent],
      },
    ],
  };
}

const os = implement(contract).$context<FakeBackendContext>();

export function assertMatchingVersion(
  versionHeader: string | undefined,
  serverVersion: string,
  mismatchFactory: (input: {
    readonly data: {
      readonly params: {
        readonly clientVersion: string;
        readonly serverVersion: string;
      };
      readonly retryable: false;
      readonly aiHint: "restart_cli";
    };
  }) => Error,
): void {
  if (versionHeader !== serverVersion) {
    throw mismatchFactory({
      data: {
        params: {
          clientVersion: versionHeader ?? "missing",
          serverVersion,
        },
        retryable: false,
        aiHint: "restart_cli",
      },
    });
  }
}

export function assertOwnerAuth(
  authHeader: string | undefined,
  procedure: string,
  errors: {
    readonly FORBIDDEN: (input: {
      readonly data: {
        readonly params: { readonly identity: "role"; readonly procedure: string };
        readonly retryable: false;
        readonly aiHint: "request_owner_action";
      };
    }) => Error;
    readonly UNAUTHORIZED: (input: {
      readonly data: {
        readonly params: Record<string, never>;
        readonly retryable: false;
        readonly aiHint: "check_credentials";
      };
    }) => Error;
  },
): void {
  if (authHeader === `Bearer ${TEST_ROLE_TOKEN}`) {
    throw errors.FORBIDDEN({
      data: {
        params: { identity: "role", procedure },
        retryable: false,
        aiHint: "request_owner_action",
      },
    });
  }
  if (authHeader !== `Bearer ${TEST_OWNER_TOKEN}`) {
    throw errors.UNAUTHORIZED({
      data: { params: {}, retryable: false, aiHint: "check_credentials" },
    });
  }
}

function createFakeAgentsHandlers(serverVersion: string) {
  return {
    list: os.agents.list.handler(({ context, errors }) => {
      assertMatchingVersion(
        context.versionHeader,
        serverVersion,
        errors.CONTRACT_VERSION_MISMATCH,
      );
      if (context.authHeader === `Bearer ${TEST_OWNER_TOKEN}`) {
        return buildListOutput(OWNER_AGENT);
      }
      if (context.authHeader === `Bearer ${TEST_ROLE_TOKEN}`) {
        return buildListOutput(ROLE_AGENT);
      }
      throw errors.UNAUTHORIZED({
        data: { params: {}, retryable: false, aiHint: "check_credentials" },
      });
    }),
    markRead: os.agents.markRead.handler(({ input }) => ({
      agentId: input.agentId,
      readUpToTurn: input.upToTurn ?? 1,
      status: "idle" as const,
      changed: true,
    })),
  };
}

function createFakeAuthHandlers(serverVersion: string) {
  return {
    createOneTimeCode: os.auth.createOneTimeCode.handler(({ context, errors }) => {
      assertMatchingVersion(
        context.versionHeader,
        serverVersion,
        errors.CONTRACT_VERSION_MISMATCH,
      );
      assertOwnerAuth(context.authHeader, "auth.createOneTimeCode", errors);
      return {
        code: TEST_ONE_TIME_CODE,
        expiresAt: "2026-12-06T12:02:00Z",
        ttlSeconds: 60,
      };
    }),
    exchangeCode: os.auth.exchangeCode.handler(() => ({
      token: TEST_OWNER_TOKEN,
      tokenType: "Bearer" as const,
      identity: { kind: "owner" as const },
      expiresAt: null,
    })),
  };
}

function createFakeRouter(serverVersion: string) {
  return os.router({
    agents: createFakeAgentsHandlers(serverVersion),
    events: {
      subscribe: os.events.subscribe.handler(async function* () {
        await Promise.resolve();
        yield {
          kind: "snapshot" as const,
          seq: 0,
          serverTime: "2026-12-06T12:01:00Z",
          reason: "initial" as const,
          projects: [],
        };
      }),
    },
    auth: createFakeAuthHandlers(serverVersion),
  });
}

export async function startOpenApiHttpServer(
  handler: OpenAPIHandler<FakeBackendContext>,
): Promise<FakeBackendHandle> {
  const requests: FakeBackendRequestRecord[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const authHeader = readSingleHeader(req, AUTHORIZATION_HEADER);
    const versionHeader = readSingleHeader(req, CONTRACT_VERSION_HEADER);
    requests.push({
      method: req.method ?? "GET",
      url: req.url ?? "/",
      authorization: authHeader,
      contractVersion: versionHeader,
    });
    handler
      .handle(req, res, {
        prefix: "/api",
        context: { authHeader, versionHeader },
      })
      .then((result) => {
        if (!result.matched) {
          res.statusCode = 404;
          res.end("Not Found");
        }
      })
      .catch((err: unknown) => {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : String(err));
      });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      resolveListen();
    });
  });

  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Expected TCP address from fake backend");
  }
  const tcpAddr: AddressInfo = addr;
  const baseUrl = `http://127.0.0.1:${String(tcpAddr.port)}`;
  return {
    baseUrl,
    apiBaseUrl: `${baseUrl}/api`,
    port: tcpAddr.port,
    requests,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err !== undefined) {
            rejectClose(err);
          } else {
            resolveClose();
          }
        });
      }),
  };
}

export async function startFakeContractBackend(
  options?: FakeBackendOptions,
): Promise<FakeBackendHandle> {
  const serverVersion = options?.serverContractVersion ?? CONTRACT_VERSION;
  return startOpenApiHttpServer(
    new OpenAPIHandler(createFakeRouter(serverVersion)),
  );
}
