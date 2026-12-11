import { posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AGENT_FILES_ERROR_MESSAGE_I18N_KEYS } from "@orca-board/contract";
import type { Page } from "playwright-core";
import { expect } from "vitest";
import { z } from "zod";
import {
  clearComposer,
  commandList,
  readOptions,
  typeInComposer,
} from "./board-composer-slash-picker-page-test-fixture.ts";
import { IGNORED_FILES, REPO_FILES, type PickerLocale } from "./board-composer-file-picker-test-fixture.ts";

// #517 验收夹具（页面这一半）：读「@」文件列表里的条目。只用 role、读屏属性和看得见的文字；
// 打字、读发话框、量位置沿用 #450 的页面夹具（board-composer-slash-picker-page-test-fixture.ts）。
// 条目靠文件名认（夹具里的文件名各不相同）；路径怎么显示、怎么截断由做的人定，这里不管。

const KNOWN_FILES: readonly string[] = [...REPO_FILES, ...IGNORED_FILES, ".gitignore"];

/** 文件的文件名（路径最后一段）。 */
export const baseName = (path: string): string => posix.basename(path);

/** 文件名的末尾一段（很长的文件名在窄屏上可能从左边截掉，末尾这段总还在）。 */
export const nameTail = (path: string): string => baseName(path).slice(-TAIL_CHARS);
const TAIL_CHARS = 30;

/** 这一条是哪个文件：条目文字里出现的最长的那个文件名（末尾一段）；对不上为 null。 */
function fileOf(text: string, extra: readonly string[] = []): string | null {
  const hits = [...KNOWN_FILES, ...extra].filter((path) => text.includes(nameTail(path)))
    .sort((a, b) => nameTail(b).length - nameTail(a).length);
  return hits[0] ?? null;
}

interface FileOption {
  readonly file: string | null;
  readonly id: string;
  readonly text: string;
}

export interface FileOptions {
  readonly options: readonly FileOption[];
  /** 高亮那条的位置：先看发话框的 aria-activedescendant，再看 aria-selected="true"；都没有为 -1。 */
  readonly highlightedIndex: number;
}

/** 看得见的列表里的每一条（role=option）和高亮的那条。 */
export async function readFileOptions(page: Page, extra: readonly string[] = []): Promise<FileOptions> {
  const raw = await readOptions(page, []);
  return {
    options: raw.options.map((o) => ({ file: fileOf(o.text, extra), id: o.id, text: o.text })),
    highlightedIndex: raw.highlightedIndex,
  };
}

/** 列表里显示的文件（按页面先后）。 */
export async function shownFiles(page: Page, extra: readonly string[] = []): Promise<readonly (string | null)[]> {
  return (await readFileOptions(page, extra)).options.map((o) => o.file);
}

/** 等到列表里显示的文件满足 ok（防抖多久由做的人定，这里只等结果）。 */
export async function waitForFiles(
  page: Page, ok: (files: readonly (string | null)[]) => boolean, what: string, extra: readonly string[] = [],
): Promise<readonly (string | null)[]> {
  let last: readonly (string | null)[] = [];
  await expect.poll(async () => {
    last = await shownFiles(page, extra);
    return ok(last);
  }, { message: `${what} (last seen: ${JSON.stringify(last)})`, timeout: 5_000 }).toBe(true);
  return last;
}

/** 清空发话框，打 typed，等列表出来、且列表里有 file。 */
export async function openWithFile(page: Page, typed: string, file: string): Promise<void> {
  await clearComposer(page);
  await typeInComposer(page, typed);
  await commandList(page).waitFor({ state: "visible" });
  await waitForFiles(page, (files) => files.includes(file), `list shows ${file} after typing ${typed}`);
}

/** 选中 path 后应插进去的文字：仓库根 + / + 路径，有空白就加双引号，后面一个空格。 */
export function insertedFor(repoRoot: string, path: string): string {
  const absolute = `${repoRoot}/${path}`;
  return `${/\s/u.test(absolute) ? `"${absolute}"` : absolute} `;
}

/** query 能不能按顺序（隔字也行、不分大小写）在路径里找到。 */
export function matchesInOrder(path: string, query: string): boolean {
  const lower = path.toLowerCase();
  let at = 0;
  for (const ch of query.toLowerCase()) {
    at = lower.indexOf(ch, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
}

const MessagesSchema = z.record(z.string(), z.unknown());

/** AGENT_FILES_UNAVAILABLE 在词典里的报错（键名按 #514 合同里的对应表取），取占位符 `{reason}` 之前那段。 */
export async function filesUnavailablePrefix(locale: PickerLocale): Promise<string> {
  const entry = pathToFileURL(resolve(import.meta.dirname, "../../../packages/i18n/src/index.ts")).href;
  const loaded: unknown = await import(entry);
  const mod = z.object({ zhCnMessages: MessagesSchema, enMessages: MessagesSchema }).parse(
    typeof loaded === "object" && loaded !== null ? { ...loaded } : {},
  );
  const dict = locale === "zh-CN" ? mod.zhCnMessages : mod.enMessages;
  const template = z.string().parse(dict[AGENT_FILES_ERROR_MESSAGE_I18N_KEYS.AGENT_FILES_UNAVAILABLE]);
  return (template.split("{")[0] ?? "").replace(/[\s(（]+$/u, "");
}

/** 「重试」这类按钮：读屏名字或看得见的文字。 */
export function control(page: Page, label: string | RegExp): ReturnType<Page["getByRole"]> {
  return page.getByRole("button", { name: label, exact: typeof label === "string" })
    .or(page.getByText(label, { exact: typeof label === "string" })).filter({ visible: true }).first();
}
