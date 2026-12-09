import {
  GithubLabelNameSchema,
  type GithubProxyOperation,
} from "@orca-board/contract";
import type { ParsedGhRepoRef } from "@orca-board/outbound-args";
import { invalidOptionFailure } from "../../api-definition/arg-router.ts";
import {
  buildCliFailure,
  type CliFailure,
  type CliTranslator,
} from "../../shared/messages.ts";

export interface ParsedGhOperationPlan {
  readonly operation: GithubProxyOperation;
  readonly bodyFile?: string;
  readonly needsHeadBranch?: boolean;
  readonly targetRepo?: ParsedGhRepoRef;
}

export type ParseGhOperationResult =
  | { readonly ok: true; readonly plan: ParsedGhOperationPlan }
  | { readonly ok: false; readonly failure: CliFailure };

export interface FlagBag {
  readonly values: Map<string, string[]>;
  readonly booleans: Set<string>;
  readonly positionals: string[];
}

export function actionNotAllowedFailure(
  action: string,
  translator?: CliTranslator,
): CliFailure {
  const safeAction = action.length > 0 ? action.slice(0, 120) : "unknown";
  return buildCliFailure({
    code: "GITHUB_ACTION_NOT_ALLOWED",
    params: { action: safeAction },
    retryable: false,
    aiHint: "use_allowlisted_github_action",
    ...(translator !== undefined ? { translator } : {}),
  });
}

export function parsePositiveNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const cleaned = raw.startsWith("#") ? raw.slice(1) : raw;
  if (!/^\d{1,8}$/u.test(cleaned)) return null;
  const num = Number.parseInt(cleaned, 10);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

function appendBagValue(map: Map<string, string[]>, key: string, val: string): void {
  const list = map.get(key) ?? [];
  list.push(val);
  map.set(key, list);
}

function tryConsumeAttachedShortFlag(
  tok: string,
  valueFlags: ReadonlySet<string>,
  boolFlags: ReadonlySet<string>,
  values: Map<string, string[]>,
  booleans: Set<string>,
): boolean {
  if (!tok.startsWith("-") || tok.startsWith("--") || tok.length <= 2) return false;
  const shortFlag = tok.slice(0, 2);
  if (valueFlags.has(shortFlag)) {
    const val = tok[2] === "=" ? tok.slice(3) : tok.slice(2);
    appendBagValue(values, shortFlag, val);
    return true;
  }
  for (let p = 1; p < tok.length; p += 1) {
    const flag = `-${tok[p] ?? ""}`;
    if (!boolFlags.has(flag)) return false;
  }
  for (let p = 1; p < tok.length; p += 1) {
    booleans.add(`-${tok[p] ?? ""}`);
  }
  return true;
}

function tryConsumeSingleFlagToken(
  args: readonly string[],
  idx: number,
  valueFlags: ReadonlySet<string>,
  boolFlags: ReadonlySet<string>,
  values: Map<string, string[]>,
  booleans: Set<string>,
): { readonly ok: true; readonly nextIdx: number } | { readonly ok: false; readonly badFlag: string } {
  const tok = args[idx] ?? "";
  if (boolFlags.has(tok)) {
    booleans.add(tok);
    return { ok: true, nextIdx: idx + 1 };
  }
  const eqIdx = tok.indexOf("=");
  if (eqIdx > 0 && valueFlags.has(tok.slice(0, eqIdx))) {
    appendBagValue(values, tok.slice(0, eqIdx), tok.slice(eqIdx + 1));
    return { ok: true, nextIdx: idx + 1 };
  }
  if (valueFlags.has(tok)) {
    const val = args[idx + 1];
    if (val === undefined) return { ok: false, badFlag: tok };
    appendBagValue(values, tok, val);
    return { ok: true, nextIdx: idx + 2 };
  }
  if (tryConsumeAttachedShortFlag(tok, valueFlags, boolFlags, values, booleans)) {
    return { ok: true, nextIdx: idx + 1 };
  }
  return { ok: false, badFlag: tok };
}

export function consumeFlagBag(
  args: readonly string[],
  valueFlags: ReadonlySet<string>,
  boolFlags: ReadonlySet<string>,
): { readonly ok: true; readonly bag: FlagBag } | { readonly ok: false; readonly badFlag: string } {
  const values = new Map<string, string[]>();
  const booleans = new Set<string>();
  const positionals: string[] = [];
  for (let i = 0; i < args.length; ) {
    const tok = args[i] ?? "";
    if (tok === "--") { positionals.push(...args.slice(i + 1)); break; }
    if (!tok.startsWith("-")) { positionals.push(tok); i += 1; continue; }
    const step = tryConsumeSingleFlagToken(args, i, valueFlags, boolFlags, values, booleans);
    if (!step.ok) return step;
    i = step.nextIdx;
  }
  return { ok: true, bag: { values, booleans, positionals } };
}

export function getLastFlag(bag: FlagBag, ...keys: readonly string[]): string | undefined {
  let found: string | undefined;
  for (const k of keys) {
    const arr = bag.values.get(k);
    if (arr !== undefined && arr.length > 0) found = arr[arr.length - 1];
  }
  return found;
}

function collectSplitLabels(rawValues: readonly string[], target: string[]): void {
  for (const raw of rawValues) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) target.push(trimmed);
    }
  }
}

export function getAllLabels(bag: FlagBag, ...keys: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const k of keys) {
    const values = bag.values.get(k);
    if (values !== undefined) collectSplitLabels(values, out);
  }
  return out;
}

export function validateLabels(
  labels: readonly string[],
  translator?: CliTranslator,
): CliFailure | null {
  for (const label of labels) {
    if (!GithubLabelNameSchema.safeParse(label).success) {
      return invalidOptionFailure("label", "invalid_label", translator);
    }
  }
  return null;
}

export interface ResolvedEditMetadata {
  readonly title?: string;
  readonly body?: string;
  readonly bodyFile?: string;
  readonly addLabels: readonly string[];
  readonly removeLabels: readonly string[];
}

export function extractEditMetadata(
  bag: FlagBag,
  translator?: CliTranslator,
):
  | ({ readonly ok: true } & ResolvedEditMetadata)
  | { readonly ok: false; readonly failure: CliFailure } {
  const addLabels = getAllLabels(bag, "--add-label");
  const removeLabels = getAllLabels(bag, "--remove-label");
  const lblErr = validateLabels([...addLabels, ...removeLabels], translator);
  if (lblErr !== null) return { ok: false, failure: lblErr };
  const title = getLastFlag(bag, "-t", "--title");
  const body = getLastFlag(bag, "-b", "--body");
  const bodyFile = getLastFlag(bag, "-F", "--body-file");
  return {
    ok: true,
    ...(title !== undefined ? { title } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(bodyFile !== undefined ? { bodyFile } : {}),
    addLabels,
    removeLabels,
  };
}

export function buildEditPatchFields(meta: ResolvedEditMetadata): {
  readonly title?: string;
  readonly body?: string;
  readonly addLabels?: string[];
  readonly removeLabels?: string[];
} {
  return {
    ...(meta.title !== undefined ? { title: meta.title } : {}),
    ...(meta.body !== undefined ? { body: meta.body } : {}),
    ...(meta.addLabels.length > 0 ? { addLabels: [...meta.addLabels] } : {}),
    ...(meta.removeLabels.length > 0 ? { removeLabels: [...meta.removeLabels] } : {}),
  };
}
