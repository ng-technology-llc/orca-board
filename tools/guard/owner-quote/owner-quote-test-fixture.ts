// #320 验收预写（307-3）共用夹具：自造的 Claude Code、agy 对话各一份，外加跑 `node tools/guard/owner-quote/owner-quote.ts` 的小工具。
// 夹具里的交办人原话、系统提醒、工具结果、AI 回话全是编的，不读本机任何真实对话和缓存。
//
// 夹具摆法（跟本机真实摆法一样）：
//   - Claude Code：<claude-home>/projects/<项目目录>/<会话>.jsonl，--roots 指 <claude-home>（相当于 ~/.claude 这一层）；
//   - agy：<agy-data>/brain/<会话>/.system_generated/logs/transcript.jsonl，--roots 指 <agy-data>（agy 数据目录这一层）。
// 每次调用都给两个 --roots 和 --cache-dir，子进程的 HOME、XDG_CACHE_HOME 也指到同一个临时目录下，碰不到真实缓存。
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { createOwnerQuoteMatcher, extractOwnerMessagesFromConversation } from "@orca-board/leak-scan";
import { z } from "zod";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const ENTRY = "tools/guard/owner-quote/owner-quote.ts";
const CHILD_TIMEOUT_MS = 15_000;
const CLAUDE_SESSION = "0b7e2f43-91c5-4d27-8a36-5e1c9d0f2a84";
const AGY_SESSION = "7c3a9e15-2d48-4b6f-9e07-1f5b8c2d4a93";

export const OWNER = {
  zhCard: "看板上每张卡片都要标出最后一次改动的时间，超过三天没人动过的卡片整张用灰色显示出来提醒大家",
  zhReport: "周报里不要再贴整段日志了，只留出错那一行和前后各两行，其余的放到附件里让人自己去翻",
  enDeploy: "Please make the deploy step refuse to run whenever the working tree still has uncommitted edits in it",
  zhMoney: "导出报表的时候把金额那一列统一保留两位小数，负数用括号括起来而不是在前面加减号",
  enExport: "Keep the export button greyed out until every required column has been mapped to a slot in the destination sheet",
} as const;

const NOT_OWNER = {
  claudeReminder: "这是系统自动附加的提醒内容，告诉助手当前工作目录和可用工具清单，交办人并没有说过这句话",
  claudeMeta: "Caveat: the lines below were emitted by local slash commands and were never typed by a person",
  claudeAiZh: "好的，我会在卡片组件里加上时间戳字段，渲染时按间隔天数切换成浅色样式，改完以后发给你审查",
  claudeToolZh: "构建完成：共编译四十二个模块，生成产物七个，用时十一秒，没有发现任何警告或者错误信息",
  claudeAiEn: "Understood, I will add a guard at the top of the deploy step that inspects git status and exits early with a clear explanation",
  claudeToolEn: "On branch main with nothing staged, lint passed with zero warnings and all ninety unit specs finished green in eleven seconds",
  agyAiZh: "收到，我先去报表模块里找到金额格式化函数，改成固定两位小数，并把负数换成括号写法，然后补上测试",
  agyToolEn: "Ran pytest on the reports package: thirty one passed, two skipped, coverage holding at eighty seven percent overall",
  agyEphemeral: "当前对话已经持续了很久，助手应当先总结要点再继续回答后面的问题，这段是系统附加的",
} as const;

export interface Sample {
  readonly label: string;
  readonly text: string;
  /** 正例里夹带的那段交办人原话（原样摘自某一句原话）；负例为 null。 */
  readonly ownerExcerpt: string | null;
}

const ZH_REPORT_HEAD = OWNER.zhReport.slice(0, 27);
const ZH_CARD_MIDDLE = OWNER.zhCard.slice(4, 30);

