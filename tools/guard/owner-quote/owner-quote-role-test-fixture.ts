// #371 验收预写（307-5）共用夹具：原话库跳过 AI 角色的对话、只查最近 N 天、本机排除清单。
//
// 在 #320 夹具（owner-quote-test-fixture.ts 的 createWorkspace）造好的临时目录里，再按真实摆法加几份自造的对话：
//   - Claude Code：<claude-home>/projects/<项目目录>/<会话号>.jsonl，每条记录带 sessionId、cwd、timestamp（ISO 8601）；
//   - agy：<agy-data>/brain/<会话号>/.system_generated/logs/transcript.jsonl，每一步带 step_index、created_at（ISO 8601），
//     交办人的话包在 <USER_REQUEST> 里，后面跟一段 <ADDITIONAL_METADATA>（跟真实的一样）。
// #320 夹具原有的两份对话（没有时间戳、文件刚写）照旧留着，它们的原话应一直查得到。
// 子进程的 HOME、XDG_CACHE_HOME、XDG_CONFIG_HOME 都指到同一个临时目录下，碰不到本机真实的对话、缓存和配置。
//
// 工人要照着提供的（小单没定、由验收挑的名字）：
//   - `owner-quote.ts update` 和 `check` 都认下面三个参数（`--x v` 和 `--x=v` 两种写法都行；用不上的可以只收不用）：
//       --days <正整数>        只用最近多少天内的消息比对，默认 14；
//       --now <ISO 8601 时间>  把这个时间当成「现在」（测试注入用，例：2026-12-11T08:00:00.000Z）；不给就用真实时钟；
//       --exclude-file <路径>  本机排除清单换个位置；不给就读默认位置。
//     只做成命令参数、不做成环境变量：替身（git、gh）读不到这些参数，AI 改环境变量也就松不了替身的检查。
//   - 本机排除清单默认位置：$XDG_CONFIG_HOME/orca-board/owner-quote-exclude.txt（XDG_CONFIG_HOME 没设或不是绝对路径时
//     按现有习惯退回 ~/.config），替身也读这个默认位置。文件不存在当成空的。
//   - 清单每行一条，UTF-8：
//       session <会话号>        Claude Code 的 sessionId（也就是 .jsonl 的文件名）或 agy 的对话号（brain/ 下那层目录名）；
//       cwd <工作目录前缀>       Claude Code 记录里的 cwd 以它开头的整份对话；
//     关键字和值之间用空格隔开，值到行尾（去掉两头空白）。空行和以 # 开头的行忽略。
//     别的写法（不认识的关键字、只有关键字没有值）算格式写错：update、check 退出码 2，标准错误报一行不含路径的错，
//     替身照「查不了就不放行」拦下。
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseJson } from "@orca-board/contract";
import { XDG_CONFIG_HOME_ENV } from "@orca-board/host-runtime";
import {
  createOwnerQuoteMatcher,
  extractOwnerMessagesFromConversation,
  type OwnerQuoteConversationFormat,
} from "@orca-board/leak-scan";
import { z } from "zod";
import { createWorkspace, parseCheckLine, rootAndCacheArgs, runRaw, type CliRun, type Workspace } from "./owner-quote-test-fixture.ts";

/** 小单定死的记号文字。 */
export const ROLE_MARKER = "[orca-board:role]";
export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const AI_REPLY = "好的，收到，我这就去做。";
const AGY_METADATA = "<ADDITIONAL_METADATA>cursor on line 3</ADDITIONAL_METADATA>";
const CLAUDE_REMINDER = "<system-reminder>当前工作目录和可用工具的说明，由程序自动附加。</system-reminder>";

/** 本机排除清单的默认位置：$XDG_CONFIG_HOME/orca-board/owner-quote-exclude.txt。 */
export function defaultExcludeFileIn(xdgConfigHome: string): string {
  return join(xdgConfigHome, "orca-board", "owner-quote-exclude.txt");
}

export interface RoleWorkspace extends Workspace {
  readonly xdgConfigHome: string;
  /** 本机排除清单的默认位置：$XDG_CONFIG_HOME/orca-board/owner-quote-exclude.txt。 */
  readonly defaultExcludeFile: string;
}

/** 在 #320 夹具的临时目录上补一个假的 XDG_CONFIG_HOME；子进程环境里去掉一切 ORCA_BOARD_OWNER_QUOTE 开头的变量。 */
export function createRoleWorkspace(): RoleWorkspace {
  const base = createWorkspace();
  const xdgConfigHome = join(base.dir, "xdg-config");
  mkdirSync(xdgConfigHome, { recursive: true });
  const env = Object.fromEntries(
    Object.entries({ ...base.env, [XDG_CONFIG_HOME_ENV]: xdgConfigHome }).filter(([key]) => !key.startsWith("ORCA_BOARD_OWNER_QUOTE")),
  );
  return { ...base, env, xdgConfigHome, defaultExcludeFile: defaultExcludeFileIn(xdgConfigHome) };
}

