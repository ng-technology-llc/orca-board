import type { z } from "zod";
import {
  rejectEvidence,
  type MergeGateRejectCode,
  type MergeGateRunApi,
} from "./merge-gate-types.ts";

export const MERGE_GATE_PAGE_SIZE = 100;
const MAX_PAGINATION_PAGES = 100;

export type ReadOutcome<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: MergeGateRejectCode;
      readonly detail: string;
      readonly transient?: true;
    };

export type JsonFetchOutcome<T> =
  | { readonly ok: true; readonly data: T; readonly headers: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly status: number | null; readonly detail: string; readonly transient: boolean };

function readHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  targetLowerName: string,
): string | null {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLowerName) {
      return value;
    }
  }
  return null;
}

function parseNextLinkUrl(linkHeader: string | null): string | null {
  if (linkHeader === null || linkHeader.trim().length === 0) {
    return null;
  }
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>;\s*([^]*)/u.exec(part.trim());
    if (match === null) continue;
    const url = match[1];
    const params = match[2];
    if (
      url !== undefined &&
      params !== undefined &&
      /(?:^|[;\s])rel=(?:"next"|next)(?=$|[;\s])/u.test(params)
    ) {
      return url;
    }
  }
  return null;
}

function isTransientHttpStatus(
  status: number,
  headers: Readonly<Record<string, string>>,
): boolean {
  if (status >= 500 && status <= 599) return true;
  if (status === 429) return true;
  if (status !== 403) return false;
  const retryAfter = readHeaderCaseInsensitive(headers, "retry-after");
  if (retryAfter !== null && retryAfter.trim().length > 0) return true;
  return readHeaderCaseInsensitive(headers, "x-ratelimit-remaining")?.trim() === "0";
}

export async function fetchJson<T>(
  runApi: MergeGateRunApi,
  path: string,
  schema: z.ZodType<T>,
  label: string,
): Promise<JsonFetchOutcome<T>> {
  const response = await runApi({ method: "GET", path });
  if (response.kind === "network_error") {
    return { ok: false, status: null, detail: `${label}: network error (${response.reason})`, transient: true };
  }
  if (response.status !== 200) {
    return {
      ok: false,
      status: response.status,
      detail: `${label}: HTTP ${String(response.status)}`,
      transient: isTransientHttpStatus(response.status, response.headers),
    };
  }
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) {
    return { ok: false, status: 200, detail: `${label}: invalid response payload`, transient: false };
  }
  return { ok: true, data: parsed.data, headers: response.headers };
}

export interface PaginatedCollection<TItem> {
  readonly items: readonly TItem[];
  readonly declaredTotal: number | null;
}

export async function collectAllPages<TPage, TItem>(params: {
  readonly runApi: MergeGateRunApi;
  readonly initialPath: string;
  readonly schema: z.ZodType<TPage>;
  readonly label: string;
  readonly extract: (page: TPage, pageIndex: number) => {
    readonly items: readonly TItem[];
    readonly declaredTotal: number | null;
  };
}): Promise<ReadOutcome<PaginatedCollection<TItem>>> {
  const items: TItem[] = [];
  const visited = new Set<string>();
  let currentPath: string | null = params.initialPath;
  let declaredTotal: number | null = null;
  let pageIndex = 0;

  while (currentPath !== null) {
    if (visited.has(currentPath) || pageIndex >= MAX_PAGINATION_PAGES) {
      return rejectEvidence("evidence_inconsistent", `${params.label}: pagination loop or limit exceeded`);
    }
    visited.add(currentPath);
    const fetched = await fetchJson(params.runApi, currentPath, params.schema, params.label);
    if (!fetched.ok) {
      return rejectEvidence("evidence_inconsistent", fetched.detail, fetched.transient);
    }
    const extracted = params.extract(fetched.data, pageIndex);
    if (extracted.declaredTotal !== null) {
      if (declaredTotal !== null && declaredTotal !== extracted.declaredTotal) {
        return rejectEvidence("evidence_inconsistent", `${params.label}: total_count changed across pages`);
      }
      declaredTotal = extracted.declaredTotal;
    }
    items.push(...extracted.items);
    pageIndex += 1;
    currentPath = parseNextLinkUrl(readHeaderCaseInsensitive(fetched.headers, "link"));
  }

  if (declaredTotal !== null && items.length !== declaredTotal) {
    return rejectEvidence(
      "evidence_inconsistent",
      `${params.label}: expected ${String(declaredTotal)} items, received ${String(items.length)}`,
    );
  }
  return { ok: true, data: { items, declaredTotal } };
}