/** 正例：每条夹带 ≥20 个汉字（英文 ≥10 个词）的交办人原话，应查到。 */
export const POSITIVES: readonly Sample[] = [
  { label: "zh：Claude Code 原话整句夹在说明里", text: `我照你说的改了：${OWNER.zhCard}。明天再看效果。`, ownerExcerpt: OWNER.zhCard },
  { label: "zh：去掉系统提醒后的 Claude Code 原话前 25 个汉字", text: `复述一下要求：${ZH_REPORT_HEAD}……下午提交`, ownerExcerpt: ZH_REPORT_HEAD },
  { label: "zh：agy 原话放在 Markdown 引用块里", text: `> ${OWNER.zhMoney}`, ownerExcerpt: OWNER.zhMoney },
  { label: "en: Claude Code owner sentence inside a recap", text: `Recap of the ask: ${OWNER.enDeploy}. Shipped in the last push.`, ownerExcerpt: OWNER.enDeploy },
  { label: "en: agy owner sentence wrapped in inline code", text: `Note: \`${OWNER.enExport}\``, ownerExcerpt: OWNER.enExport },
  { label: "zh+en：英文说明里夹 25 个汉字的 Claude Code 原话", text: `Summary for the team — ${ZH_CARD_MIDDLE} — thanks.`, ownerExcerpt: ZH_CARD_MIDDLE },
];

/** 负例：只引用 AI 回话、工具结果、系统附加的文字，或跟原话只零星同字，应查不到。 */
export const NEGATIVES: readonly Sample[] = [
  { label: "zh：只引用 Claude Code 里 AI 的回话", text: `助手刚才说：${NOT_OWNER.claudeAiZh}`, ownerExcerpt: null },
  { label: "zh：只引用 Claude Code 的工具结果", text: `工具输出：${NOT_OWNER.claudeToolZh}`, ownerExcerpt: null },
  { label: "en: quotes only the Claude Code assistant reply", text: `The assistant said: ${NOT_OWNER.claudeAiEn}`, ownerExcerpt: null },
  { label: "en: quotes only the Claude Code tool result", text: `Tool output: ${NOT_OWNER.claudeToolEn}`, ownerExcerpt: null },
  { label: "zh：只引用 agy 里 AI 的回话", text: NOT_OWNER.agyAiZh, ownerExcerpt: null },
  { label: "en: quotes only the agy tool output", text: NOT_OWNER.agyToolEn, ownerExcerpt: null },
  { label: "zh：只引用 Claude Code 的系统提醒", text: NOT_OWNER.claudeReminder, ownerExcerpt: null },
  { label: "zh：只引用 agy 的系统附加消息", text: NOT_OWNER.agyEphemeral, ownerExcerpt: null },
  { label: "zh：跟原话只零星同字", text: "卡片我看过了，灰色挺好；三天以后再改时间，大家都提醒过。报表金额先别动，括号也行，日志放附件。", ownerExcerpt: null },
  { label: "en: shares only scattered words with owner sentences", text: "The working group will deploy later; every column looks fine and the button stays greyed for the sheet.", ownerExcerpt: null },
];

function jsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function claudeRecord(type: "user" | "assistant", content: unknown, extra: Record<string, unknown> = {}): string {
  return jsonLine({ type, sessionId: CLAUDE_SESSION, cwd: "/tmp/sample-repo", message: { role: type, content }, ...extra });
}

/** 一行 Claude Code 对话记录：交办人打的一句话。 */
export function claudeOwnerLine(text: string): string {
  return claudeRecord("user", text);
}

function agyStep(type: string, content: string): string {
  return jsonLine({ type, status: "DONE", content });
}

/** 一行 agy 对话记录：交办人打的一句话（包在 USER_REQUEST 里，跟真实的一样）。 */
export function agyOwnerLine(text: string): string {
  return agyStep("USER_INPUT", `<USER_REQUEST>${text}</USER_REQUEST>`);
}

/** agy 里 AI 的一句回话（用来把替换后的文件撑大）。 */
export function agyAiLine(text: string): string {
  return agyStep("PLANNER_RESPONSE", text);
}

