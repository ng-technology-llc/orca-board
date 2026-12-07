import type { FrontGateFinding } from "@orca-board/contract";
import type { ScanLabeledLine } from "../../adapters/front-gate/outbound-types.ts";

export interface HomeAndHostScanContext {
  readonly homeDir: string;
  readonly hostnames: readonly string[];
}

export interface EmailScanContext {
  readonly ownerEmails: readonly string[];
  readonly allowedEmails?: readonly string[];
}

const GENERIC_HOME_PATH_RE =
  /(?:^|[\s"'`(=:,;[\]{}])(\/home\/[A-Za-z0-9._-]+|\/Users\/[A-Za-z0-9._-]+|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+)/gu;
const TAILSCALE_DOMAIN_RE = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]+)*\.ts\.net\b/giu;
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?![A-Za-z0-9._%+-])/gu;
const NOREPLY_EMAIL_RE = /^(?:[1-9]\d*\+)?[A-Za-z0-9-]+@users\.noreply\.github\.com$/iu;
const GIT_SSH_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "ssh.dev.azure.com",
]);
const RESERVED_EXAMPLE_DOMAINS: ReadonlySet<string> = new Set([
  "example.com",
  "example.org",
  "example.net",
]);
const RESERVED_EXAMPLE_SUFFIXES = [".example", ".invalid", ".test"] as const;
const REDACTED_INTERNAL_ADDR = "[REDACTED_INTERNAL_ADDR]";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function buildHostnamePatterns(hostnames: readonly string[]): readonly RegExp[] {
  const unique = new Set<string>();
  for (const raw of hostnames) {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length >= 3 && trimmed !== "localhost") {
      unique.add(trimmed);
      const short = trimmed.split(".")[0];
      if (short !== undefined && short.length >= 3 && short !== "localhost") {
        unique.add(short);
      }
    }
  }
  return [...unique].map(
    (name) => new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(name)}(?![A-Za-z0-9_-])`, "iu"),
  );
}

function normalizeHomePrefixes(homeDir: string): readonly string[] {
  const trimmed = homeDir.trim().replace(/[\\/]+$/u, "");
  if (trimmed.length < 2) return [];
  const posixForm = trimmed.replaceAll("\\", "/");
  const winForm = trimmed.replaceAll("/", "\\");
  return posixForm === winForm ? [posixForm] : [posixForm, winForm];
}

function lineMatchesHomeOrHost(
  text: string,
  homePrefixes: readonly string[],
  hostPatterns: readonly RegExp[],
): boolean {
  for (const prefix of homePrefixes) {
    if (text.includes(prefix)) return true;
  }
  GENERIC_HOME_PATH_RE.lastIndex = 0;
  if (GENERIC_HOME_PATH_RE.test(text)) return true;
  TAILSCALE_DOMAIN_RE.lastIndex = 0;
  if (TAILSCALE_DOMAIN_RE.test(text)) return true;
  for (const pattern of hostPatterns) {
    if (pattern.test(text)) return true;
  }
  return false;
}

export function scanHomePathsAndHostnames(
  lines: readonly ScanLabeledLine[],
  context: HomeAndHostScanContext,
): readonly FrontGateFinding[] {
  const homePrefixes = normalizeHomePrefixes(context.homeDir);
  const hostPatterns = buildHostnamePatterns(context.hostnames);
  const findings: FrontGateFinding[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    if (line.text.length === 0) continue;
    if (lineMatchesHomeOrHost(line.text, homePrefixes, hostPatterns) && !seen.has(line.location)) {
      seen.add(line.location);
      findings.push({
        category: "home_path_or_hostname",
        location: line.location,
        allowable: true,
      });
    }
  }
  return findings;
}

function isReservedExampleDomain(domain: string): boolean {
  if (RESERVED_EXAMPLE_DOMAINS.has(domain)) return true;
  return RESERVED_EXAMPLE_SUFFIXES.some((suffix) => domain.endsWith(suffix));
}

function isAllowedEmailCandidate(
  email: string,
  lineText: string,
  matchEndIndex: number,
  allowedSet: ReadonlySet<string>,
): boolean {
  const lower = email.toLowerCase();
  if (allowedSet.has(lower)) return true;
  if (NOREPLY_EMAIL_RE.test(lower)) return true;
  const atIdx = lower.indexOf("@");
  const local = atIdx > 0 ? lower.slice(0, atIdx) : "";
  const domain = atIdx > 0 ? lower.slice(atIdx + 1) : "";
  if (isReservedExampleDomain(domain)) return true;
  if (local === "git" && GIT_SSH_HOSTS.has(domain) && lineText[matchEndIndex] === ":") {
    return true;
  }
  return false;
}

function lineContainsDisallowedEmail(
  text: string,
  ownerEmails: readonly string[],
  allowedSet: ReadonlySet<string>,
): boolean {
  const lowerText = text.toLowerCase();
  for (const ownerEmail of ownerEmails) {
    if (ownerEmail.length > 0 && lowerText.includes(ownerEmail)) return true;
  }
  for (const match of text.matchAll(EMAIL_RE)) {
    const candidate = match[1];
    if (candidate === undefined) continue;
    const matchIndex = match.index;
    const endIdx = matchIndex + candidate.length;
    if (!isAllowedEmailCandidate(candidate, text, endIdx, allowedSet)) {
      return true;
    }
  }
  return false;
}

export function scanEmails(
  lines: readonly ScanLabeledLine[],
  context: EmailScanContext,
): readonly FrontGateFinding[] {
  const ownerEmails = context.ownerEmails
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0);
  const allowedSet = new Set(
    (context.allowedEmails ?? []).map((e) => e.trim().toLowerCase()).filter((e) => e.length > 0),
  );
  const findings: FrontGateFinding[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    if (line.text.length === 0) continue;
    if (lineContainsDisallowedEmail(line.text, ownerEmails, allowedSet) && !seen.has(line.location)) {
      seen.add(line.location);
      findings.push({
        category: "email",
        location: line.location,
        allowable: true,
      });
    }
  }
  return findings;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  const [a, b, c, d] = nums;
  if (
    a === undefined || b === undefined || c === undefined || d === undefined ||
    nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return false;
  }
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  // RFC 6598 shared carrier-grade NAT / Tailscale IPv4 range (64..127 in octet 2)
  return a === 100 && b >= 64 && b <= 127;
}

const INTERNAL_URL_RE = /\bhttps?:\/\/([^\s/:'"`<>)\]]+)(?::\d{1,5})?(?:\/[^\s"'`<>)\]]*)?/giu;
const BARE_IPV4_RE = /\b(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?\b/gu;
const BARE_PRIVATE_IPV6_RE = /(?:\[(?:(?:fc|fd|fe[89ab])[0-9a-f:]+|::1)\]|(?<![0-9a-f:])(?:(?:fc|fd|fe[89ab])[0-9a-f]{2}:[0-9a-f:]+|::1)(?![0-9a-f:]))(?::\d{1,5})?/giu;
const INTERNAL_HOST_RE = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9-]+)*\.(?:ts\.net|local|internal|lan|home\.arpa|intranet|corp)(?::\d{1,5})?\b/giu;
const LOCALHOST_HOST_RE = /\blocalhost(?::\d{1,5})?\b/giu;

function isInternalHost(host: string, extraHosts: ReadonlySet<string>): boolean {
  const lower = host.replace(/^\[|\]$/gu, "").toLowerCase();
  if (lower === "localhost" || lower === "::1") return true;
  if (extraHosts.has(lower)) return true;
  if (isPrivateIpv4(lower)) return true;
  if (/^(?:fc|fd|fe[89ab])[0-9a-f]{2}:/iu.test(lower)) return true;
  return /\.(?:ts\.net|local|internal|lan|home\.arpa|intranet|corp)$/iu.test(lower);
}

function scrubInternalAddressesText(
  text: string,
  extraPrivateHosts?: readonly string[],
): string {
  const extraSet = new Set(
    (extraPrivateHosts ?? [])
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h.length > 0),
  );
  let out = text.replace(INTERNAL_URL_RE, (full, host: string) =>
    isInternalHost(host, extraSet) ? REDACTED_INTERNAL_ADDR : full,
  );
  out = out.replace(BARE_IPV4_RE, (full, ip: string) =>
    isPrivateIpv4(ip) ? REDACTED_INTERNAL_ADDR : full,
  );
  out = out.replace(BARE_PRIVATE_IPV6_RE, REDACTED_INTERNAL_ADDR);
  out = out.replace(INTERNAL_HOST_RE, REDACTED_INTERNAL_ADDR);
  out = out.replace(LOCALHOST_HOST_RE, REDACTED_INTERNAL_ADDR);
  for (const extra of extraSet) {
    if (extra.length >= 3) {
      const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(extra)}(?::\\d{1,5})?(?![A-Za-z0-9_-])`, "giu");
      out = out.replace(pattern, REDACTED_INTERNAL_ADDR);
    }
  }
  return out;
}

export function scrubInternalAddresses(
  value: unknown,
  extraPrivateHosts?: readonly string[],
): unknown {
  if (typeof value === "string") {
    return scrubInternalAddressesText(value, extraPrivateHosts);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubInternalAddresses(item, extraPrivateHosts));
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubInternalAddresses(v, extraPrivateHosts);
    }
    return out;
  }
  return value;
}
