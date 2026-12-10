import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConversationSessionIdSchema } from "@orca-board/contract";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";

export interface Seg3FixturePaths {
  readonly orcaHome: string;
  readonly workDir: string;
  readonly stagedDir: string;
  readonly convFile: string;
  readonly fakeHcBin: string;
  readonly sessionLocator: SessionLocatorPort;
}

function buildTerminals(workDir: string) {
  return [
    {
      address: "t1", name: "claude-live", labels: {}, argv: ["claude"], cwd: workDir, state: "live",
      created_ms: Date.parse("2026-12-07T10:00:00.000Z"), title: "", turn: 1, reported: true, pid: process.pid,
      status: { state: "working", app: "claude-code", msg: "Editing files" },
      status_ms: Date.parse("2026-12-07T10:01:00.000Z"),
      foreground: { pid: process.pid, name: "claude", argv: ["claude"], cwd: workDir },
    },
    {
      address: "t2", name: "agy-wait", labels: {}, argv: ["agy"], cwd: workDir, state: "live",
      created_ms: Date.parse("2026-12-07T10:00:05.000Z"), title: "", turn: 1, reported: true, pid: 200,
      status: { state: "blocked", kind: "permission", app: "antigravity", msg: "Approve deploy" },
      status_ms: Date.parse("2026-12-07T10:00:06.000Z"),
      foreground: { pid: 201, name: "agy", argv: ["agy"], cwd: workDir },
    },
    {
      address: "t3", name: "claude-unreported", labels: {}, argv: ["claude"], cwd: workDir, state: "live",
      created_ms: Date.parse("2026-12-07T10:00:08.000Z"), title: "Claude Code", turn: 0, reported: false, pid: 210,
      status: null, status_ms: Date.parse("2026-12-07T10:00:08.000Z"),
      foreground: { pid: 211, name: "claude", argv: ["claude"], cwd: workDir },
    },
    {
      address: "t4", name: "dev-shell", labels: {}, argv: ["zsh"], cwd: workDir, state: "live",
      created_ms: Date.parse("2026-12-07T10:00:10.000Z"), title: "zsh work", turn: 0, reported: false, pid: 220,
      status: null,
      foreground: { pid: 221, name: "/usr/bin/htop", argv: ["htop"], cwd: workDir },
    },
  ];
}

function buildConversationJsonl(): string {
  const lines: string[] = [];
  for (let i = 1; i <= 55; i += 1) {
    lines.push(
      JSON.stringify({
        type: "assistant",
        timestamp: `2026-12-07T10:00:${String(i % 60).padStart(2, "0")}.000Z`,
        message: { content: [{ type: "text", text: `History message #${String(i)}` }] },
      }),
    );
  }
  lines.push(
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-07T10:01:00.000Z",
      message: {
        content: [
          { type: "thinking", thinking: "Internal reasoning hidden by default" },
          {
            type: "tool_use",
            id: "toolu_edit_1",
            name: "Edit",
            input: {
              file_path: "src/demo.ts",
              old_string: "const oldVal = 1;\n",
              new_string: "const newVal = 2;\n",
            },
          },
        ],
      },
    }),
  );
  const longOutput = `LONG_TOOL_HEADER\n${"x".repeat(17_000)}\nLONG_TOOL_TAIL_MARKER`;
  lines.push(
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-07T10:01:02.000Z",
      message: {
        content: [{ type: "tool_result", tool_use_id: "toolu_edit_1", content: longOutput }],
      },
    }),
  );
  lines.push(
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-07T10:01:05.000Z",
      message: { content: [{ type: "text", text: "Ready for review" }] },
    }),
  );
  return `${lines.join("\n")}\n`;
}

