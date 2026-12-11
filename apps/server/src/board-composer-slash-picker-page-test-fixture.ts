import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "playwright-core";
import { z } from "zod";
import { COMPOSER_BROWSER_HELPERS, settleFrames } from "./board-composer-test-fixture.ts";
import type { PickerLocale } from "./board-composer-slash-picker-test-fixture.ts";

// #450 验收夹具（页面这一半）：在浏览器里打字、读发话框和命令列表的状态、量位置、收集看得见的文字。
// 只用看得见的文字、role 和读屏属性；发话框沿用已有的 `composer-textarea`，消息列表沿用已有的 `conversation-scroll`。

/** 点进发话框，像人一样一个键一个键地打。 */
export async function typeInComposer(page: Page, text: string): Promise<void> {
  await page.getByTestId("composer-textarea").focus();
  await page.keyboard.type(text);
}

/** 清空发话框（列表应随之关掉）。 */
export async function clearComposer(page: Page): Promise<void> {
  await page.getByTestId("composer-textarea").fill("");
}

const ComposerStateSchema = z.object({
  value: z.string(), selectionStart: z.number(), selectionEnd: z.number(), focused: z.boolean(),
  role: z.string().nullable(), expanded: z.string().nullable(), activeDescendant: z.string().nullable(),
});
export type ComposerState = z.infer<typeof ComposerStateSchema>;

/** 发话框里的文字、光标、有没有焦点，以及它身上的读屏属性。 */
export async function readComposer(page: Page): Promise<ComposerState> {
  await settleFrames(page);
  return ComposerStateSchema.parse(await page.evaluate(`(() => {
    const ta = document.querySelector('[data-testid="composer-textarea"]');
    if (ta === null) throw new Error("composer-textarea missing");
    return {
      value: ta.value, selectionStart: ta.selectionStart, selectionEnd: ta.selectionEnd, focused: document.activeElement === ta,
      role: ta.getAttribute("role"), expanded: ta.getAttribute("aria-expanded"), activeDescendant: ta.getAttribute("aria-activedescendant"),
    };
  })()`));
}

/** 看得见的命令列表（role=listbox）。 */
export function commandList(page: Page): ReturnType<Page["getByRole"]> {
  return page.getByRole("listbox").filter({ visible: true });
}

const OptionsSchema = z.object({
  options: z.array(z.object({ id: z.string(), text: z.string() })),
  highlightedIndex: z.number(),
});

interface ListedOption {
  /** 这一条是哪个命令（文字里出现的最长的「/名字」）；对不上任何命令时为 null。 */
  readonly name: string | null;
  readonly id: string;
  readonly text: string;
}

export interface ListedOptions {
  readonly options: readonly ListedOption[];
  /** 高亮的那条在 options 里的位置：先看发话框的 aria-activedescendant，没有再看 aria-selected="true"；都没有为 -1。 */
  readonly highlightedIndex: number;
}

function nameOf(text: string, names: readonly string[]): string | null {
  const hits = names.filter((name) => text.includes(`/${name}`)).sort((a, b) => b.length - a.length);
  return hits[0] ?? null;
}

/** 看得见的列表里每一条（role=option，按页面上的先后）和高亮的那条。 */
export async function readOptions(page: Page, names: readonly string[]): Promise<ListedOptions> {
  await settleFrames(page);
  const raw = OptionsSchema.parse(await page.evaluate(`(() => {
    const textarea = document.querySelector('[data-testid="composer-textarea"]');
    const listbox = Array.from(document.querySelectorAll('[role="listbox"]')).find((el) => el.checkVisibility());
    if (listbox === undefined) return { options: [], highlightedIndex: -1 };
    const options = Array.from(listbox.querySelectorAll('[role="option"]'));
    const activeId = textarea === null ? null : textarea.getAttribute("aria-activedescendant");
    let highlightedIndex = activeId === null || activeId === "" ? -1 : options.findIndex((el) => el.id === activeId);
    if (highlightedIndex < 0) highlightedIndex = options.findIndex((el) => el.getAttribute("aria-selected") === "true");
    return { options: options.map((el) => ({ id: el.id, text: el.textContent ?? "" })), highlightedIndex };
  })()`));
  return {
    options: raw.options.map((o) => ({ ...o, name: nameOf(o.text, names) })),
    highlightedIndex: raw.highlightedIndex,
  };
}

