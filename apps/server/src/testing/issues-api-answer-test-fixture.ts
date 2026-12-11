import * as contractModule from "@orca-board/contract";
import { expect } from "vitest";

// Reading issues.list / issues.get answers for the #533 tests without depending on field names: issues are found by
// their `number`, everything else by value (links, names, ids, timestamps).

/** The five groups of issues.list, in the order the issue fixes: 等你定、在做、已开 PR、没开始、最近 7 天关掉. */
type GroupKey = "waiting_on_owner" | "in_progress" | "pr_open" | "not_started" | "recently_closed";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function rec(v: unknown): Record<string, unknown> {
  return isRecord(v) ? v : {};
}

const isValidateFn = (v: unknown): v is (value: unknown) => unknown => typeof v === "function";

/** The `issues.<name>` procedure from @orca-board/contract (searched in every exported router). */
export function findIssuesProcedure(name: "list" | "get"): Record<string, unknown> {
  for (const value of Object.values(contractModule)) {
    const proc = rec(rec(rec(value)["issues"])[name]);
    if ("~orpc" in proc) return proc;
  }
  throw new Error(`issues.${name} procedure not found in @orca-board/contract`);
}

export interface ApiReply {
  readonly status: number;
  readonly text: string;
  readonly json: unknown;
}

/** What every refused call must look like: an error status other than 500, with the reason word in the body. */
export const EXPECTED_ERROR = { status: "error, not 500", reason: "present" } as const;

/** `reply` reduced to EXPECTED_ERROR's shape; on a mismatch the fields say what came back instead. */
export function errorShape(reply: ApiReply, reason: string): { status: string; reason: string } {
  const head = reply.text.slice(0, 300);
  return {
    status: reply.status >= 400 && reply.status !== 500 ? EXPECTED_ERROR.status : `HTTP ${String(reply.status)}: ${head}`,
    reason: reply.text.includes(reason) ? EXPECTED_ERROR.reason : `no "${reason}" in: ${head}`,
  };
}

/** Checks `output` against the contract's own output schema for `issues.<name>`. */
export async function expectMatchesIssuesContract(name: "list" | "get", output: unknown): Promise<void> {
  const schema = rec(rec(findIssuesProcedure(name)["~orpc"])["outputSchema"]);
  const validate = rec(schema["~standard"])["validate"];
  if (!isValidateFn(validate)) throw new Error(`issues.${name} has no output schema`);
  const result: unknown = await Promise.resolve(validate(output));
  expect(rec(result)["issues"], `issues.${name} output fails its contract`).toBeUndefined();
}

// ───────── reading the answer without depending on field names ─────────

function issueNumberOf(item: unknown): number | null {
  const n = rec(item)["number"];
  return typeof n === "number" ? n : null;
}

/** The issue objects directly listed in a group (the first array of objects whose entries carry `number` and a title). */
function issuesInGroup(group: unknown): Record<string, unknown>[] {
  for (const value of Object.values(rec(group))) {
    if (Array.isArray(value) && value.every((v) => issueNumberOf(v) !== null)) return value.map(rec);
  }
  return [];
}

/**
 * The five groups of an issues.list answer, in the order returned: the first array (anywhere in the answer) that
 * has exactly five objects each holding an array of issues (possibly empty).
 */
function groupsOf(body: unknown): Record<string, unknown>[][] {
  const candidates: unknown[] = [];
  if (Array.isArray(body)) candidates.push(body);
  for (const value of Object.values(rec(body))) if (Array.isArray(value)) candidates.push(value);
  for (const candidate of candidates) {
    if (!Array.isArray(candidate) || candidate.length !== 5) continue;
    const ok = candidate.every((g) => Object.values(rec(g)).some((v) => Array.isArray(v) && v.every((x) => issueNumberOf(x) !== null)));
    if (ok) return candidate.map(issuesInGroup);
  }
  throw new Error(`issues.list answer has no ordered list of five groups: ${JSON.stringify(body).slice(0, 400)}`);
}

/** Group key → issue numbers in that group. */
export function numbersByGroup(body: unknown): Record<GroupKey, number[]> {
  const groups = groupsOf(body);
  const at = (idx: number): number[] => (groups[idx] ?? []).map((i) => issueNumberOf(i) ?? -1);
  return { waiting_on_owner: at(0), in_progress: at(1), pr_open: at(2), not_started: at(3), recently_closed: at(4) };
}

/** The issue object for `n` in an issues.list answer. */
export function issueIn(body: unknown, n: number): Record<string, unknown> {
  const found = groupsOf(body).flat().find((i) => issueNumberOf(i) === n);
  if (found === undefined) throw new Error(`issue #${String(n)} not in the answer`);
  return found;
}

/** Every [key, value] pair anywhere inside `value`, depth-first. */
function entriesDeep(value: unknown, out: [string, unknown][] = []): [string, unknown][] {
  if (Array.isArray(value)) {
    for (const v of value) entriesDeep(v, out);
  } else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      out.push([k, v]);
      entriesDeep(v, out);
    }
  }
  return out;
}

/** Every string/number/boolean leaf inside `value`. */
export function leaves(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(leaves);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(leaves);
  return [value];
}

/** Values of every key matching `pattern` anywhere inside `value`. */
export function valuesAt(value: unknown, pattern: RegExp): unknown[] {
  return entriesDeep(value).filter(([k]) => pattern.test(k)).map(([, v]) => v);
}

/** True when some string leaf is a timestamp equal to `iso`. */
export function hasTimestamp(value: unknown, iso: string): boolean {
  const want = Date.parse(iso);
  return leaves(value).some((v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/u.test(v) && Date.parse(v) === want);
}

/** The object inside `value` (or `value` itself) whose leaves include `needle`, closest to the leaf. */
export function objectHolding(value: unknown, needle: unknown): Record<string, unknown> | null {
  const visit = (v: unknown): Record<string, unknown> | null => {
    if (Array.isArray(v)) {
      for (const x of v) {
        const hit = visit(x);
        if (hit !== null) return hit;
      }
      return null;
    }
    if (isRecord(v)) {
      for (const x of Object.values(v)) {
        const hit = visit(x);
        if (hit !== null) return hit;
      }
      return Object.values(v).includes(needle) ? v : null;
    }
    return null;
  };
  return visit(value);
}
