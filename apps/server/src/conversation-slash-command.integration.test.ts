import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  SKILL_BASE_DIR,
  SKILL_BODY_MARK,
  aiSays,
  builtinCommandRecord,
  getConversation,
  metaRecord,
  openConversationEvents,
  ownerSays,
  ownerTexts,
  sendOwnerMessage,
  skillLoadRecord,
  slashCommandRecord,
  startSlashCommandServer,
  type ClaudeRecord,
  type ConversationResponse,
  type FixtureAi,
  type SlashCommandServer,
} from "./conversation-slash-command-test-fixture.ts";

// #448 验收标准第 1–4 条，接口这一层：只看 `GET /api/agents/<id>/conversation` 返回什么、
// `POST /api/agents/<id>/messages` 发出去的话在对话事件里怎么变成已读。接口里怎么标出「加载了哪个技能」由工人定，
// 这里只看返回的 JSON 里认不认得出 grilling、有没有漏出技能正文和路径。

const tempDirs: string[] = [];
const running: SlashCommandServer[] = [];

afterEach(async () => {
  while (running.length > 0) await running.pop()?.server.stop();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

async function start(ais: readonly FixtureAi[]): Promise<SlashCommandServer> {
  const dir = mkdtempSync(join(tmpdir(), "orca-slash-command-448-"));
  tempDirs.push(dir);
  const started = await startSlashCommandServer(dir, ais);
  running.push(started);
  return started;
}

const PLAIN_OWNER = "please read the nightly build log before changing anything";

/** The same conversation with or without the skill-load record after each `/grilling` command. */
function grillingConversation(withSkillLoad: boolean): readonly ClaudeRecord[] {
  const load = (second: number): readonly ClaudeRecord[] => (withSkillLoad ? [skillLoadRecord(second, "grilling")] : []);
  return [
    ownerSays(1, PLAIN_OWNER),
    aiSays(2, "the log shows a stale cache directory."),
    slashCommandRecord(3, "grilling"),
    ...load(4),
    aiSays(5, "first question: which cache directory does the nightly job read?"),
    slashCommandRecord(6, "grilling", "a b"),
    ...load(7),
    aiSays(8, "first question about a and b: which one ships first?"),
  ];
}

/**
 * How often `needle` shows up in the returned blocks once the text of the owner messages that are the commands
 * themselves (`/…`) is left out: whatever is left is how the response says which skill was loaded.
 */
function countOutsideCommandText(body: ConversationResponse, needle: string): number {
  const rest = body.blocks.map((b) =>
    b["kind"] === "owner_message" && typeof b["text"] === "string" && b["text"].startsWith("/") ? { ...b, text: "" } : b,
  );
  return JSON.stringify(rest).split(needle).length - 1;
}

it("#448 第 1 条 命令显示：/grilling 命令记录在接口里是一条交办人的话，文字是 /grilling；带 <command-args>a b</command-args> 时是 /grilling a b", async () => {
  const { server } = await start([{ address: "t1", name: "claude-grill", records: grillingConversation(true) }]);
  const { body } = await getConversation(server, "m1:t1");
  expect(body.mode).toBe("conversation");
  expect(ownerTexts(body), "接口返回的交办人的话（按先后）").toEqual([PLAIN_OWNER, "/grilling", "/grilling a b"]);
});

it("#448 第 2 条 技能加载看得到：命令后紧跟技能载入记录时，接口返回里认得出加载了 grilling；没有技能载入记录时认不出", async () => {
  const { server } = await start([
    { address: "t1", name: "claude-loaded", records: grillingConversation(true) },
    { address: "t2", name: "claude-not-loaded", records: grillingConversation(false) },
  ]);
  const loaded = (await getConversation(server, "m1:t1")).body;
  const notLoaded = (await getConversation(server, "m1:t2")).body;
  const withLoad = countOutsideCommandText(loaded, "grilling");
  const withoutLoad = countOutsideCommandText(notLoaded, "grilling");
  expect(withLoad, "有技能载入记录时，命令文字以外出现 grilling 的次数").toBeGreaterThan(0);
  expect(withLoad, `有技能载入记录时命令文字以外出现 grilling 的次数，要多于没有技能载入记录时（${String(withoutLoad)} 次）`).toBeGreaterThan(withoutLoad);
});

it("#448 第 2 条 技能加载看得到：技能正文和技能所在的路径都不出现在接口返回里（含 AI 自己调用技能时写的载入记录）", async () => {
  const modelInvoked: readonly ClaudeRecord[] = [
    ownerSays(1, "use the grilling skill on the cache clean-up plan"),
    { type: "assistant", timestamp: "2026-12-10T08:00:02.000Z", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_skill_448", name: "Skill", input: { skill: "grilling" } }] } },
    ownerSays(3, [{ type: "tool_result", tool_use_id: "toolu_skill_448", content: "Launching skill: grilling" }]),
    skillLoadRecord(4, "grilling"),
    aiSays(5, "first question: which directory is stale?"),
  ];
  const { server } = await start([
    { address: "t1", name: "claude-command", records: grillingConversation(true) },
    { address: "t2", name: "claude-model-invoked", records: modelInvoked },
  ]);
  for (const agentId of ["m1:t1", "m1:t2"]) {
    const { raw, body } = await getConversation(server, agentId);
    expect(body.mode, `${agentId} 的对话`).toBe("conversation");
    for (const leaked of [SKILL_BODY_MARK, "Base directory for this skill", SKILL_BASE_DIR, ".claude/skills", "/home/example"]) {
      expect(raw.includes(leaked), `${agentId} 的接口返回里出现了「${leaked}」`).toBe(false);
    }
  }
});

it("#448 第 3 条 送达走完：经 POST /api/agents/<id>/messages 发 /grilling，对话记录写进命令记录后，这条话变成已读并带上 outboundMessageId", async () => {
  const { server } = await start([{ address: "t1", name: "claude-send", records: [aiSays(1, "ready for the next step.")] }]);
  const events = await openConversationEvents(server, "m1:t1");
  try {
    // 对照：发一句普通话，照现在的样子变成已读。
    const plainId = await sendOwnerMessage(server, "m1:t1", "please start with the cache directory");
    const plain = await events.waitForRead(plainId, 1_500);
    expect(plain.matchedBlock, `普通话变成已读（对照）；收到的事件：${JSON.stringify(plain.kinds)}`).toMatchObject({
      kind: "owner_message", text: "please start with the cache directory", deliveryState: "read", outboundMessageId: plainId,
    });

    const commandId = await sendOwnerMessage(server, "m1:t1", "/grilling");
    const command = await events.waitForRead(commandId, 3_000);
    expect(command.readUpdate, `等到 /grilling 变成已读的送达事件；收到的事件：${JSON.stringify(command.kinds)}`).toBeDefined();
    expect(command.matchedBlock, "送达事件指向的块：文字为 /grilling、已读、带 outboundMessageId 的交办人的话").toMatchObject({
      kind: "owner_message", text: "/grilling", deliveryState: "read", outboundMessageId: commandId,
    });
  } finally {
    events.close();
  }
});

const HIDDEN_MARKS = [
  "LOCAL_STDOUT_448",
  "LOCAL_STDERR_448",
  "META_COMMAND_BODY_448",
  "META_CAVEAT_448",
  "META_IMAGE_448",
  "SYSREM_ONLY_448",
  "SYSREM_INLINE_448",
  "SYSREM_ITEM_448",
];

it("#448 第 4 条 别的照旧不显示：<local-command-stdout>、不是技能载入的 isMeta 记录、<system-reminder> 都不出现在接口返回的对话里", async () => {
  const records: readonly ClaudeRecord[] = [
    metaRecord(1, "Caveat: The messages below were generated by the user while running local commands. META_CAVEAT_448"),
    builtinCommandRecord(2, "clear"),
    ownerSays(3, "<local-command-stdout>LOCAL_STDOUT_448</local-command-stdout>"),
    ownerSays(4, "check the cache directory first"),
    aiSays(5, "checking the cache directory."),
    slashCommandRecord(6, "deploy-notes"),
    metaRecord(7, [{ type: "text", text: "Write the deploy notes for today. META_COMMAND_BODY_448" }]),
    aiSays(8, "deploy notes written."),
    slashCommandRecord(9, "context"),
    ownerSays(10, "<local-command-stderr>LOCAL_STDERR_448</local-command-stderr>"),
    metaRecord(11, [{ type: "text", text: "[Image: original 1440x900, displayed at 1440x900. META_IMAGE_448]" }]),
    ownerSays(12, "<system-reminder>SYSREM_ONLY_448</system-reminder>"),
    ownerSays(13, "and compare it with the lock file<system-reminder>SYSREM_INLINE_448</system-reminder>"),
    ownerSays(14, [{ type: "text", text: "<system-reminder>SYSREM_ITEM_448</system-reminder>" }, { type: "text", text: "then rerun the build" }]),
    aiSays(15, "all checked."),
  ];
  const { server } = await start([{ address: "t1", name: "claude-hidden", records }]);
  const { raw, body } = await getConversation(server, "m1:t1");
  expect(body.mode).toBe("conversation");
  expect(HIDDEN_MARKS.filter((mark) => raw.includes(mark)), "接口返回里出现了这些本该不显示的记录").toEqual([]);
  for (const tag of ["<local-command-stdout>", "<local-command-stderr>", "<system-reminder>"]) {
    expect(raw.includes(tag), `接口返回里出现了 ${tag}`).toBe(false);
  }
  const texts = ownerTexts(body);
  for (const kept of ["check the cache directory first", "and compare it with the lock file", "then rerun the build"]) {
    expect(texts, `交办人自己打的话「${kept}」照旧显示`).toContain(kept);
  }
});
