import { expect, it } from "vitest";
import { renderLinuxAdminUndoScript } from "./admin-scripts.ts";
import {
  AI_FIREWALL_BASELINE_UNIT,
  AI_FIREWALL_MARK_BIT,
  AI_FIREWALL_TABLE_NAME,
  renderLinuxFirewallBundle,
} from "./nftables-rules.ts";
import { parseHostFrontGateEndpoint, parseValidOrcaUrl } from "./shell-validation.ts";
import { renderAiAccountProvisionScript } from "./via-command.ts";

it("renders ADR 0018 Linux nftables helper script with skuid output, dual mark, dual-stack blocks, and atomic switch", () => {
  const bundle = renderLinuxFirewallBundle({
    aiUser: "orca-ai",
    backendPort: 47821,
    allowTailscaleDns: true,
    remoteHostFrontGateEndpoints: [
      { ip: "198.51.100.10", port: 443, family: "ipv4" },
      { ip: "2001:db8::10", port: 443, family: "ipv6" },
    ],
  });

  expect(bundle.configFileContent).toContain("AI_USER='orca-ai'");
  expect(bundle.configFileContent).toContain("BACKEND_PORT=47821");
  expect(bundle.configFileContent).toContain("ALLOW_TAILSCALE_DNS=1");
  expect(bundle.configFileContent).toContain("REMOTE_FRONT_GATE_V4='198.51.100.10:443'");
  expect(bundle.configFileContent).toContain("REMOTE_FRONT_GATE_V6='2001:db8::10|443'");

  const script = bundle.helperScriptContent;
  // Output chain invariants: positive skuid match jumping to dedicated output_ai chain
  expect(script).toContain("type filter hook output priority 300; policy accept;");
  expect(script).toContain("meta skuid %s jump output_ai");
  expect(script).not.toMatch(/meta\s+skuid\s+!=/u);
  expect(script).toContain(`oifname \\"lo\\" meta mark set meta mark | %s ct mark set ct mark | %s accept`);
  expect(script).toContain(`MARK_BIT=${AI_FIREWALL_MARK_BIT}`);
  // Output chain must NOT contain ct state established,related accept
  const outputSection = script.slice(script.indexOf("chain output_ai"), script.indexOf("chain input_ai_lo"));
  expect(outputSection).not.toContain("established,related");
  // Dual-stack private/link-local/CGNAT/ULA/multicast/broadcast/NAT64/on-link sets with auto-merge
  expect(script).toContain("auto-merge");
  expect(script).toContain("224.0.0.0/4");
  expect(script).toContain("255.255.255.255/32");
  expect(script).toContain("fc00::/7");
  expect(script).toContain("ff00::/8");
  expect(script).toContain("64:ff9b::/96");
  expect(script).toContain("ip -6 route show");
  expect(script).toContain("ip -4 route show");
  // Input chain invariants
  expect(script).toContain("type filter hook input priority -300; policy accept;");
  expect(script).toContain("ct state established,related accept");
  expect(script).toContain("meta mark & %s == %s jump input_ai_lo");
  expect(script).toContain("ct mark & %s == %s jump input_ai_lo");
  expect(script).toContain('socket cgroupv2 level 2 \\"%s\\" accept');
  expect(script).toContain("reject with tcp reset");
  expect(script).toContain(`TABLE_NAME='${AI_FIREWALL_TABLE_NAME}'`);
  expect(script).toContain("emit_rules | nft -f -");

  // Boot-time two-stage systemd units
  expect(bundle.baselineUnitContent).toContain("Before=network-pre.target");
  expect(bundle.baselineUnitContent).toContain("baseline");
  expect(bundle.fullUnitTemplateContent).toContain(`After=${AI_FIREWALL_BASELINE_UNIT}`);
  expect(bundle.fullUnitTemplateContent).toContain("user@__AI_UID__.service");
  expect(bundle.fullUnitTemplateContent).toContain("PartOf=user@__AI_UID__.service");
});

it("validates firewall config inputs and host front-gate endpoints strictly", () => {
  expect(() => renderLinuxFirewallBundle({ aiUser: "bad;user", backendPort: 47821 })).toThrow();
  expect(() => renderLinuxFirewallBundle({ aiUser: "orca-ai", backendPort: 0 })).toThrow();
  expect(parseHostFrontGateEndpoint("198.51.100.5:443")).toEqual({ ip: "198.51.100.5", port: 443, family: "ipv4" });
  expect(parseHostFrontGateEndpoint("[2001:db8::5]:443")).toEqual({ ip: "2001:db8::5", port: 443, family: "ipv6" });
  expect(parseHostFrontGateEndpoint("[::::]:443")).toBeNull();
  expect(parseHostFrontGateEndpoint("[2001:db8::1::2]:443")).toBeNull();
  expect(parseHostFrontGateEndpoint("[12345::1]:443")).toBeNull();
  expect(parseHostFrontGateEndpoint("bad-host:443")).toBeNull();
  expect(parseHostFrontGateEndpoint("198.51.100.5:99999")).toBeNull();
});

it("rejects malicious orcaUrl heredoc injection and renders complete undo script cleanup steps", () => {
  expect(parseValidOrcaUrl("http://127.0.0.1:47821")).toEqual({
    origin: "http://127.0.0.1:47821",
    isLoopbackIpv4: true,
    port: 47821,
  });
  expect(parseValidOrcaUrl("http://127.0.0.1:47821\nORCA_AI_CFG_EOF\nid")).toBeNull();
  expect(() =>
    renderAiAccountProvisionScript({
      aiUser: "orca-ai",
      orcaUrl: "http://127.0.0.1:47821\nORCA_AI_CFG_EOF\nid",
    }),
  ).toThrow();

  const provision = renderAiAccountProvisionScript({
    aiUser: "orca-ai",
    orcaUrl: "http://127.0.0.1:49123",
  });
  expect(provision).toContain("port = 49123");
  expect(provision).toContain("front-gate.env");

  const undo = renderLinuxAdminUndoScript({ aiUser: "orca-ai", ownerUser: "alice" });
  expect(undo).toContain('pgrep -u "$AI_USER"');
  expect(undo).toContain('pkill -KILL -u "$AI_USER"');
  expect(undo).toContain('elif [ "$REMOVE_HOME" = "1" ]');
  expect(undo).toContain('chmod "$ORIG_MODE" "$OWNER_HOME"');
});
