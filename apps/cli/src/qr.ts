import { encode } from "uqr";

export const ALT_SCREEN_ENTER = "\x1b[?1049h";
export const ALT_SCREEN_EXIT = "\x1b[?1049l";
export const CURSOR_HIDE = "\x1b[?25l";
export const CURSOR_SHOW = "\x1b[?25h";
export const SCREEN_CLEAR_HOME = "\x1b[2J\x1b[H";
const ANSI_BLACK_ON_WHITE = "\x1b[30;47m";
const ANSI_RESET = "\x1b[0m";

function selectHalfBlockChar(topDark: boolean, bottomDark: boolean): string {
  if (topDark && bottomDark) return "█";
  if (topDark) return "▀";
  if (bottomDark) return "▄";
  return " ";
}

export function renderTerminalQrCode(content: string): string {
  const { data } = encode(content, { ecc: "M", border: 2 });
  const lines: string[] = [];
  for (let y = 0; y < data.length; y += 2) {
    const topRow = data[y] ?? [];
    const bottomRow = data[y + 1] ?? [];
    let rowText = "";
    for (let x = 0; x < topRow.length; x += 1) {
      rowText += selectHalfBlockChar(topRow[x] === true, bottomRow[x] === true);
    }
    lines.push(`${ANSI_BLACK_ON_WHITE}${rowText}${ANSI_RESET}`);
  }
  return lines.join("\n");
}

export type PairingScreenExitReason = "user_exit" | "expired" | "signal";

export interface PairingScreenShowOptions {
  readonly content: string;
  readonly timeoutMs: number;
}

export interface PairingScreenSession {
  readonly isInteractiveTty: () => boolean;
  readonly show: (
    options: PairingScreenShowOptions,
  ) => Promise<{ readonly reason: PairingScreenExitReason }>;
}

export interface PairingScreenInputStream {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  readonly setRawMode?: (mode: boolean) => void;
  readonly resume: () => void;
  readonly pause: () => void;
  readonly on: (event: "data", listener: (chunk: Buffer | string) => void) => void;
  readonly off: (event: "data", listener: (chunk: Buffer | string) => void) => void;
}

export interface PairingScreenOutputStream {
  readonly isTTY?: boolean;
  readonly write: (text: string) => void;
}

export interface PairingScreenSignalTarget {
  readonly on: (event: "SIGINT" | "SIGTERM", listener: () => void) => void;
  readonly off: (event: "SIGINT" | "SIGTERM", listener: () => void) => void;
}

export interface PairingScreenIo {
  readonly stdin: PairingScreenInputStream;
  readonly stdout: PairingScreenOutputStream;
  readonly signals: PairingScreenSignalTarget;
}

function isExitKeyChunk(chunk: Buffer | string): boolean {
  const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
  return (
    text.includes("q") ||
    text.includes("Q") ||
    text.includes("\r") ||
    text.includes("\n") ||
    text.includes("\x1b") ||
    text.includes("\x03")
  );
}

function defaultPairingScreenIo(): PairingScreenIo {
  return {
    stdin: process.stdin,
    stdout: process.stdout,
    signals: process,
  };
}

export function createDefaultPairingScreenSession(
  io: PairingScreenIo = defaultPairingScreenIo(),
): PairingScreenSession {
  return {
    isInteractiveTty: () => Boolean(io.stdout.isTTY) && Boolean(io.stdin.isTTY),
    show: ({ content, timeoutMs }) =>
      new Promise<{ readonly reason: PairingScreenExitReason }>((resolvePromise) => {
        let finished = false;
        let wasRaw = false;

        const cleanup = (reason: PairingScreenExitReason): void => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          io.stdin.off("data", onData);
          io.signals.off("SIGINT", onSignal);
          io.signals.off("SIGTERM", onSignal);
          if (Boolean(io.stdin.isTTY) && typeof io.stdin.setRawMode === "function") {
            io.stdin.setRawMode(wasRaw);
          }
          io.stdin.pause();
          io.stdout.write(`${SCREEN_CLEAR_HOME}${CURSOR_SHOW}${ALT_SCREEN_EXIT}`);
          resolvePromise({ reason });
        };

        const onData = (chunk: Buffer | string): void => {
          if (isExitKeyChunk(chunk)) cleanup("user_exit");
        };
        const onSignal = (): void => {
          cleanup("signal");
        };

        if (Boolean(io.stdin.isTTY) && typeof io.stdin.setRawMode === "function") {
          wasRaw = Boolean(io.stdin.isRaw);
          io.stdin.setRawMode(true);
        }
        io.stdin.resume();
        io.stdin.on("data", onData);
        io.signals.on("SIGINT", onSignal);
        io.signals.on("SIGTERM", onSignal);

        io.stdout.write(
          `${ALT_SCREEN_ENTER}${CURSOR_HIDE}${SCREEN_CLEAR_HOME}${content}\n`,
        );

        const timer = setTimeout(() => {
          cleanup("expired");
        }, Math.max(1000, timeoutMs));
      }),
  };
}
