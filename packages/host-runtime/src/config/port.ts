import {
  ORCA_PORT_ENV,
  readNonEmptyEnv,
  type ResolvedRuntimePaths,
} from "../paths/data-locations.ts";

export type PortPurpose = "listen" | "connect";

export type PortSource =
  | "cli_flag"
  | "env"
  | "config_file"
  | "isolated_default"
  | "default";

export type InvalidPortSource = "cli_flag" | "env" | "config_file";

export interface ResolveRuntimePortOptions {
  readonly purpose: PortPurpose;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly paths: Pick<ResolvedRuntimePaths, "isolated" | "defaultPort">;
  readonly portOverride?: string;
  readonly filePort?: number | null;
  readonly defaultPort?: number;
}

export type ResolveRuntimePortResult =
  | { readonly ok: true; readonly port: number; readonly source: PortSource }
  | { readonly ok: false; readonly source: InvalidPortSource; readonly rawValue: string };

const POSITIVE_NO_LEADING_ZERO = /^[1-9][0-9]{0,4}$/u;

export function parsePortValue(raw: string, purpose: PortPurpose): number | null {
  const trimmed = raw.trim();
  if (trimmed === "0") {
    return purpose === "listen" ? 0 : null;
  }
  if (!POSITIVE_NO_LEADING_ZERO.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return parsed >= 1 && parsed <= 65535 ? parsed : null;
}

export function isValidPortNumber(port: number, purpose: PortPurpose): boolean {
  if (!Number.isInteger(port) || port > 65535) {
    return false;
  }
  return purpose === "listen" ? port >= 0 : port >= 1;
}

export function resolveRuntimePort(
  options: ResolveRuntimePortOptions,
): ResolveRuntimePortResult {
  if (options.portOverride !== undefined) {
    const parsed = parsePortValue(options.portOverride, options.purpose);
    return parsed !== null
      ? { ok: true, port: parsed, source: "cli_flag" }
      : { ok: false, source: "cli_flag", rawValue: options.portOverride.trim() };
  }

  const envRaw = readNonEmptyEnv(options.env, ORCA_PORT_ENV);
  if (envRaw !== undefined) {
    const parsed = parsePortValue(envRaw, options.purpose);
    return parsed !== null
      ? { ok: true, port: parsed, source: "env" }
      : { ok: false, source: "env", rawValue: envRaw };
  }

  if (options.filePort !== undefined && options.filePort !== null) {
    return isValidPortNumber(options.filePort, options.purpose)
      ? { ok: true, port: options.filePort, source: "config_file" }
      : { ok: false, source: "config_file", rawValue: String(options.filePort) };
  }

  if (options.paths.isolated) {
    return { ok: true, port: options.paths.defaultPort, source: "isolated_default" };
  }

  return {
    ok: true,
    port: options.defaultPort ?? options.paths.defaultPort,
    source: "default",
  };
}
