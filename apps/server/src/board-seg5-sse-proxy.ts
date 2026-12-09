import {
  createServer,
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { API_PREFIX } from "@orca-board/contract";

interface ReconnectRequestInfo {
  readonly afterSeq: string | null;
  readonly lastEventId: string | null;
}

interface SseDropGate {
  readonly nextRequestReady: Promise<ReconnectRequestInfo>;
  readonly release: () => void;
}

export interface SseDropProxy {
  readonly baseUrl: string;
  dropActiveSseAndGateNextReconnect(): SseDropGate;
  getReconnectStreamText(): string;
  close(): Promise<void>;
}

interface ActiveSseLink {
  readonly clientRes: ServerResponse;
  readonly upstreamReq: ClientRequest;
}

interface PendingReconnectGate {
  readonly resolveArrived: (info: ReconnectRequestInfo) => void;
  readonly releasePromise: Promise<undefined>;
}

interface ProxyState {
  readonly target: URL;
  readonly activeSse: Set<ActiveSseLink>;
  readonly reconnectChunks: string[];
  pendingGate: PendingReconnectGate | null;
}

function forwardHttpRequest(params: {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly state: ProxyState;
  readonly isEvents: boolean;
  readonly recordReconnectChunks: boolean;
}): void {
  const { req, res, state, isEvents, recordReconnectChunks } = params;
  const headers = { ...req.headers, host: state.target.host };
  const upstreamReq = httpRequest(
    {
      hostname: state.target.hostname,
      port: state.target.port,
      method: req.method ?? "GET",
      path: req.url ?? "/",
      headers,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      if (recordReconnectChunks) {
        upstreamRes.on("data", (chunk: Buffer) => {
          state.reconnectChunks.push(chunk.toString("utf8"));
        });
      }
      upstreamRes.pipe(res);
    },
  );
  const link: ActiveSseLink = { clientRes: res, upstreamReq };
  if (isEvents) state.activeSse.add(link);
  const cleanup = (): void => { state.activeSse.delete(link); };
  res.once("close", () => { cleanup(); upstreamReq.destroy(); });
  upstreamReq.once("error", (err) => { cleanup(); if (!res.destroyed) res.destroy(err); });
  req.pipe(upstreamReq);
}

function handleProxyRequest(
  req: IncomingMessage,
  res: ServerResponse,
  state: ProxyState,
): void {
  const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
  const isEvents = parsed.pathname === `${API_PREFIX}/events`;
  const gate = isEvents ? state.pendingGate : null;
  if (gate === null) {
    forwardHttpRequest({ req, res, state, isEvents, recordReconnectChunks: false });
    return;
  }
  state.pendingGate = null;
  const lastEventIdRaw = req.headers["last-event-id"];
  gate.resolveArrived({
    afterSeq: parsed.searchParams.get("afterSeq"),
    lastEventId: typeof lastEventIdRaw === "string" ? lastEventIdRaw : null,
  });
  gate.releasePromise
    .then(() => {
      if (req.destroyed || res.destroyed) return;
      forwardHttpRequest({ req, res, state, isEvents, recordReconnectChunks: true });
    })
    .catch((err: unknown) => {
      if (!res.destroyed) res.destroy(err instanceof Error ? err : new Error(String(err)));
    });
}

function destroyAllActiveSse(activeSse: Set<ActiveSseLink>): void {
  for (const link of [...activeSse]) {
    activeSse.delete(link);
    link.upstreamReq.destroy();
    link.clientRes.destroy();
  }
}

export async function startSseDropProxy(targetBaseUrl: string): Promise<SseDropProxy> {
  const state: ProxyState = {
    target: new URL(targetBaseUrl),
    activeSse: new Set(),
    reconnectChunks: [],
    pendingGate: null,
  };
  const server = createServer((req, res) => { handleProxyRequest(req, res, state); });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => { server.off("error", rejectListen); resolveListen(); });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("failed to bind SSE drop proxy");
  }
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    dropActiveSseAndGateNextReconnect(): SseDropGate {
      const arrived = Promise.withResolvers<ReconnectRequestInfo>();
      const release = Promise.withResolvers<undefined>();
      state.pendingGate = { resolveArrived: arrived.resolve, releasePromise: release.promise };
      destroyAllActiveSse(state.activeSse);
      return {
        nextRequestReady: arrived.promise,
        release: () => { release.resolve(undefined); },
      };
    },
    getReconnectStreamText: () => state.reconnectChunks.join(""),
    close: async () => {
      destroyAllActiveSse(state.activeSse);
      await new Promise<void>((resolveClose) => { server.close(() => { resolveClose(); }); });
    },
  };
}
