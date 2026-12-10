import { Terminal, type IBufferCell, type IBufferLine } from "@xterm/xterm";
import { resolveCellStyle, type ResolvedCellStyle } from "./terminal-colors.ts";

export interface XtermDomRenderer {
  resetAndResize(cols: number, rows: number): void;
  resize(cols: number, rows: number): void;
  writeBase64(base64Data: string): void;
  dispose(): void;
}

interface StyledRun {
  text: string;
  readonly style: ResolvedCellStyle;
}

const DEFAULT_SCROLLBACK = 2000;
const WHEEL_LINES_PER_STEP = 3;
const EMPTY_ROW_MARKER = "\u00a0";

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = globalThis.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function findLastSignificantCol(line: IBufferLine, cols: number, cell: IBufferCell): number {
  const limit = Math.min(cols, line.length);
  for (let x = limit - 1; x >= 0; x -= 1) {
    const loaded = line.getCell(x, cell);
    if (loaded === undefined || loaded.getWidth() === 0) continue;
    const ch = loaded.getChars();
    if (ch !== "" && ch !== " ") return x;
    if (resolveCellStyle(loaded).hasVisibleStyle) return x;
  }
  return -1;
}

function buildRowRuns(line: IBufferLine | undefined, cols: number, cell: IBufferCell): StyledRun[] {
  if (line === undefined) return [];
  const lastCol = findLastSignificantCol(line, cols, cell);
  if (lastCol < 0) return [];
  const runs: StyledRun[] = [];
  for (let x = 0; x <= lastCol; x += 1) {
    const loaded = line.getCell(x, cell);
    if (loaded === undefined || loaded.getWidth() === 0) continue;
    const raw = loaded.getChars();
    const ch = raw.length > 0 ? raw : " ";
    const style = resolveCellStyle(loaded);
    const prev = runs.at(-1);
    if (prev !== undefined && prev.style.key === style.key) {
      prev.text += ch;
    } else {
      runs.push({ text: ch, style });
    }
  }
  return runs;
}

function computeRowSignature(runs: readonly StyledRun[]): string {
  if (runs.length === 0) return "";
  return runs.map((run) => `${run.style.key}\u0000${run.text}`).join("\u0001");
}

function createStyledSpan(doc: Document, run: StyledRun): HTMLSpanElement {
  const span = doc.createElement("span");
  if (run.style.className.length > 0) span.className = run.style.className;
  if (run.style.fgHex !== null) span.style.color = run.style.fgHex;
  if (run.style.bgHex !== null) span.style.backgroundColor = run.style.bgHex;
  span.textContent = run.text;
  return span;
}

function renderRowElement(rowEl: HTMLDivElement, runs: readonly StyledRun[]): void {
  const doc = rowEl.ownerDocument;
  if (runs.length === 0) {
    rowEl.textContent = EMPTY_ROW_MARKER;
    return;
  }
  const frag = doc.createDocumentFragment();
  for (const run of runs) {
    frag.appendChild(createStyledSpan(doc, run));
  }
  rowEl.replaceChildren(frag);
}

function syncRowPool(
  container: HTMLElement,
  rowEls: HTMLDivElement[],
  signatures: string[],
  rows: number,
): void {
  const doc = container.ownerDocument;
  while (rowEls.length < rows) {
    const div = doc.createElement("div");
    div.className = "terminal-live-row";
    div.textContent = EMPTY_ROW_MARKER;
    container.appendChild(div);
    rowEls.push(div);
    signatures.push("");
  }
  while (rowEls.length > rows) {
    rowEls.pop()?.remove();
    signatures.pop();
  }
}

interface RendererState {
  readonly container: HTMLElement;
  readonly term: Terminal;
  readonly nullCell: IBufferCell;
  readonly rowEls: HTMLDivElement[];
  readonly signatures: string[];
  scrollOffset: number;
  disposed: boolean;
  rafHandle: number | null;
}

function paintViewport(state: RendererState): void {
  state.rafHandle = null;
  if (state.disposed) return;
  const buffer = state.term.buffer.active;
  const { cols, rows } = state.term;
  state.scrollOffset = Math.max(0, Math.min(state.scrollOffset, buffer.baseY));
  const viewportY = Math.max(0, buffer.baseY - state.scrollOffset);
  state.container.style.width = `${String(cols)}ch`;
  syncRowPool(state.container, state.rowEls, state.signatures, rows);
  for (let r = 0; r < rows; r += 1) {
    const rowEl = state.rowEls[r];
    if (rowEl === undefined) continue;
    const runs = buildRowRuns(buffer.getLine(viewportY + r), cols, state.nullCell);
    const sig = computeRowSignature(runs);
    if (sig === state.signatures[r]) continue;
    state.signatures[r] = sig;
    renderRowElement(rowEl, runs);
  }
}

function scheduleViewportPaint(state: RendererState): void {
  if (state.disposed || state.rafHandle !== null) return;
  if (typeof globalThis.requestAnimationFrame === "function") {
    state.rafHandle = globalThis.requestAnimationFrame(() => { paintViewport(state); });
  } else {
    paintViewport(state);
  }
}

function handleViewportWheel(state: RendererState, ev: WheelEvent): void {
  if (state.disposed || ev.deltaY === 0) return;
  const maxOffset = state.term.buffer.active.baseY;
  if (maxOffset <= 0) return;
  const step = ev.deltaY < 0 ? WHEEL_LINES_PER_STEP : -WHEEL_LINES_PER_STEP;
  const next = Math.max(0, Math.min(maxOffset, state.scrollOffset + step));
  if (next === state.scrollOffset) return;
  ev.preventDefault();
  state.scrollOffset = next;
  scheduleViewportPaint(state);
}

export function createXtermDomRenderer(container: HTMLElement): XtermDomRenderer {
  // Use @xterm/xterm strictly as the VT100/ANSI parser & buffer engine (never calling
  // term.open()), and paint visible rows via static token CSS classes + CSSOM styles
  // so Content-Security-Policy `style-src 'self'` is never violated.
  const term = new Terminal({
    cols: 80,
    rows: 24,
    scrollback: DEFAULT_SCROLLBACK,
    disableStdin: true,
    convertEol: false,
  });
  const state: RendererState = {
    container,
    term,
    nullCell: term.buffer.active.getNullCell(),
    rowEls: [],
    signatures: [],
    scrollOffset: 0,
    disposed: false,
    rafHandle: null,
  };
  const onWheel = (ev: WheelEvent): void => { handleViewportWheel(state, ev); };
  container.addEventListener("wheel", onWheel, { passive: false });

  return {
    resetAndResize(cols: number, rows: number): void {
      if (state.disposed) return;
      state.term.reset();
      state.term.resize(cols, rows);
      state.scrollOffset = 0;
      paintViewport(state);
    },
    resize(cols: number, rows: number): void {
      if (state.disposed) return;
      state.term.resize(cols, rows);
      scheduleViewportPaint(state);
    },
    writeBase64(base64Data: string): void {
      if (state.disposed || base64Data.length === 0) return;
      state.term.write(decodeBase64ToBytes(base64Data), () => { scheduleViewportPaint(state); });
    },
    dispose(): void {
      if (state.disposed) return;
      state.disposed = true;
      if (state.rafHandle !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(state.rafHandle);
        state.rafHandle = null;
      }
      state.container.removeEventListener("wheel", onWheel);
      state.container.replaceChildren();
      state.rowEls.length = 0;
      state.signatures.length = 0;
      state.term.dispose();
    },
  };
}
