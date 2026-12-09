import { parseJson, type ResearchProxyInput } from "@orca-board/contract";
import { z } from "zod";
import type { ResearchExecuteResult, ResearchLibraryPort } from "./outbound-types.ts";

export interface CreateResearchHttpAdapterOptions {
  readonly baseUrl: string | undefined;
  readonly token: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MEMOS_RESOURCE_PATH = "api/memos";
const UnknownJsonSchema = z.unknown();

function normalizeMemoPath(memoId: string): string {
  const stripped = memoId.startsWith("memos/") ? memoId.slice("memos/".length) : memoId;
  return `${MEMOS_RESOURCE_PATH}/${encodeURIComponent(stripped)}`;
}

function buildResearchRequest(
  baseUrl: string,
  input: ResearchProxyInput,
): { readonly url: string; readonly method: "GET" | "POST" | "PATCH"; readonly body?: string } {
  const root = baseUrl.replace(/\/+$/u, "");
  switch (input.action) {
    case "search": {
      const qs = new URLSearchParams();
      const escapedQuery = input.query.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
      qs.set("filter", `content.contains("${escapedQuery}")`);
      qs.set("pageSize", String(input.pageSize ?? 10));
      return { url: `${root}/${MEMOS_RESOURCE_PATH}?${qs.toString()}`, method: "GET" };
    }
    case "get":
      return { url: `${root}/${normalizeMemoPath(input.memoId)}`, method: "GET" };
    case "create":
      return {
        url: `${root}/${MEMOS_RESOURCE_PATH}`,
        method: "POST",
        body: JSON.stringify({
          content: input.content,
          visibility: input.visibility ?? "PROTECTED",
        }),
      };
    case "update":
      return {
        url: `${root}/${normalizeMemoPath(input.memoId)}`,
        method: "PATCH",
        body: JSON.stringify({ content: input.content }),
      };
  }
}

export function createResearchHttpAdapter(
  options: CreateResearchHttpAdapterOptions,
): ResearchLibraryPort {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async execute(input: ResearchProxyInput): Promise<ResearchExecuteResult> {
      const baseUrl = options.baseUrl?.trim();
      const token = options.token?.trim();
      if (baseUrl === undefined || baseUrl.length === 0 || token === undefined || token.length === 0) {
        return { ok: false, reason: "research_library_not_configured" };
      }
      const req = buildResearchRequest(baseUrl, input);
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, timeoutMs);
      try {
        const response = await fetchFn(req.url, {
          method: req.method,
          headers: {
            authorization: `Bearer ${token}`,
            ...(req.body !== undefined ? { "content-type": "application/json" } : {}),
          },
          ...(req.body !== undefined ? { body: req.body } : {}),
          signal: controller.signal,
        });
        const text = await response.text();
        if (!response.ok) {
          return { ok: false, reason: `research_http_${String(response.status)}` };
        }
        if (text.trim().length === 0) {
          return { ok: true, data: null };
        }
        return { ok: true, data: parseJson(text, UnknownJsonSchema) };
      } catch (err: unknown) {
        if (err instanceof Error && err.name === "AbortError") {
          return { ok: false, reason: "research_timeout" };
        }
        if (err instanceof SyntaxError) {
          return { ok: false, reason: "research_invalid_json" };
        }
        return { ok: false, reason: "research_network_error" };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
