import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { renderLinuxAdminSetupScript, renderLinuxAdminUndoScript } from "./admin-scripts.ts";

const AI_USER = "orca-ai";
const OWNER_USER = "alice";
const AI_UID = "1500";
const SAVED_OWNER_HOME_MODE = "755";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const SAFE_REAL_TOOLS = [
  "bash", "sh", "awk", "sed", "tr", "cut", "grep", "xargs", "head", "tail", "cat",
  "sort", "uniq", "wc", "basename", "dirname", "env", "printf", "true", "false", "seq",
];

const FAKE_TOOLS = [
  "userdel", "pkill", "pgrep", "loginctl", "systemctl", "nft", "crontab", "atq", "atrm", "chmod", "chown",
  "rm", "rmdir", "mkdir", "mv", "cp", "find", "kill", "killall", "usermod", "passwd", "sshd", "sleep", "orca-ai-firewall",
];

function fakeToolBody(name: string, sandbox: string): string {
  const log = `printf '%s\\n' "${name} $*" >> '${join(sandbox, "calls.log")}'`;
  const behaviors: Readonly<Record<string, string>> = {
    pgrep: "exit 1",
    atq: `printf '7\\tTue Dec  8 09:00:00 2026 a ${AI_USER}\\n9\\tTue Dec  8 09:00:00 2026 a ${OWNER_USER}\\n'`,
    crontab: `case "$*" in *-l*) echo '* * * * * true' ;; esac`,
    userdel: `if [ -e '${join(sandbox, "userdel-fails")}' ]; then echo "userdel: user ${AI_USER} is currently used by process 4242" >&2; exit 8; fi`,
  };
  return `#!/bin/bash\n${log}\n${behaviors[name] ?? "exit 0"}\n`;
}

interface UndoSandbox {
  readonly sandbox: string;
  readonly ownerHome: string;
  readonly run: () => { readonly status: number | null; readonly calls: readonly string[] };
}

function writeIdentityFakes(fakeBin: string, ownerHome: string, aiHome: string): void {
  writeFileSync(
    join(fakeBin, "id"),
    `#!/bin/bash\ncase "$*" in "-u") echo 0 ;; "-u ${AI_USER}") echo ${AI_UID} ;; "-u ${OWNER_USER}") echo 1000 ;; "-u "*) exit 1 ;; *) echo 0 ;; esac\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(fakeBin, "getent"),
    `#!/bin/bash\ncase "$2" in ${AI_USER}) echo '${AI_USER}:x:${AI_UID}:${AI_UID}::${aiHome}:/bin/bash' ;; ${OWNER_USER}) echo '${OWNER_USER}:x:1000:1000::${ownerHome}:/bin/bash' ;; *) exit 2 ;; esac\n`,
    { mode: 0o755 },
  );
}

function prepareUndoSandbox(): UndoSandbox {
  const sandbox = mkdtempSync(join(tmpdir(), "orca-undo-"));
  tempDirs.push(sandbox);
  const fakeBin = join(sandbox, "fake-bin");
  const safeBin = join(sandbox, "safe-bin");
  const etcDir = join(sandbox, "etc-orca-board");
  const ownerHome = join(sandbox, "owner-home");
  const aiHome = join(sandbox, "ai-home");
  for (const dir of [fakeBin, safeBin, etcDir, ownerHome, aiHome]) mkdirSync(dir);
  writeFileSync(join(etcDir, "owner-home-mode.orig"), `${SAVED_OWNER_HOME_MODE}\n`);
  for (const tool of SAFE_REAL_TOOLS) {
    const real = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    symlinkSync(real, join(safeBin, tool));
  }
  for (const tool of FAKE_TOOLS) writeFileSync(join(fakeBin, tool), fakeToolBody(tool, sandbox), { mode: 0o755 });
  writeIdentityFakes(fakeBin, ownerHome, aiHome);
  const handler = join(sandbox, "not-found-handler.sh");
  writeFileSync(handler, `command_not_found_handle() { printf '%s\\n' "UNKNOWN $*" >> '${join(sandbox, "calls.log")}'; return 0; }\n`);
  const script = renderLinuxAdminUndoScript({ aiUser: AI_USER, ownerUser: OWNER_USER })
    .replaceAll("/usr/local/sbin/orca-ai-firewall", "orca-ai-firewall")
    .replaceAll("/etc/orca-board", etcDir);
  const scriptPath = join(sandbox, "orca-ai-undo.sh");
  writeFileSync(scriptPath, script, { mode: 0o700 });
  const run = (): { readonly status: number | null; readonly calls: readonly string[] } => {
    const res = spawnSync(join(safeBin, "bash"), [scriptPath], {
      env: { PATH: `${fakeBin}:${safeBin}`, BASH_ENV: handler, HOME: sandbox },
      encoding: "utf8",
    });
    const logPath = join(sandbox, "calls.log");
    const calls = existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter((l) => l.length > 0) : [];
    return { status: res.status, calls };
  };
  return { sandbox, ownerHome, run };
}

