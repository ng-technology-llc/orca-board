import { z } from "zod";

export const ArgvSchema: z.ZodType<readonly string[]> = z.array(z.string()).readonly();

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export interface EnvConfigEntry {
  readonly key: string;
  readonly value: string;
}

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

function parseGitConfigParametersString(raw: string): readonly EnvConfigEntry[] {
  const entries: EnvConfigEntry[] = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/u.test(raw[i] ?? "")) i += 1;
    if (i >= raw.length) break;
    const keyTok = unquoteGitConfigToken(raw, i);
    if (keyTok === null) break;
    i = keyTok.nextIndex;
    if (raw[i] !== "=") break;
    const valTok = unquoteGitConfigToken(raw, i + 1);
    if (valTok === null) break;
    entries.push({ key: keyTok.text, value: valTok.text });
    i = valTok.nextIndex;
  }
  return entries;
}

function parseGitConfigCountEnv(env: EnvRecord): readonly EnvConfigEntry[] {
  const countRaw = env["GIT_CONFIG_COUNT"];
  if (countRaw === undefined || !/^\d+$/u.test(countRaw.trim())) return [];
  const count = Number.parseInt(countRaw.trim(), 10);
  if (!Number.isSafeInteger(count) || count <= 0 || count > 1024) return [];
  const entries: EnvConfigEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const key = env[`GIT_CONFIG_KEY_${String(i)}`];
    const value = env[`GIT_CONFIG_VALUE_${String(i)}`];
    if (key !== undefined && value !== undefined) {
      entries.push({ key, value });
    }
  }
  return entries;
}

/**
 * Extracts Git configuration overrides passed via environment variables
 * (`GIT_CONFIG_PARAMETERS` and `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_*`/`GIT_CONFIG_VALUE_*`).
 */
export function parseGitEnvConfigOverrides(env?: EnvRecord): readonly EnvConfigEntry[] {
  if (env === undefined) return [];
  const rawParams = env["GIT_CONFIG_PARAMETERS"];
  const fromParams =
    rawParams !== undefined && rawParams.length > 0
      ? parseGitConfigParametersString(rawParams)
      : [];
  const fromCount = parseGitConfigCountEnv(env);
  return [...fromParams, ...fromCount];
}
