import { closeSync, openSync } from "node:fs";
import { ReadStream as TtyReadStream, isatty } from "node:tty";

export type PassphrasePromptFn = (promptLabel: string) => Promise<string>;

interface RawTtyInput {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  setRawMode(mode: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  setEncoding(encoding: BufferEncoding): unknown;
  on(event: "data", listener: (chunk: string) => void): unknown;
  once(event: "error", listener: (err: Error) => void): unknown;
  off(event: "data", listener: (chunk: string) => void): unknown;
  off(event: "error", listener: (err: Error) => void): unknown;
}

function readHiddenLineFromTty(
  input: RawTtyInput,
  promptLabel: string,
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const wasRaw = input.isRaw === true;
    process.stderr.write(promptLabel);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");

    let buffer = "";
    const cleanup = (): void => {
      input.off("data", onData);
      input.off("error", onError);
      input.setRawMode(wasRaw);
      input.pause();
    };
    const onError = (err: Error): void => {
      cleanup();
      rejectPromise(err);
    };
    const onData = (chunk: string): void => {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          cleanup();
          process.stderr.write("\n");
          rejectPromise(new Error("已取消输入密码。"));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stderr.write("\n");
          resolvePromise(buffer);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          buffer = buffer.slice(0, -1);
          continue;
        }
        buffer += ch;
      }
    };
    input.on("data", onData);
    input.once("error", onError);
  });
}

function isTtyReadStream(stream: unknown): stream is RawTtyInput {
  return (
    typeof stream === "object" &&
    stream !== null &&
    "isTTY" in stream &&
    stream.isTTY === true &&
    "setRawMode" in stream &&
    typeof stream.setRawMode === "function"
  );
}

function openControllingTtyFd(): number {
  try {
    return openSync("/dev/tty", "r");
  } catch (err: unknown) {
    throw new Error(
      "无法打开交互式控制终端（/dev/tty）读取密码；请在交办人自己的交互式终端中运行，禁止通过命令行参数传递密码。",
      { cause: err },
    );
  }
}

export async function promptHiddenPassphrase(
  promptLabel: string,
): Promise<string> {
  if (isTtyReadStream(process.stdin)) {
    return readHiddenLineFromTty(process.stdin, promptLabel);
  }
  const fd = openControllingTtyFd();
  if (!isatty(fd)) {
    closeSync(fd);
    throw new Error(
      "打开的 /dev/tty 不是交互式终端；请在交办人自己的交互式终端中运行。",
    );
  }
  const ttyStream = new TtyReadStream(fd);
  try {
    return await readHiddenLineFromTty(ttyStream, promptLabel);
  } finally {
    ttyStream.destroy();
  }
}
