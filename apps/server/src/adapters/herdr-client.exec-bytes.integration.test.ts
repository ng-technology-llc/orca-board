// #180-1 acceptance, criterion 1: HerdrClient decodes the base64 that herdr-core puts on the wire into raw bytes.
// Starts a fake hc process that answers machine.exec the way real hc 0.1.23 does:
// `hc exec --json -- sh -c "printf 'hi\000\377\376'; printf 'e\377' >&2"` prints
// {"code":0,"ms":57,"signal":null,"stderr":"Zf8=","stdout":"aGkA//4=","timed_out":false,"truncated":false}.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createHerdrClient } from "./herdr-client.ts";
import { createNoopLogger } from "./logger.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

// Not valid UTF-8 on purpose: NUL, 0xff and 0xfe do not survive a round trip through a JS string.
const STDOUT_BYTES = Buffer.from([0x68, 0x69, 0x00, 0xff, 0xfe, 0x0a, 0xc3, 0x28, 0x80]);
const STDERR_BYTES = Buffer.from([0x65, 0x00, 0xff, 0xfe, 0x7f]);

function writeFakeHc(dir: string): string {
  const binPath = join(dir, "fake-hc");
  const script = [
    "#!/usr/bin/env node",
    'import { createInterface } from "node:readline";',
    `const stdoutB64 = ${JSON.stringify(STDOUT_BYTES.toString("base64"))};`,
    `const stderrB64 = ${JSON.stringify(STDERR_BYTES.toString("base64"))};`,
    "const writeMsg = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const { id, method } = JSON.parse(line);",
    "  if (method === 'machine.exec') {",
    "    writeMsg({ jsonrpc: '2.0', id, result: { code: 0, ms: 4, signal: null, stderr: stderrB64, stdout: stdoutB64, timed_out: false, truncated: false } });",
    "    return;",
    "  }",
    "  writeMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });",
    "});",
  ].join("\n");
  writeFileSync(binPath, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

it("criterion 1: execOnMachine returns stdout and stderr as Buffers holding exactly the bytes the remote program wrote, binary included", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-acc-180-1-"));
  tempDirs.push(dir);
  const client = createHerdrClient({
    bin: writeFakeHc(dir),
    reconnectInitialMs: 20,
    reconnectMaxMs: 100,
    heartbeatTimeoutMs: 10_000,
    logger: createNoopLogger(),
  });
  try {
    const res = await client.execOnMachine({ machineName: "remote1", argv: ["cat", "/srv/blob.bin"], timeoutSeconds: 3 });

    expect(Buffer.isBuffer(res.stdout)).toBe(true);
    expect(Buffer.isBuffer(res.stderr)).toBe(true);
    expect(res.stdout).toEqual(STDOUT_BYTES);
    expect(res.stderr).toEqual(STDERR_BYTES);
    expect(res.code).toBe(0);
    expect(res.timed_out).toBe(false);
  } finally {
    await client.close();
  }
});
