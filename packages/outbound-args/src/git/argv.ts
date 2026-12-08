import { z } from "zod";

export const ArgvSchema: z.ZodType<readonly string[]> = z.array(z.string()).readonly();

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export interface EnvConfigEntry {
  readonly key: string;
  readonly value: string;
}

export type ParseGitEnvConfigResult =
  | { readonly ok: true; readonly entries: readonly EnvConfigEntry[] }
  | {
      readonly ok: false;
      readonly code: "invalid_git_config_parameters" | "invalid_git_config_count";
      readonly detail: string;
    };

const MAX_GIT_CONFIG_COUNT = 1024;

function unquoteGitConfigToken(raw: string, start: number): {
  readonly text: string;
  readonly nextIndex: number;
} | null {
  if (raw[start] !== "'") return null;
  let out = "";
  let i = start + 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "'") {
      if (raw.slice(i, i + 4) === "'\\''") {
        out += "'";
        i += 4;
        continue;
      }
      return { text: out, nextIndex: i + 1 };
    }
    if (ch === undefined) break;
    out += ch;
    i += 1;
  }
  return null;
}

function parseSingleConfigParamToken(
  raw: string,
  start: number,
):
  | { readonly ok: true; readonly entry: EnvConfigEntry; readonly nextIndex: number }
  | { readonly ok: false } {
  const firstTok = unquoteGitConfigToken(raw, start);
  if (firstTok === null) return { ok: false };
  const afterFirst = firstTok.nextIndex;
  const sep = raw[afterFirst];

  // Form 1: 'key'='value'
  if (sep === "=") {
    const valTok = unquoteGitConfigToken(raw, afterFirst + 1);
    if (valTok === null) return { ok: false };
    const afterVal = raw[valTok.nextIndex];
    if (afterVal !== undefined && !/\s/u.test(afterVal)) return { ok: false };
    if (firstTok.text.trim().length === 0) return { ok: false };
    return {
      ok: true,
      entry: { key: firstTok.text, value: valTok.text },
      nextIndex: valTok.nextIndex,
    };
  }

  // Must end at EOF or whitespace
  if (sep !== undefined && !/\s/u.test(sep)) return { ok: false };

  // Form 2: 'key=value' (single-quoted legacy/compact form) or Form 3: 'key' (implicit boolean)
  const eqInside = firstTok.text.indexOf("=");
  const key = eqInside === -1 ? firstTok.text : firstTok.text.slice(0, eqInside);
  const value = eqInside === -1 ? "true" : firstTok.text.slice(eqInside + 1);
  if (key.trim().length === 0) return { ok: false };
  return { ok: true, entry: { key, value }, nextIndex: afterFirst };
}

function parseGitConfigParametersString(
  raw: string,
): { readonly ok: true; readonly entries: readonly EnvConfigEntry[] } | { readonly ok: false } {
  const entries: EnvConfigEntry[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/u.test(raw[i] ?? "")) i += 1;
    if (i >= raw.length) break;
    const parsed = parseSingleConfigParamToken(raw, i);
    if (!parsed.ok) return { ok: false };
    entries.push(parsed.entry);
    i = parsed.nextIndex;
  }
  return { ok: true, entries };
}

function parseGitConfigCountEnv(
  env: EnvRecord,
): { readonly ok: true; readonly entries: readonly EnvConfigEntry[] } | { readonly ok: false; readonly detail: string } {
  const countRaw = env["GIT_CONFIG_COUNT"];
  if (countRaw === undefined) return { ok: true, entries: [] };
  const trimmed = countRaw.trim();
  if (trimmed.length === 0) return { ok: true, entries: [] };
  if (!/^\d+$/u.test(trimmed)) return { ok: false, detail: `GIT_CONFIG_COUNT=${trimmed}` };
  const count = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_GIT_CONFIG_COUNT) {
    return { ok: false, detail: `GIT_CONFIG_COUNT=${trimmed}` };
  }
  const entries: EnvConfigEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const key = env[`GIT_CONFIG_KEY_${String(i)}`];
    const value = env[`GIT_CONFIG_VALUE_${String(i)}`];
    if (key === undefined || value === undefined) {
      return { ok: false, detail: `missing GIT_CONFIG_KEY/VALUE_${String(i)}` };
    }
    entries.push({ key, value });
  }
  return { ok: true, entries };
}

/**
 * Extracts Git configuration overrides from environment variables in real Git's
 * precedence order (`GIT_CONFIG_COUNT` read first, `GIT_CONFIG_PARAMETERS`
 * overrides it). Fails closed on malformed syntax or out-of-range counts.
 */
export function parseGitEnvConfigOverrides(env?: EnvRecord): ParseGitEnvConfigResult {
  if (env === undefined) return { ok: true, entries: [] };
  const countRes = parseGitConfigCountEnv(env);
  if (!countRes.ok) {
    return { ok: false, code: "invalid_git_config_count", detail: countRes.detail };
  }
  const rawParams = env["GIT_CONFIG_PARAMETERS"];
  if (rawParams === undefined || rawParams.length === 0) {
    return { ok: true, entries: countRes.entries };
  }
  const paramsRes = parseGitConfigParametersString(rawParams);
  if (!paramsRes.ok) {
    return { ok: false, code: "invalid_git_config_parameters", detail: "GIT_CONFIG_PARAMETERS" };
  }
  return { ok: true, entries: [...countRes.entries, ...paramsRes.entries] };
}