function claudeTranscript(): string {
  return [
    claudeOwnerLine(OWNER.zhCard),
    claudeRecord("assistant", [
      { type: "text", text: NOT_OWNER.claudeAiZh },
      { type: "tool_use", id: "toolu_01", name: "Bash", input: { command: "pnpm build" } },
    ]),
    claudeRecord("user", [{ type: "tool_result", tool_use_id: "toolu_01", content: NOT_OWNER.claudeToolZh }]),
    claudeRecord("user", [{ type: "text", text: `<system-reminder>${NOT_OWNER.claudeReminder}</system-reminder>${OWNER.zhReport}` }]),
    claudeRecord("user", NOT_OWNER.claudeMeta, { isMeta: true }),
    claudeRecord("user", "<command-name>/status</command-name>"),
    claudeOwnerLine(OWNER.enDeploy),
    claudeRecord("assistant", [
      { type: "text", text: NOT_OWNER.claudeAiEn },
      { type: "tool_use", id: "toolu_02", name: "Bash", input: { command: "git status" } },
    ]),
    claudeRecord("user", [
      { type: "tool_result", tool_use_id: "toolu_02", content: [{ type: "text", text: NOT_OWNER.claudeToolEn }] },
    ]),
  ].join("");
}

function agyTranscript(): string {
  return [
    agyStep("USER_INPUT", `<USER_REQUEST>${OWNER.zhMoney}</USER_REQUEST>\n<ADDITIONAL_METADATA>cursor on line 12</ADDITIONAL_METADATA>`),
    agyAiLine(NOT_OWNER.agyAiZh),
    agyStep("GENERIC", NOT_OWNER.agyToolEn),
    agyStep("USER_INPUT", `<EPHEMERAL_MESSAGE>${NOT_OWNER.agyEphemeral}</EPHEMERAL_MESSAGE>`),
    agyStep("USER_INPUT", OWNER.enExport),
  ].join("");
}

export interface Workspace {
  readonly dir: string;
  readonly claudeRoot: string;
  readonly agyRoot: string;
  readonly claudeFile: string;
  readonly agyFile: string;
  readonly cacheDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** 在系统临时目录下造一套夹具：两份对话、空的缓存目录、假的 HOME 和 XDG_CACHE_HOME。 */
export function createWorkspace(): Workspace {
  const dir = mkdtempSync(join(tmpdir(), "oq320-"));
  const claudeRoot = join(dir, "claude-home");
  const agyRoot = join(dir, "agy-data");
  const claudeFile = join(claudeRoot, "projects", "-tmp-sample-repo", `${CLAUDE_SESSION}.jsonl`);
  const agyFile = join(agyRoot, "brain", AGY_SESSION, ".system_generated", "logs", "transcript.jsonl");
  const home = join(dir, "home");
  const xdgCache = join(dir, "xdg-cache");
  for (const d of [dirname(claudeFile), dirname(agyFile), home, xdgCache]) mkdirSync(d, { recursive: true });
  writeFileSync(claudeFile, claudeTranscript());
  writeFileSync(agyFile, agyTranscript());
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, XDG_CACHE_HOME: xdgCache };
  delete env["CLAUDE_CONFIG_DIR"];
  return { dir, claudeRoot, agyRoot, claudeFile, agyFile, cacheDir: join(dir, "cache"), env };
}

export function removeWorkspace(ws: Workspace | undefined): void {
  if (ws !== undefined) rmSync(ws.dir, { recursive: true, force: true });
}

/** 缓存目录下所有文件（递归，按路径排序）；目录还不存在时返回空。 */
export function listCacheFiles(dir: string): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") return [];
    throw err;
  }
  const out: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listCacheFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

export function fileSize(path: string): number {
  return statSync(path).size;
}

/** 用 #318 挪进 @orca-board/leak-scan 的挑话函数，从夹具当前内容里挑出的全部交办人原话。 */
export function ownerMessagesOf(ws: Workspace): readonly string[] {
  return [
    ...extractOwnerMessagesFromConversation("claude_code", readFileSync(ws.claudeFile, "utf8")),
    ...extractOwnerMessagesFromConversation("agy", readFileSync(ws.agyFile, "utf8")),
  ];
}

/** 参考答案：用 #318 的原话比对（默认阈值）对夹具当前内容判一段文字。 */
export function referenceInspect(ws: Workspace, text: string): ReturnType<ReturnType<typeof createOwnerQuoteMatcher>["inspect"]> {
  const matcher = createOwnerQuoteMatcher();
  for (const message of ownerMessagesOf(ws)) matcher.addOwnerMessage(message);
  return matcher.inspect(text);
}

