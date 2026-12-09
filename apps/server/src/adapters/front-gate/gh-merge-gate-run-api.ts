import type { MergeGateRunApi } from "../../service/front-gate/merge-gate/merge-gate-types.ts";
import { createGhMergeApiRunner } from "./front-gate-merge-port.ts";

const DEFAULT_TIMEOUT_MS = 30_000;
const ALLOWED_GITHUB_API_HOSTS: ReadonlySet<string> = new Set(["api.github.com"]);

export interface CreateGhMergeGateRunApiOptions {
  readonly ghBin: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

export function normalizeMergeGateEndpoint(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return null;
  if (/^https?:\/\//iu.test(trimmed)) {
    const parsed = URL.parse(trimmed);
    if (parsed === null || parsed.protocol !== "https:" || !ALLOWED_GITHUB_API_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    const normalized = `${parsed.pathname.replace(/^\/+/u, "")}${parsed.search}`;
    return normalized.length > 0 ? normalized : null;
  }
  const relative = trimmed.replace(/^\/+/u, "");
  return relative.length > 0 ? relative : null;
}

export function createGhMergeGateRunApi(
  options: CreateGhMergeGateRunApiOptions,
): MergeGateRunApi {
  const runner = createGhMergeApiRunner({
    ghBin: options.ghBin,
    env: options.env ?? process.env,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
  return async (request) => {
    const endpoint = normalizeMergeGateEndpoint(request.path);
    if (endpoint === null) {
      return { kind: "network_error", reason: "invalid_github_api_endpoint" };
    }
    const res = await runner({ method: request.method, path: endpoint });
    if (res.kind === "response") return res;
    return { kind: "network_error", reason: res.reason };
  };
}
