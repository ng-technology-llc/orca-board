import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationSessionIdSchema, OutputRefIdSchema, hasUnscrubbedHomePath } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { createAgyConversationReader } from "./agy-reader.ts";
import { createClaudeConversationReader } from "./claude-reader.ts";
import type { ParseLineContext } from "./conversation-types.ts";
import { readBackwardJsonlChunk, readIncrementalJsonl } from "./jsonl-cursor-reader.ts";
import { createLocalFileSliceReader, type FileSliceReaderPort } from "./local-file-slice-reader.ts";
import { scrubHomePaths } from "./path-scrubber.ts";
import { parsePosixPsOutput, parseRemoteProcessCheckBuffer } from "./remote-process-check.ts";

const createdDirs: string[] = [];
const SESSION_ID = ConversationSessionIdSchema.parse("sess-reg-1");

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

function makeCtx(overrides?: Partial<ParseLineContext>): ParseLineContext {
  let seq = 0;
  return {
    sessionId: SESSION_ID,
    byteOffset: 0,
    filePath: "/remote/claude/projects/demo/sess-reg-1.jsonl",
    fullFilePath: null,
    homeDir: "/opt/custom-home",
    registerOutput() {
      seq += 1;
      return OutputRefIdSchema.parse(`out-${String(seq)}`);
    },
    ...overrides,
  };
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("Review #3: reads 2.5 MiB line and skips >8 MiB line without stalling forward or backward", async () => {
  const dir = makeTempDir("orca-bigline-");
  const file = join(dir, "big.jsonl");
  const big25 = JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", content: "A".repeat(2_600_000) });
  const tail = JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", content: "AFTER_BIG" });
  writeFileSync(file, `${big25}\n${tail}\n`, "utf8");

  const reader = createLocalFileSliceReader();
  const inc1 = await readIncrementalJsonl(reader, file, null);
  expect(inc1.lines.length).toBeGreaterThanOrEqual(1);
  expect(inc1.lines[0]?.oversized).toBe(false);
  expect(inc1.lines[0]?.text).toBe(big25);
  const inc2 = await readIncrementalJsonl(reader, file, inc1.nextCursor);
  const allInc = [...inc1.lines, ...inc2.lines].map((l) => l.text);
  expect(allInc).toEqual([big25, tail]);

  const back1 = await readBackwardJsonlChunk(reader, file, null, 256 * 1024);
  expect(back1.lines.map((l) => l.text)).toContain(tail);
  expect(back1.chunkStartOffset).toBeGreaterThan(0);
  const back2 = await readBackwardJsonlChunk(reader, file, back1.chunkStartOffset, 256 * 1024);
  expect(back2.chunkStartOffset).toBe(0);
  expect(back2.lines[0]?.text).toBe(big25);

  const hugeFile = join(dir, "huge.jsonl");
  const over8 = `{"pad":"${"B".repeat(8_500_000)}"}`;
  writeFileSync(hugeFile, `${over8}\n${tail}\n`, "utf8");
  const h1 = await readIncrementalJsonl(reader, hugeFile, null);
  expect(h1.lines[0]?.oversized).toBe(true);
  const h2 = await readIncrementalJsonl(reader, hugeFile, h1.nextCursor);
  const combined = [...h1.lines, ...h2.lines];
  expect(combined.some((l) => l.text === tail)).toBe(true);
});

it("Review #3: resolveAgyFullOutput reads >1 MiB lines and subsequent steps from transcript_full.jsonl", async () => {
  const dir = makeTempDir("orca-agy-big-");
  const fullPath = join(dir, "transcript_full.jsonl");
  const payload = "X".repeat(1_500_000);
  writeFileSync(
    fullPath,
    `${JSON.stringify({ step_index: 1, type: "GENERIC", content: payload })}\n${JSON.stringify({ step_index: 2, type: "GENERIC", content: "STEP_2_OK" })}\n`,
    "utf8",
  );
  const agy = createAgyConversationReader();
  const sliceReader = createLocalFileSliceReader();
  const s1 = await agy.resolveFullOutput?.(
    { kind: "agy_full_line", sessionId: SESSION_ID, fullFilePath: fullPath, stepIndex: 1, field: "content" },
    sliceReader,
  );
  expect(s1?.length).toBe(1_500_000);
  const s2 = await agy.resolveFullOutput?.(
    { kind: "agy_full_line", sessionId: SESSION_ID, fullFilePath: fullPath, stepIndex: 2, field: "content" },
    sliceReader,
  );
  expect(s2).toBe("STEP_2_OK");
});

it("Review #5: resolves remote Claude tool-results file via reader without local lstat/realpath", async () => {
  const remoteFile = "/remote-only-host/nonexistent-locally/tool-results/tu_remote.txt";
  const remoteRoot = "/remote-only-host/nonexistent-locally/tool-results";
  const remoteReader: FileSliceReaderPort = {
    statFile: () => Promise.resolve({ exists: true, inode: "9:9", sizeBytes: 24, mtimeMs: 1 }),
    readRange: () => Promise.resolve({
      exists: true, inode: "9:9", sizeBytes: 24, offsetBytes: 0,
      bytes: Buffer.from("ok /home/alice/file.ts", "utf8"),
    }),
    readTail: () => Promise.resolve({ exists: false, inode: "", sizeBytes: 0, offsetBytes: 0, bytes: Buffer.alloc(0) }),
    readSafeContainedFile: (fp, root) =>
      Promise.resolve(
        fp === remoteFile && root === remoteRoot
          ? Buffer.from("ok /home/alice/file.ts", "utf8")
          : null,
      ),
  };
  const claude = createClaudeConversationReader();
  const resolved = await claude.resolveFullOutput?.(
    { kind: "claude_tool_result_file", sessionId: SESSION_ID, filePath: remoteFile, allowedRootDir: remoteRoot },
    remoteReader,
  );
  expect(resolved).toBe("ok ~/file.ts");
});

it("Review #6: scrubs colon-separated home paths and handles Claude wrappers & system-reminder", () => {
  const scrubbed = scrubHomePaths("/home/alice:/home/bob/secret.txt:/Users/carol/app");
  expect(scrubbed).toBe("~:~/secret.txt:~/app");
  expect(hasUnscrubbedHomePath(scrubbed)).toBe(false);

  const claude = createClaudeConversationReader();
  const ctx = makeCtx();
  const mentionLine = JSON.stringify({
    type: "user",
    message: { content: "Please explain what <local-command-stdout> means" },
  });
  expect(claude.parseLine(mentionLine, ctx)[0]).toMatchObject({
    kind: "append",
    block: { kind: "owner_message", text: "Please explain what <local-command-stdout> means" },
  });

  const reminderLine = JSON.stringify({
    type: "user",
    message: {
      content: [
        { type: "text", text: "<system-reminder>Internal prompt</system-reminder>" },
        { type: "text", text: "Fix the bug" },
      ],
    },
  });
  expect(claude.parseLine(reminderLine, ctx)[0]).toMatchObject({
    kind: "append",
    rawOwnerText: "Fix the bug",
    block: { kind: "owner_message", text: "Fix the bug" },
  });
});

it("Review3 #3: parsePosixPsOutput preserves full args for macOS/POSIX shell wrappers vs bare shell", () => {
  expect(parsePosixPsOutput("S+ bash\n", "bash /tmp/run-ai.sh\n")).toEqual({
    alive: true, comm: "bash", argv: ["bash", "/tmp/run-ai.sh"],
  });
  expect(parsePosixPsOutput("S+ sh\n", 'sh -c "claude --print"\n')).toEqual({
    alive: true, comm: "sh", argv: ["sh", "-c", "claude --print"],
  });
  expect(parsePosixPsOutput("Z+ bash\n", "bash\n")).toEqual({
    alive: false, comm: "bash", argv: [],
  });
  expect(parseRemoteProcessCheckBuffer(Buffer.from("DEAD\n", "utf8"))).toEqual({
    kind: "ok", status: { alive: false, comm: null, argv: [] },
  });
  expect(parseRemoteProcessCheckBuffer(Buffer.from("ALIVE_NUL\nbash\nbash\0/tmp/w.sh\0", "utf8"))).toEqual({
    kind: "ok", status: { alive: true, comm: "bash", argv: ["bash", "/tmp/w.sh"] },
  });
});
