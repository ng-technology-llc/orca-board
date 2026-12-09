import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { renderLinuxNftablesHelperScript } from "./nftables-rules.ts";

const AI_UID = "1500";
const AI_USER = "orca-ai";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

interface HostNetworkFixture {
  readonly routes4: readonly string[];
  readonly routes6: readonly string[];
  readonly addrs4: readonly string[];
  readonly addrs6: readonly string[];
}

const PLAIN_HOST: HostNetworkFixture = {
  routes4: [
    "default via 192.168.50.1 dev eth0 proto dhcp src 192.168.50.10 metric 100",
    "192.168.50.0/24 dev eth0 proto kernel scope link src 192.168.50.10 metric 100",
    "198.51.100.0/24 dev eth1 proto kernel scope link src 198.51.100.10",
  ],
  routes6: [
    "2001:db8:1::/64 dev eth0 proto kernel metric 256 pref medium",
    "fe80::/64 dev eth0 proto kernel metric 256 pref medium",
    "default via fe80::1 dev eth0 proto ra metric 100 pref medium",
  ],
  addrs4: [
    "2: eth0    inet 192.168.50.10/24 brd 192.168.50.255 scope global eth0",
    "3: eth1    inet 198.51.100.10/24 brd 198.51.100.255 scope global eth1",
  ],
  addrs6: ["2: eth0    inet6 2001:db8:1::10/64 scope global dynamic mngtmpaddr"],
};

const WIREGUARD_SPLIT_DEFAULT_HOST: HostNetworkFixture = {
  routes4: [
    ...PLAIN_HOST.routes4,
    "0.0.0.0/1 dev wg0 scope link",
    "128.0.0.0/1 dev wg0 scope link",
    "203.0.113.7 via 192.168.50.1 dev eth0",
  ],
  routes6: [...PLAIN_HOST.routes6, "::/1 dev wg0 metric 1024 pref medium", "8000::/1 dev wg0 metric 1024 pref medium"],
  addrs4: [...PLAIN_HOST.addrs4, "5: wg0    inet 10.66.0.2/32 scope global wg0"],
  addrs6: PLAIN_HOST.addrs6,
};

const FAKE_IP_SCRIPT = String.raw`#!/bin/bash
fam=4
[ "$1" = "-4" ] && { fam=4; shift; }
[ "$1" = "-6" ] && { fam=6; shift; }
[ "$1" = "-o" ] && shift
obj="$1"; shift
case "$1" in show|list|ls) shift ;; esac
case "$obj" in
  route|r|ro) file="$FIXTURE_DIR/routes$fam.txt" ;;
  addr|a|address) file="$FIXTURE_DIR/addrs$fam.txt" ;;
  *) exit 0 ;;
esac
f_scope=""; f_proto=""; f_default=0
while [ $# -gt 0 ]; do
  case "$1" in
    scope) f_scope="$2"; shift 2 ;;
    proto) f_proto="$2"; shift 2 ;;
    table|dev|type) shift 2 ;;
    default) f_default=1; shift ;;
    *) shift ;;
  esac
done
while IFS= read -r line; do
  [ -n "$line" ] || continue
  if [ "$obj" = "addr" ] || [ "$obj" = "a" ] || [ "$obj" = "address" ]; then echo "$line"; continue; fi
  if [ "$f_default" = 1 ] && [[ "$line" != default* ]]; then continue; fi
  if [ -n "$f_scope" ]; then
    if [ "$fam" = 6 ]; then [ "$f_scope" = global ] || continue
    elif [ "$f_scope" = link ]; then [[ "$line" == *" scope link"* ]] || continue; line="\${line/ scope link/}"
    else [[ "$line" != *" scope "* ]] || continue; fi
  fi
  if [ -n "$f_proto" ]; then
    if [ "$f_proto" = boot ]; then [[ "$line" != *" proto "* ]] || continue
    else [[ "$line" == *" proto $f_proto"* ]] || continue; line="\${line/ proto $f_proto/}"; fi
  fi
  echo "$line"
done < "$file"
`;