function writeFakeHcBin(
  dir: string,
  workDir: string,
  stagedDir: string,
  convFile: string,
): string {
  const binPath = join(dir, "fake-hc-board-seg3");
  const countFile = join(dir, "send-count.txt");
  const script = [
    "#!/usr/bin/env node",
    'import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";',
    'import { join } from "node:path";',
    `const terminals = ${JSON.stringify(buildTerminals(workDir))};`,
    `const stagedDir = ${JSON.stringify(stagedDir)};`,
    `const convFile = ${JSON.stringify(convFile)};`,
    `const countFile = ${JSON.stringify(countFile)};`,
    "let framed = false, buf = Buffer.alloc(0), nextCh = 1;",
    "const sendFrame = (ch, kind, payload) => { const h = Buffer.alloc(9); h.writeUInt32LE(ch, 0); h.writeUInt8(kind, 4); h.writeUInt32LE(payload.length, 5); process.stdout.write(Buffer.concat([h, payload])); };",
    "const send = (obj) => { const s = JSON.stringify(obj); if (framed) sendFrame(0, 0, Buffer.from(s, 'utf8')); else process.stdout.write(s + '\\n'); };",
    "const screenText = '\\u001b[32mPLAIN_TERMINAL_SCREEN_OK\\u001b[0m\\r\\n10%\\r100% done\\r\\nCLEAN_BIDI\\r\\nSYM: ⏺⎿⠋⏺⎿⠋|\\r\\nASC: 123456|\\r\\n';",
    "const handleRpc = ({ id, method, params }) => {",
    "  if (method === 'hello') { const want = params?.framed === true; process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { framed: want, version: '0.1.23', generation: 1, features: ['framed', 'attach', 'resize_notifications'], methods: ['hello', 'terminal.attach', 'terminal.list', 'terminal.read', 'events.subscribe', 'machine.list', 'terminal.send', 'terminal.put', 'terminal.interrupt'] } }) + '\\n'); framed = want; return; }",
    "  if (method === 'events.subscribe') return send({ jsonrpc: '2.0', id, result: { seq: 1, terminals } });",
    "  if (method === 'terminal.list') return send({ jsonrpc: '2.0', id, result: { terminals, hidden_finished: 0, machines: [] } });",
    "  if (method === 'machine.list') return send({ jsonrpc: '2.0', id, result: { machines: [] } });",
    "  if (method === 'terminal.read') return send({ jsonrpc: '2.0', id, result: { text: screenText, complete: true, how: 'screen', why: null } });",
    "  if (method === 'terminal.attach') { const ch = nextCh++; const t = terminals.find((x) => x.address === params?.terminal) ?? terminals[0]; send({ jsonrpc: '2.0', id, result: { channel: ch, resize_notifications: true, automatic_input: true, terminal: { ...t, cols: 80, rows: 24 } } }); sendFrame(ch, 0, Buffer.from(screenText, 'utf8')); return; }",
    "  if (method === 'terminal.put') { const p = join(stagedDir, params.name); const b = Buffer.from(params.data, 'base64'); writeFileSync(p, b); return send({ jsonrpc: '2.0', id, result: { path: p, bytes: b.length } }); }",
    "  if (method === 'terminal.send') { const prev = existsSync(countFile) ? Number.parseInt(readFileSync(countFile, 'utf8'), 10) : 0; const next = prev + 1; writeFileSync(countFile, String(next), 'utf8'); if (next === 1) { appendFileSync(convFile, JSON.stringify({ type: 'user', message: { content: params.text } }) + '\\n'); return send({ jsonrpc: '2.0', id, result: { started: true, status: 'working', turn: 2 } }); } return send({ jsonrpc: '2.0', id, result: { started: false, status: 'working', turn: 2 } }); }",
    "  if (method === 'terminal.interrupt') return send({ jsonrpc: '2.0', id, result: { outcome: 'stopped', key: 'ctrl-c' } });",
    "};",
    "process.stdin.on('data', (chunk) => {",
    "  buf = Buffer.concat([buf, chunk]);",
    "  while (!framed) { const nl = buf.indexOf(10); if (nl < 0) return; const line = buf.subarray(0, nl).toString('utf8').trim(); buf = buf.subarray(nl + 1); if (line) handleRpc(JSON.parse(line)); }",
    "  while (buf.length >= 9) { const len = buf.readUInt32LE(5); if (buf.length < 9 + len) return; const ch = buf.readUInt32LE(0), kind = buf.readUInt8(4), payload = buf.subarray(9, 9 + len); buf = buf.subarray(9 + len); if (ch === 0 && kind === 0) handleRpc(JSON.parse(payload.toString('utf8'))); else if (kind === 2) sendFrame(ch, 2, Buffer.alloc(0)); }",
    "});",
  ].join("\n");
  writeFileSync(binPath, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

export function createSeg3E2eFixture(rootDir: string): Seg3FixturePaths {
  const orcaHome = join(rootDir, "orca-home");
  const workDir = join(rootDir, "demo-repo");
  const stagedDir = join(rootDir, "staged");
  mkdirSync(workDir, { recursive: true });
  mkdirSync(stagedDir, { recursive: true });
  const convFile = join(rootDir, "sess-seg3-1.jsonl");
  writeFileSync(convFile, buildConversationJsonl(), "utf8");
  const fakeHcBin = writeFakeHcBin(rootDir, workDir, stagedDir, convFile);
  const sessionLocator: SessionLocatorPort = {
    locate: (target) =>
      Promise.resolve(
        target.rootPid === process.pid
          ? {
              kind: "located",
              session: {
                provider: "claude_code",
                sessionId: ConversationSessionIdSchema.parse("sess-seg3-1"),
                filePath: convFile,
                fullFilePath: null,
                fileExists: true,
              },
            }
          : { kind: "empty" },
      ),
  };
  return { orcaHome, workDir, stagedDir, convFile, fakeHcBin, sessionLocator };
}
