import { expect, it } from "vitest";
import {
  renderLinuxAdminSetupScript,
  renderLinuxAdminUndoScript,
} from "./admin-scripts.ts";

it("generates auditable Linux admin setup and matching undo scripts with zero hardcoded host paths", () => {
  const setup = renderLinuxAdminSetupScript({
    aiUser: "orca-ai",
    ownerUser: "alice",
    backendPort: 47821,
  });
  expect(setup).toContain("useradd -m -s /bin/bash");
  expect(setup).toContain("passwd -l");
  expect(setup).toContain("DenyUsers %s");
  expect(setup).toContain("loginctl enable-linger");
  expect(setup).toContain('printf "%s ALL=(%s) NOPASSWD: ALL\\n" "$OWNER_USER" "$AI_USER"');
  expect(setup).toContain("visudo -cf");
  expect(setup).toContain('chmod 0700 "$OWNER_HOME"');
  expect(setup).toContain("orca-ai-firewall-baseline.service");
  expect(setup).toContain("orca-ai-firewall.service");
  expect(setup).toContain("/usr/local/sbin/orca-ai-firewall baseline");
  expect(setup).toContain("/usr/local/sbin/orca-ai-firewall full");

  const undo = renderLinuxAdminUndoScript({ aiUser: "orca-ai", ownerUser: "alice" });
  expect(undo).toContain("systemctl disable --now orca-ai-firewall.service orca-ai-firewall-baseline.service");
  expect(undo).toContain("nft delete table inet orca_ai_egress");
  expect(undo).toContain("rm -f '/etc/sudoers.d/90-orca-ai'");
  expect(undo).toContain("rm -f '/etc/ssh/sshd_config.d/90-orca-ai-deny.conf'");
  expect(undo).toContain("loginctl disable-linger");
  expect(undo).toContain("userdel");
  expect(undo).toContain("--remove-home");
});

it("rejects identical owner/AI accounts and unsafe usernames", () => {
  expect(() =>
    renderLinuxAdminSetupScript({ aiUser: "alice", ownerUser: "alice", backendPort: 47821 }),
  ).toThrow(/must differ/u);
  expect(() =>
    renderLinuxAdminSetupScript({ aiUser: "root;rm", ownerUser: "alice", backendPort: 47821 }),
  ).toThrow(/Invalid AI account/u);
  expect(() =>
    renderLinuxAdminUndoScript({ aiUser: "orca-ai", ownerUser: "bad user" }),
  ).toThrow(/Invalid username/u);
});
