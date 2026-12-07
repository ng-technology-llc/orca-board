import { createReadStream } from "node:fs";
import type { ReadStream } from "node:tty";

export type PassphrasePromptFn = (promptLabel: string) => Promise<string>;

function readHiddenLineFromTty(
  input: NodeJS.ReadStream,
  promptLabel: string,
): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const wasRaw = input.isRaw;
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

function isTtyReadStream(stream: unknown): stream is ReadStream {
  return (
    typeof stream === "object" &&
    stream !== null &&
    "isTTY" in stream &&
    stream.isTTY === true &&
    "setRawMode" in stream &&
    typeof stream.setRawMode === "function"
  );
}

export async function promptHiddenPassphrase(
  promptLabel: string,
): Promise<string> {
  if (isTtyReadStream(process.stdin)) {
    return readHiddenLineFromTty(process.stdin, promptLabel);
  }
  const devTty = createReadStream("/dev/tty");
  try {
    if (!isTtyReadStream(devTty)) {
      throw new Error(
        "无法打开交互式终端读取密码；请在交办人自己的交互式终端中运行，禁止通过命令行参数传递密码。",
      );
    }
    return await readHiddenLineFromTty(devTty, promptLabel);
  } finally {
    devTty.destroy();
  }
}