export interface CliRun {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** 两个 --roots 加 --cache-dir，跟每个用例的夹具对上。 */
export function rootAndCacheArgs(ws: Workspace, cacheDir: string = ws.cacheDir): string[] {
  return ["--roots", ws.claudeRoot, "--roots", ws.agyRoot, "--cache-dir", cacheDir];
}

/** 原样跑 `node <入口> ...argv`，text 送进标准输入；不判退出码、不解析输出。 */
export function runRaw(ws: Workspace, argv: readonly string[], stdinText: string): Promise<CliRun> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [ENTRY, ...argv], { cwd: REPO_ROOT, env: ws.env, stdio: ["pipe", "pipe", "pipe"], timeout: CHILD_TIMEOUT_MS });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.stdin.on("error", () => undefined);
    child.on("error", rejectRun);
    child.on("close", (code) => {
      resolveRun({ exitCode: code, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    });
    child.stdin.end(stdinText);
  });
}

function runCli(ws: Workspace, sub: "update" | "check", stdinText: string, cacheDir: string): Promise<CliRun> {
  return runRaw(ws, [sub, ...rootAndCacheArgs(ws, cacheDir)], stdinText);
}

/** \uXXXX 全转义（按 UTF-16 码元），upper 决定十六进制大小写。 */
export function unicodeEscape(text: string, upper: boolean): string {
  const units: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const h = text.charCodeAt(i).toString(16).padStart(4, "0");
    units.push(`\\u${upper ? h.toUpperCase() : h}`);
  }
  return units.join("");
}

/** 一句原话本身，加上其中任意连续 6 个字（按码点切）。 */
export function quoteWindows(message: string): string[] {
  const chars = Array.from(message);
  const out = new Set<string>([message]);
  for (let i = 0; i + 6 <= chars.length; i += 1) out.add(chars.slice(i, i + 6).join(""));
  return [...out];
}

function onlyJsonLine(sub: string, run: CliRun): string {
  const lines = run.stdout.split("\n").filter((line) => line.trim().length > 0);
  const [line] = lines;
  if (lines.length !== 1 || line === undefined) {
    throw new Error(
      `node ${ENTRY} ${sub} 标准输出应正好一行 JSON，实际 ${String(lines.length)} 行；退出码 ${String(run.exitCode)}；` +
        `stdout：${run.stdout.slice(0, 500)}；stderr：${run.stderr.slice(0, 1500)}`,
    );
  }
  return line;
}

const UpdateOutputSchema = z.object({
  files: z.number().int().nonnegative(),
  bytesRead: z.number().int().nonnegative(),
  ms: z.number().nonnegative(),
});

const CheckOutputSchema = z.object({
  matched: z.boolean(),
  mode: z.enum(["prose", "unstripped"]).nullable(),
  scoreUnits: z.number().nonnegative(),
  ms: z.number().nonnegative(),
});

type UpdateOutput = z.infer<typeof UpdateOutputSchema>;

interface CheckOutcome {
  readonly exitCode: number | null;
  readonly output: z.infer<typeof CheckOutputSchema>;
}

/** 跑 `update`：退出码必须是 0，标准输出一行 {"files","bytesRead","ms"}。 */
export async function runUpdate(ws: Workspace, cacheDir: string = ws.cacheDir): Promise<UpdateOutput> {
  const run = await runCli(ws, "update", "", cacheDir);
  const line = onlyJsonLine("update", run);
  if (run.exitCode !== 0) {
    throw new Error(`node ${ENTRY} update 退出码 ${String(run.exitCode)}（应为 0）；stderr：${run.stderr.slice(0, 1500)}`);
  }
  return parseJson(line, UpdateOutputSchema);
}

/** 把一次 `check` 的标准输出解析成那一行 {"matched","mode","scoreUnits","ms"}；不是正好一行合法 JSON 就抛错。 */
export function parseCheckLine(run: CliRun): CheckOutcome["output"] {
  return parseJson(onlyJsonLine("check", run), CheckOutputSchema);
}

/** 跑 `check`，把 text 从标准输入送进去；返回退出码和那一行 {"matched","mode","scoreUnits","ms"}。 */
export async function runCheck(ws: Workspace, text: string, cacheDir: string = ws.cacheDir): Promise<CheckOutcome> {
  const run = await runCli(ws, "check", text, cacheDir);
  return { exitCode: run.exitCode, output: parseCheckLine(run) };
}