function renderRulesetFor(fixture: HostNetworkFixture): string {
  const dir = mkdtempSync(join(tmpdir(), "orca-nft-host-"));
  tempDirs.push(dir);
  const binDir = join(dir, "bin");
  mkdirSync(binDir);
  const confFile = join(dir, "orca-ai-firewall.conf");
  const captured = join(dir, "ruleset.nft");
  writeFileSync(confFile, `AI_USER='${AI_USER}'\nBACKEND_PORT=47821\nALLOW_TAILSCALE_DNS=0\nREMOTE_FRONT_GATE_V4=''\nREMOTE_FRONT_GATE_V6=''\n`);
  writeFileSync(join(dir, "routes4.txt"), `${fixture.routes4.join("\n")}\n`);
  writeFileSync(join(dir, "routes6.txt"), `${fixture.routes6.join("\n")}\n`);
  writeFileSync(join(dir, "addrs4.txt"), `${fixture.addrs4.join("\n")}\n`);
  writeFileSync(join(dir, "addrs6.txt"), `${fixture.addrs6.join("\n")}\n`);
  writeFileSync(join(binDir, "ip"), FAKE_IP_SCRIPT.replaceAll("\\${", "${"), { mode: 0o755 });
  writeFileSync(join(binDir, "id"), `#!/bin/sh\necho ${AI_UID}\n`, { mode: 0o755 });
  writeFileSync(join(binDir, "nft"), `#!/bin/sh\ncat > '${captured}'\n`, { mode: 0o755 });
  const helperPath = join(dir, "orca-ai-firewall.sh");
  writeFileSync(
    helperPath,
    renderLinuxNftablesHelperScript().replace("CONF_FILE='/etc/orca-board/orca-ai-firewall.conf'", `CONF_FILE='${confFile}'`),
    { mode: 0o755 },
  );
  execFileSync("bash", [helperPath, "full"], {
    env: { PATH: `${binDir}:/usr/bin:/bin`, FIXTURE_DIR: dir },
    stdio: "pipe",
  });
  return readFileSync(captured, "utf8");
}

function parseChains(ruleset: string): ReadonlyMap<string, readonly string[]> {
  const chains = new Map<string, string[]>();
  let current: string[] | null = null;
  for (const raw of ruleset.split("\n")) {
    const line = raw.trim();
    const open = /^chain\s+(\S+)\s*\{$/u.exec(line);
    if (open?.[1] !== undefined) {
      current = [];
      chains.set(open[1], current);
    } else if (line === "}") {
      current = null;
    } else if (current !== null && line.length > 0) {
      current.push(line);
    }
  }
  return chains;
}

type PacketOwner = "ai" | "owner" | "kernel_no_socket";

function skuidOutcome(rule: string, owner: PacketOwner): "match" | "nomatch" | "absent" {
  const m = /meta\s+skuid\s+(!=|==)?\s*"?([\w-]+)"?/u.exec(rule);
  if (m === null) return "absent";
  if (owner === "kernel_no_socket") return "nomatch";
  const valueIsAi = m[2] === AI_UID || m[2] === AI_USER;
  const equal = (owner === "ai") === valueIsAi;
  return (m[1] === "!=" ? !equal : equal) ? "match" : "nomatch";
}

const OTHER_CONDITION_RE = /\b(?:daddr|saddr|oifname|iifname|dport|sport|l4proto|ct state|ct mark &|meta mark &|socket|fib)\b/u;

function reachableRules(
  chains: ReadonlyMap<string, readonly string[]>,
  chainName: string,
  owner: PacketOwner,
  seen: Set<string> = new Set(),
): readonly string[] {
  if (seen.has(chainName)) return [];
  seen.add(chainName);
  const reached: string[] = [];
  for (const rule of chains.get(chainName) ?? []) {
    if (rule.startsWith("type ")) continue;
    const sk = skuidOutcome(rule, owner);
    if (sk === "nomatch") continue;
    reached.push(rule);
    const definite = !OTHER_CONDITION_RE.test(rule);
    const target = /\b(?:jump|goto)\s+(\S+)/u.exec(rule)?.[1];
    if (target !== undefined) reached.push(...reachableRules(chains, target, owner, seen));
    if (definite && /\b(?:accept|drop|reject|goto)\b/u.test(rule)) break;
  }
  return reached;
}

function outputHookChain(chains: ReadonlyMap<string, readonly string[]>): string {
  const found = [...chains.entries()].find(([, rules]) => rules.some((r) => /hook\s+output\b/u.test(r)));
  expect(found).toBeDefined();
  return found?.[0] ?? "";
}

it("only AI-owned packets can reach reject or mark rules; socketless kernel packets and owner packets fall to policy accept", () => {
  const chains = parseChains(renderRulesetFor(PLAIN_HOST));
  const base = outputHookChain(chains);
  const kernelReached = reachableRules(chains, base, "kernel_no_socket");
  const ownerReached = reachableRules(chains, base, "owner");
  expect(kernelReached.filter((r) => /\breject\b/u.test(r))).toEqual([]);
  expect(kernelReached.filter((r) => /\bmark\s+set\b/u.test(r))).toEqual([]);
  expect(ownerReached.filter((r) => /\breject\b|\bmark\s+set\b/u.test(r))).toEqual([]);
});

it("matches the AI uid positively in the output hook chain and keeps every reject out of the base chain", () => {
  const ruleset = renderRulesetFor(PLAIN_HOST);
  const chains = parseChains(ruleset);
  const baseRules = chains.get(outputHookChain(chains)) ?? [];
  expect(ruleset).not.toMatch(/meta\s+skuid\s+!=/u);
  expect(baseRules.filter((r) => /\breject\b/u.test(r))).toEqual([]);
  expect(
    baseRules.some((r) => new RegExp(`meta\\s+skuid\\s+(?:==\\s*)?"?(?:${AI_UID}|${AI_USER})"?\\s.*\\b(?:jump|goto)\\s+\\S+`, "u").test(r)),
  ).toBe(true);
});

it("still sends AI-owned packets through the blocked-set rejects and loopback marking", () => {
  const chains = parseChains(renderRulesetFor(PLAIN_HOST));
  const aiReached = reachableRules(chains, outputHookChain(chains), "ai");
  expect(aiReached.some((r) => r.includes("@blocked_v4") && /\breject\b/u.test(r))).toBe(true);
  expect(aiReached.some((r) => r.includes("@blocked_v6") && /\breject\b/u.test(r))).toBe(true);
  expect(aiReached.some((r) => /oifname\s+"lo"/u.test(r) && /\bmark\s+set\b/u.test(r))).toBe(true);
});

function setElements(ruleset: string, setName: string): readonly string[] {
  const m = new RegExp(`set ${setName} \\{[\\s\\S]*?elements = \\{([^}]*)\\}`, "u").exec(ruleset);
  expect(m).not.toBeNull();
  return (m?.[1] ?? "").split(",").map((e) => e.trim()).filter((e) => e.length > 0);
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, part) => acc * 256 + Number.parseInt(part, 10), 0);
}