const PickerGeometrySchema = z.object({
  panel: z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() }),
  capsule: z.object({ left: z.number(), right: z.number() }),
  messages: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() }),
  scroller: z.object({ top: z.number(), bottom: z.number(), scrollHeight: z.number(), clientHeight: z.number() }).nullable(),
  highlighted: z.object({ top: z.number(), bottom: z.number() }).nullable(),
});
export type PickerGeometry = z.infer<typeof PickerGeometrySchema>;

/**
 * 量列表和周围：panel 是从 listbox 往外、不含发话框的最外一层画出来的框（背景、边框或阴影；都没画就是 listbox 本身）；
 * capsule 是发话框（#401 夹具里的胶囊）；messages 是消息列表；scroller 是 listbox 及其外层里真正在滚的那一层（没有为 null）；
 * highlighted 是高亮的那条（aria-activedescendant，没有再看 aria-selected）。
 */
export async function readPickerGeometry(page: Page): Promise<PickerGeometry> {
  await settleFrames(page);
  return PickerGeometrySchema.parse(await page.evaluate(`(() => {${COMPOSER_BROWSER_HELPERS}
    const textarea = byTestId("composer-textarea");
    const listbox = Array.from(document.querySelectorAll('[role="listbox"]')).find((el) => el.checkVisibility());
    if (listbox === undefined) throw new Error("no visible listbox");
    let panel = listbox;
    for (let el = listbox; el !== null && el !== document.body && !el.contains(textarea); el = el.parentElement) if (isDrawn(el)) panel = el;
    const options = Array.from(listbox.querySelectorAll('[role="option"]'));
    let scroller = null;
    for (let el = options[0] ?? listbox; el !== null && el !== document.body && !el.contains(textarea); el = el.parentElement) {
      const s = getComputedStyle(el);
      if ((s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1) { scroller = el; break; }
    }
    const activeId = textarea.getAttribute("aria-activedescendant");
    const highlighted = options.find((el) => activeId !== null && activeId !== "" && el.id === activeId)
      ?? options.find((el) => el.getAttribute("aria-selected") === "true") ?? null;
    const p = box(panel);
    return {
      panel: p, capsule: box(capsuleOf()), messages: box(byTestId("conversation-scroll")),
      scroller: scroller === null ? null : { ...box(scroller), scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight },
      highlighted: highlighted === null ? null : box(highlighted),
    };
  })()`));
}

/** 页面上所有看得见的文字（文字节点，以及看得见的元素上的 aria-label / title），去掉首尾空白、去重。 */
export async function visibleStrings(page: Page): Promise<readonly string[]> {
  await settleFrames(page);
  return z.array(z.string()).parse(await page.evaluate(`(() => {
    const out = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const text = n.data.trim();
      const host = n.parentElement;
      if (text === "" || host === null || !host.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      if (Array.from(range.getClientRects()).some((r) => r.width > 0 && r.height > 0)) out.add(text);
    }
    for (const el of document.querySelectorAll("[aria-label], [title]")) {
      if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      for (const attr of ["aria-label", "title"]) { const v = (el.getAttribute(attr) ?? "").trim(); if (v !== "") out.add(v); }
    }
    return Array.from(out);
  })()`));
}

const MessagesSchema = z.record(z.string(), z.unknown());

/** SLASH_COMMANDS_UNAVAILABLE 在两份词典里的报错，取占位符 `{reason}` 之前那段（去掉结尾的括号）。 */
export async function unavailableMessagePrefix(locale: PickerLocale): Promise<string> {
  const entry = pathToFileURL(resolve(import.meta.dirname, "../../../packages/i18n/src/index.ts")).href;
  const loaded: unknown = await import(entry);
  const mod = z.object({ zhCnMessages: MessagesSchema, enMessages: MessagesSchema }).parse(
    typeof loaded === "object" && loaded !== null ? { ...loaded } : {},
  );
  const dict = locale === "zh-CN" ? mod.zhCnMessages : mod.enMessages;
  const template = z.string().parse(dict["errors.message.slash_commands_unavailable"]);
  return (template.split("{")[0] ?? "").replace(/[\s(（]+$/u, "");
}

/** 一个可以从外面兑现的 Promise，用来把某一次清单请求压住、到测试想要的时候再回。 */
export function gate<T>(): { readonly promise: Promise<T>; readonly open: (value: T) => void } {
  let open: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { open = done; });
  return { promise, open };
}
