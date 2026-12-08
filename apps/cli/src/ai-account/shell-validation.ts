const LINUX_USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/u;
const MACHINE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const REMOTE_HOST_RE = /^[A-Za-z0-9._@-]{1,128}$/u;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/u;
const NOREPLY_EMAIL_RE = /^\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com$/u;

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return /\s/u.test(value);
}

export interface HostFrontGateEndpoint {
  readonly ip: string;
  readonly port: number;
  readonly family: "ipv4" | "ipv6";
}

export interface ParsedOrcaUrl {
  readonly origin: string;
  readonly isLoopbackIpv4: boolean;
  readonly port: number;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function isValidLinuxUsername(name: string): boolean {
  return LINUX_USERNAME_RE.test(name);
}

export function isValidMachineName(name: string): boolean {
  return MACHINE_NAME_RE.test(name);
}

export function isValidBackendPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function isValidRemoteHost(host: string): boolean {
  return REMOTE_HOST_RE.test(host) && !host.startsWith("-");
}

export function isValidGithubNoreplyEmail(email: string): boolean {
  return NOREPLY_EMAIL_RE.test(email.trim());
}

function isValidIpv4Address(ip: string): boolean {
  if (!IPV4_RE.test(ip)) return false;
  return ip.split(".").every((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isInteger(n) && n >= 0 && n <= 255 && String(n) === part;
  });
}

function isValidIpv6Address(ip: string): boolean {
  if (ip.length < 2 || ip.length > 45 || !ip.includes(":") || hasControlOrWhitespace(ip)) {
    return false;
  }
  if (ip.includes("[") || ip.includes("]") || ip.includes("%")) return false;
  try {
    const parsed = new URL(`http://[${ip}]:80`);
    return parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]");
  } catch (err: unknown) {
    if (err instanceof TypeError) return false;
    throw err;
  }
}

function parsePortString(raw: string): number | null {
  if (!/^\d{1,5}$/u.test(raw)) return null;
  const port = Number.parseInt(raw, 10);
  return isValidBackendPort(port) ? port : null;
}

/**
 * Validates an `orcaUrl` strictly before embedding it in generated scripts or
 * config files, rejecting newlines, control characters, credentials, or
 * non-HTTP(S) schemes that could cause heredoc or shell injection.
 */
export function parseValidOrcaUrl(raw: string): ParsedOrcaUrl | null {
  if (raw.length === 0 || raw.length > 256 || hasControlOrWhitespace(raw)) {
    return null;
  }
  if (raw.includes("'") || raw.includes('"') || raw.includes("\\")) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username.length > 0 || parsed.password.length > 0) return null;
    if (parsed.search.length > 0 || parsed.hash.length > 0) return null;
    const port =
      parsed.port.length > 0
        ? parsePortString(parsed.port)
        : parsed.protocol === "https:"
          ? 443
          : 80;
    if (port === null) return null;
    return {
      origin: parsed.origin,
      isLoopbackIpv4: parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost",
      port,
    };
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

/**
 * Parses an explicit host front-gate allowlist endpoint in `ipv4:port` or
 * `[ipv6]:port` form for cross-machine Linux nftables egress rules.
 */
export function parseHostFrontGateEndpoint(
  raw: string,
): HostFrontGateEndpoint | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]:");
    if (closeIdx <= 1) return null;
    const ip = trimmed.slice(1, closeIdx);
    const port = parsePortString(trimmed.slice(closeIdx + 2));
    if (port === null || !isValidIpv6Address(ip)) return null;
    return { ip, port, family: "ipv6" };
  }
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx <= 0) return null;
  const ip = trimmed.slice(0, colonIdx);
  const port = parsePortString(trimmed.slice(colonIdx + 1));
  if (port === null || !isValidIpv4Address(ip)) return null;
  return { ip, port, family: "ipv4" };
}