function ipv4Covered(elements: readonly string[], ip: string): boolean {
  const target = ipv4ToInt(ip);
  return elements.some((el) => {
    const [net = "", lenRaw = "32"] = el.split("/");
    const len = Number.parseInt(lenRaw, 10);
    const size = 2 ** (32 - len);
    const start = Math.floor(ipv4ToInt(net) / size) * size;
    return target >= start && target < start + size;
  });
}

function ipv6ToBigInt(ip: string): bigint {
  const [head = "", tail = ""] = ip.includes("::") ? ip.split("::") : [ip, ""];
  const headParts = head.length > 0 ? head.split(":") : [];
  const tailParts = tail.length > 0 ? tail.split(":") : [];
  const zeros = Array.from({ length: 8 - headParts.length - tailParts.length }, () => "0");
  return [...headParts, ...zeros, ...tailParts].reduce((acc, part) => (acc << 16n) + BigInt(Number.parseInt(part, 16)), 0n);
}

function ipv6Covered(elements: readonly string[], ip: string): boolean {
  const target = ipv6ToBigInt(ip);
  return elements.some((el) => {
    const [net = "", lenRaw = "128"] = el.split("/");
    const shift = BigInt(128 - Number.parseInt(lenRaw, 10));
    return target >> shift === ipv6ToBigInt(net) >> shift;
  });
}

it("does not put WireGuard 0/1 + 128/1 split-default routes without a gateway into the AI blocked sets", () => {
  const ruleset = renderRulesetFor(WIREGUARD_SPLIT_DEFAULT_HOST);
  const v4 = setElements(ruleset, "blocked_v4");
  const v6 = setElements(ruleset, "blocked_v6");
  expect(v4).not.toContain("0.0.0.0/1");
  expect(v4).not.toContain("128.0.0.0/1");
  expect(["1.1.1.1", "8.8.8.8", "151.101.1.69", "203.0.113.50"].filter((ip) => ipv4Covered(v4, ip))).toEqual([]);
  expect(ipv6Covered(v6, "2606:4700:4700::1111")).toBe(false);
  expect(ipv4Covered(v4, "198.51.100.20")).toBe(true);
  expect(ipv4Covered(v4, "192.168.50.20")).toBe(true);
  expect(ipv4Covered(v4, "192.168.50.1")).toBe(true);
  expect(ipv6Covered(v6, "2001:db8:1::20")).toBe(true);
});

it("keeps blocking on-link LAN subnets and leaves the public internet open on a plain host without VPN", () => {
  const ruleset = renderRulesetFor(PLAIN_HOST);
  const v4 = setElements(ruleset, "blocked_v4");
  const v6 = setElements(ruleset, "blocked_v6");
  expect(ipv4Covered(v4, "198.51.100.20")).toBe(true);
  expect(ipv4Covered(v4, "192.168.50.20")).toBe(true);
  expect(ipv4Covered(v4, "10.1.2.3")).toBe(true);
  expect(ipv4Covered(v4, "8.8.8.8")).toBe(false);
  expect(ipv6Covered(v6, "2001:db8:1::20")).toBe(true);
  expect(ipv6Covered(v6, "fd7a:115c:a1e0::1")).toBe(true);
  expect(ipv6Covered(v6, "2606:4700:4700::1111")).toBe(false);
});
