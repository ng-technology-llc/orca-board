const LINUX_USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/u;
const MACHINE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const REMOTE_HOST_RE = /^[A-Za-z0-9._@-]{1,128}$/u;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/u;
const IPV6_RE = /^[0-9a-fA-F:]{2,45}$/u;
const NOREPLY_EMAIL_RE = /^\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com$/u;

export interface HostFrontGateEndpoint {
  readonly ip: string;
  readonly port: number;
  readonly family: "ipv4" | "ipv6";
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

function parsePortString(raw: string): number | null {
  if (!/^\d{1,5}$/u.test(raw)) return null;
  const port = Number.parseInt(raw, 10);
  return isValidBackendPort(port) ? port : null;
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
    if (port === null || !IPV6_RE.test(ip) || !ip.includes(":")) return null;
    return { ip, port, family: "ipv6" };
  }
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx <= 0) return null;
  const ip = trimmed.slice(0, colonIdx);
  const port = parsePortString(trimmed.slice(colonIdx + 1));
  if (port === null || !isValidIpv4Address(ip)) return null;
  return { ip, port, family: "ipv4" };
}