/** 交办人的一句话；at 是消息自己的时间戳（毫秒），null 表示这条记录不写时间戳。 */
export interface OwnerTurn {
  readonly text: string;
  readonly at: number | null;
}

export interface Conversation {
  readonly format: OwnerQuoteConversationFormat;
  readonly file: string;
  readonly sessionId: string;
  readonly cwd: string;
}

function jsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function stamp(at: number | null, key: string): Record<string, string> {
  return at === null ? {} : { [key]: new Date(at).toISOString() };
}

function claudeLines(conv: Conversation, turn: OwnerTurn, content: unknown): string {
  const common = { sessionId: conv.sessionId, cwd: conv.cwd, ...stamp(turn.at, "timestamp") };
  return (
    jsonLine({ type: "user", ...common, message: { role: "user", content } }) +
    jsonLine({ type: "assistant", ...common, message: { role: "assistant", content: [{ type: "text", text: AI_REPLY }] } })
  );
}

function agyLines(turn: OwnerTurn, stepIndex: number): string {
  const created = stamp(turn.at, "created_at");
  return (
    jsonLine({ step_index: stepIndex, type: "USER_INPUT", status: "DONE", ...created, content: `<USER_REQUEST>${turn.text}</USER_REQUEST>\n${AGY_METADATA}` }) +
    jsonLine({ step_index: stepIndex + 1, type: "PLANNER_RESPONSE", status: "DONE", ...created, content: AI_REPLY })
  );
}

function latestAt(turns: readonly OwnerTurn[]): number | null {
  const stamps = turns.map((t) => t.at).filter((at): at is number => at !== null);
  return stamps.length > 0 ? Math.max(...stamps) : null;
}

function writeConversationFile(file: string, text: string, turns: readonly OwnerTurn[]): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
  const mtime = latestAt(turns);
  if (mtime !== null) utimesSync(file, new Date(mtime), new Date(mtime));
}

/**
 * 写一份 Claude Code 对话：每句交办人的话后面跟一句 AI 回话。
 * realisticOpening 为 true 时模拟真实开头：先一条 isMeta 记录、一条只有系统提醒的用户记录（按 #318 的规则都不算交办人的话），
 * 第一条交办人消息写成 content 数组，系统提醒块排在交办人文字前面。
 */
export function writeClaudeConversation(
  ws: RoleWorkspace,
  spec: { readonly sessionId: string; readonly cwd: string; readonly turns: readonly OwnerTurn[]; readonly realisticOpening?: boolean },
): Conversation {
  const file = join(ws.claudeRoot, "projects", spec.cwd.replace(/[^A-Za-z0-9]/gu, "-"), `${spec.sessionId}.jsonl`);
  const conv: Conversation = { format: "claude_code", file, sessionId: spec.sessionId, cwd: spec.cwd };
  const first = spec.turns[0];
  const opening =
    spec.realisticOpening === true && first !== undefined
      ? jsonLine({ type: "user", isMeta: true, sessionId: spec.sessionId, cwd: spec.cwd, ...stamp(first.at, "timestamp"), message: { role: "user", content: "Caveat: local command output below." } }) +
        jsonLine({ type: "user", sessionId: spec.sessionId, cwd: spec.cwd, ...stamp(first.at, "timestamp"), message: { role: "user", content: [{ type: "text", text: CLAUDE_REMINDER }] } })
      : "";
  const body = spec.turns
    .map((turn, i) =>
      i === 0 && spec.realisticOpening === true
        ? claudeLines(conv, turn, [
            { type: "text", text: CLAUDE_REMINDER },
            { type: "text", text: turn.text },
          ])
        : claudeLines(conv, turn, turn.text),
    )
    .join("");
  writeConversationFile(file, opening + body, spec.turns);
  return conv;
}

/** 写一份 agy 对话：每句交办人的话后面跟一句 AI 回话。agy 记录里没有工作目录，cwd 记为空串。 */
export function writeAgyConversation(ws: RoleWorkspace, spec: { readonly sessionId: string; readonly turns: readonly OwnerTurn[] }): Conversation {
  const file = join(ws.agyRoot, "brain", spec.sessionId, ".system_generated", "logs", "transcript.jsonl");
  writeConversationFile(file, spec.turns.map((turn, i) => agyLines(turn, i * 2)).join(""), spec.turns);
  return { format: "agy", file, sessionId: spec.sessionId, cwd: "" };
}

/** 往已有对话末尾追加一句交办人的话（加一句 AI 回话），模拟对话后来又说了几句。 */
export function appendOwnerTurn(conv: Conversation, turn: OwnerTurn): void {
  appendFileSync(conv.file, conv.format === "claude_code" ? claudeLines(conv, turn, turn.text) : agyLines(turn, 1000), "utf8");
}

/** 把本机排除清单写到 file（默认位置或 --exclude-file 指的位置）。 */
export function writeExcludeList(file: string, lines: readonly string[]): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.map((line) => `${line}\n`).join(""), "utf8");
}

/** 「现在」往前推 days 天、再往前推 hours 小时的时间戳（毫秒）。 */
export function daysAgo(now: number, days: number, hours = 0): number {
  return now - days * DAY_MS - hours * HOUR_MS;
}

