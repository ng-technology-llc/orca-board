import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { buildHardenedHerdrViaCommand } from "./via-command.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

const FAKE_SSH = String.raw`#!/bin/bash
# Mimics OpenSSH: drops options and the host, joins the rest with spaces,
# and lets the remote login shell parse that single line again.
while [ $# -gt 0 ]; do
  case "$1" in
    -o|-p|-i|-l|-F|-J|-E|-c|-m|-b|-D|-L|-R|-W|-S|-O|-Q|-B|-e|-w) shift 2 ;;
    -*) shift ;;
    *) break ;;
  esac
done
shift
exec bash -c "$*"
`;

function fakeSudo(logPath: string): string {
  return [
    "#!/bin/bash",
    'user=""',
    "while [ $# -gt 0 ]; do",
    '  case "$1" in',
    '    -u) user="$2"; shift 2 ;;',
    "    --) shift; break ;;",
    "    -*) shift ;;",
    "    *) break ;;",
    "  esac",
    "done",
    `printf '%s\\n' "$user" >> '${logPath}'`,
    'exec "$@"',
    "",
  ].join("\n");
}

function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

const REMOTE_LINE = `printf '%s|%s|%s|%s\\n' "$USER" "$HOME" "$PWD" "\${PATH%%:*}"`;

function runViaLikeHerdrCore(remoteHost: string | undefined): {
  readonly stdout: string;
  readonly stderr: string;
  readonly sudoUsers: readonly string[];
  readonly aiHome: string;
} {
  const root = mkdtempSync(join(tmpdir(), "orca-via-"));
  tempDirs.push(root);
  const fakeBin = join(root, "bin");
  const aiHome = join(root, "ai-home");
  const ownerHome = join(root, "owner-home");
  const sudoLog = join(root, "sudo-users.log");
  for (const dir of [fakeBin, aiHome, ownerHome]) mkdirSync(dir);
  writeFileSync(sudoLog, "");
  writeFileSync(join(fakeBin, "ssh"), FAKE_SSH, { mode: 0o755 });
  writeFileSync(join(fakeBin, "sudo"), fakeSudo(sudoLog), { mode: 0o755 });
  const via = buildHardenedHerdrViaCommand({
    aiUser: "orca-ai",
    aiHomeDir: aiHome,
    ...(remoteHost !== undefined ? { remoteHost } : {}),
  });
  const res = spawnSync("sh", ["-c", `${via} ${shQuote(REMOTE_LINE)}`], {
    cwd: ownerHome,
    env: { PATH: `${fakeBin}:/usr/bin:/bin`, USER: "remote-owner", HOME: ownerHome },
    encoding: "utf8",
  });
  const sudoUsers = readFileSync(sudoLog, "utf8").split("\n").filter((l) => l.length > 0);
  return { stdout: res.stdout, stderr: res.stderr, sudoUsers, aiHome };
}

it("runs the herdr-core remote line inside the AI account when --via goes through ssh to another machine", () => {
  const { stdout, stderr, sudoUsers, aiHome } = runViaLikeHerdrCore("box2");
  expect({ stdout, commandNotFound: stderr.includes("not found") }).toEqual({
    stdout: `orca-ai|${aiHome}|${aiHome}|${aiHome}/.local/bin\n`,
    commandNotFound: false,
  });
  expect(sudoUsers).toEqual(["orca-ai"]);
});

it("runs the herdr-core remote line inside the AI account for the local sudo --via", () => {
  const { stdout, sudoUsers, aiHome } = runViaLikeHerdrCore(undefined);
  expect(stdout).toBe(`orca-ai|${aiHome}|${aiHome}|${aiHome}/.local/bin\n`);
  expect(sudoUsers).toEqual(["orca-ai"]);
});