const STOP_AI_PROCESS_RE = new RegExp(
  `^(?:pkill|killall|kill)\\b|^loginctl (?:terminate-user|kill-user) |^systemctl (?:stop|kill) "?user@${AI_UID}`,
  "u",
);
const REMOVE_FIREWALL_RE = /^nft (?:delete|flush) table inet orca_ai_egress|^systemctl (?:disable|stop) .*orca-ai-firewall|^orca-ai-firewall remove/u;

it("removes the AI account's crontab and only the AI account's at jobs during undo", () => {
  const { calls } = prepareUndoSandbox().run();
  const crontabRemoved = calls.some(
    (c) => (/^crontab\b.*\s-r\b/u.test(c) && c.includes(`-u ${AI_USER}`)) || /^(?:rm|find)\b.*\/var\/spool\/cron\/crontabs/u.test(c),
  );
  const atRemoved = calls.some(
    (c) => (/^atrm\b/u.test(c) && /\b7\b/u.test(c)) || /^(?:rm|find)\b.*\/var\/spool\/cron\/atjobs/u.test(c),
  );
  expect({ crontabRemoved, atRemoved }).toEqual({ crontabRemoved: true, atRemoved: true });
  expect(calls.filter((c) => /^atrm\b/u.test(c) && /\b9\b/u.test(c))).toEqual([]);
});

it("keeps the firewall and the locked owner home and exits non-zero when userdel fails halfway through undo", () => {
  const box = prepareUndoSandbox();
  writeFileSync(join(box.sandbox, "userdel-fails"), "");
  const { status, calls } = box.run();
  expect(status).not.toBe(0);
  expect(calls.filter((c) => c.startsWith("chmod ") && c.includes(box.ownerHome))).toEqual([]);
  expect(calls.filter((c) => REMOVE_FIREWALL_RE.test(c))).toEqual([]);
});

it("stops AI processes before tearing down the firewall during undo", () => {
  const { calls } = prepareUndoSandbox().run();
  const firstStop = calls.findIndex((c) => STOP_AI_PROCESS_RE.test(c));
  const firstFirewallRemoval = calls.findIndex((c) => REMOVE_FIREWALL_RE.test(c));
  expect(firstStop).toBeGreaterThanOrEqual(0);
  expect(firstFirewallRemoval).toBeGreaterThanOrEqual(0);
  expect(firstStop).toBeLessThan(firstFirewallRemoval);
});

it("applies the firewall in setup before enabling linger or starting the AI user manager", () => {
  const lines = renderLinuxAdminSetupScript({ aiUser: AI_USER, ownerUser: OWNER_USER, backendPort: 47821 }).split("\n");
  const firstApply = lines.findIndex(
    (l) => /^\s*\S*orca-ai-firewall (?:baseline|full)\s*$/u.test(l) || /^\s*systemctl (?:start|restart|enable --now) .*orca-ai-firewall/u.test(l),
  );
  const firstLinger = lines.findIndex((l) => /^\s*loginctl enable-linger\b|^\s*systemctl start "?user@/u.test(l));
  expect(firstApply).toBeGreaterThanOrEqual(0);
  expect(firstLinger).toBeGreaterThanOrEqual(0);
  expect(firstApply).toBeLessThan(firstLinger);
});

it("completes a normal undo: deletes the AI account first, then restores the owner home mode and removes the firewall, exiting 0", () => {
  const box = prepareUndoSandbox();
  const { status, calls } = box.run();
  const userdelAt = calls.findIndex((c) => /^userdel\b.*\borca-ai$/u.test(c));
  const chmodAt = calls.indexOf(`chmod ${SAVED_OWNER_HOME_MODE} ${box.ownerHome}`);
  const firewallAt = calls.findIndex((c) => REMOVE_FIREWALL_RE.test(c));
  expect(status).toBe(0);
  expect(userdelAt).toBeGreaterThanOrEqual(0);
  expect(chmodAt).toBeGreaterThan(userdelAt);
  expect(firewallAt).toBeGreaterThan(userdelAt);
});