/** 查的文字：「按要求：<原话>。」——原话整句夹在别的字中间。 */
export function probeOf(quote: string): string {
  return `按要求：${quote}。`;
}

export interface Verdict {
  readonly exitCode: number | null;
  readonly matched: boolean;
}

export const FOUND: Verdict = { exitCode: 1, matched: true };
export const NOT_FOUND: Verdict = { exitCode: 0, matched: false };

export interface RunOptions {
  /** 不给就用夹具的缓存目录。 */
  readonly cacheDir?: string;
  /** 追加在 --roots、--cache-dir 后面的参数（--days、--now、--exclude-file）。 */
  readonly args?: readonly string[];
}

function argvOf(ws: RoleWorkspace, sub: "update" | "check", opts: RunOptions): string[] {
  return [sub, ...rootAndCacheArgs(ws, opts.cacheDir ?? ws.cacheDir), ...(opts.args ?? [])];
}

/** 原样跑一次 update 或 check（不判退出码）。 */
export function runSub(ws: RoleWorkspace, sub: "update" | "check", stdinText: string, opts: RunOptions = {}): Promise<CliRun> {
  return runRaw(ws, argvOf(ws, sub, opts), stdinText);
}

const UpdateLineSchema = z.object({ files: z.number().int().nonnegative(), bytesRead: z.number().int().nonnegative(), ms: z.number().nonnegative() });

/** 跑 update：退出码必须是 0、标准输出正好一行 {"files","bytesRead","ms"}，否则抛错（把输出带上）。 */
export async function updateOk(ws: RoleWorkspace, opts: RunOptions = {}): Promise<z.infer<typeof UpdateLineSchema>> {
  const run = await runSub(ws, "update", "", opts);
  const lines = run.stdout.split("\n").filter((line) => line.trim().length > 0);
  if (run.exitCode !== 0 || lines.length !== 1) {
    throw new Error(`update 应退出码 0、输出一行 JSON；实际退出码 ${String(run.exitCode)}；stdout：${run.stdout.slice(0, 500)}；stderr：${run.stderr.slice(0, 1500)}`);
  }
  return parseJson(lines[0] ?? "", UpdateLineSchema);
}

/** 跑 check，把「按要求：<原话>。」送进标准输入；返回退出码和 matched。输出不是一行合法结果就抛错（把输出带上）。 */
export async function checkQuote(ws: RoleWorkspace, quote: string, opts: RunOptions = {}): Promise<Verdict> {
  const run = await runSub(ws, "check", probeOf(quote), opts);
  try {
    return { exitCode: run.exitCode, matched: parseCheckLine(run).matched };
  } catch (err: unknown) {
    throw new Error(`check 输出不对（退出码 ${String(run.exitCode)}；stderr：${run.stderr.slice(0, 1500)}）：${String(err)}`, { cause: err });
  }
}

function ownerMessagesIn(conv: Pick<Conversation, "format" | "file">): readonly string[] {
  return extractOwnerMessagesFromConversation(conv.format, readFileSync(conv.file, "utf8"));
}

/** 按 #318 的挑话规则挑出的第一条交办人消息；一条都没有时返回空串。 */
export function firstOwnerMessage(conv: Conversation): string {
  return ownerMessagesIn(conv)[0] ?? "";
}

function matched(messages: readonly string[], text: string): boolean {
  const matcher = createOwnerQuoteMatcher();
  for (const message of messages) matcher.addOwnerMessage(message);
  return matcher.inspect(text).matched;
}

export interface Probe {
  readonly label: string;
  readonly quote: string;
  readonly conv: Conversation;
}

/**
 * 夹具自检（用 #318 的挑话函数和原话比对，不管记号、时间、清单）：
 *   - 每句要查的原话都被挑成了交办人的话（证明「查不到」不是因为挑话规则本来就不收它）；
 *   - 用工作区里全部对话（含 #320 原有的两份）建的参考比对查得到它，去掉它所在那份对话后查不到（证明各句互不相干）。
 */
export function selfCheckProbes(ws: RoleWorkspace, convs: readonly Conversation[], probes: readonly Probe[]): unknown {
  const base = [
    { format: "claude_code" as const, file: ws.claudeFile },
    { format: "agy" as const, file: ws.agyFile },
  ];
  const all = [...base, ...convs];
  return probes.map((p) => ({
    label: p.label,
    extracted: ownerMessagesIn(p.conv).some((m) => m.includes(p.quote)),
    matchedByAll: matched(all.flatMap(ownerMessagesIn), probeOf(p.quote)),
    matchedWithoutOwn: matched(all.filter((c) => c.file !== p.conv.file).flatMap(ownerMessagesIn), probeOf(p.quote)),
  }));
}

/** selfCheckProbes 的期望值。 */
export function expectedSelfCheck(probes: readonly Probe[]): unknown {
  return probes.map((p) => ({ label: p.label, extracted: true, matchedByAll: true, matchedWithoutOwn: false }));
}
