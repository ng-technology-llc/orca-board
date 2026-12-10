/**
 * Reads board files as UTF-8 text inside a Vitest (Node) run. Vitest empties `.css` modules
 * (even with `?raw`), and the board tsconfig deliberately has no Node typings, so `node:fs`
 * is fetched at runtime with `process.getBuiltinModule` and called through type guards.
 */
type ReadText = (url: URL) => string;

function loadReadText(): ReadText {
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc !== "object" || proc === null) throw new Error("style tests must run under Node");
  const getBuiltinModule: unknown = Reflect.get(proc, "getBuiltinModule");
  if (typeof getBuiltinModule !== "function") throw new Error("process.getBuiltinModule is missing");
  const fs: unknown = Reflect.apply(getBuiltinModule, proc, ["node:fs"]);
  const readFileSync: unknown = typeof fs === "object" && fs !== null ? Reflect.get(fs, "readFileSync") : undefined;
  if (typeof readFileSync !== "function") throw new Error("node:fs readFileSync is missing");
  return (url: URL): string => {
    const text: unknown = Reflect.apply(readFileSync, fs, [url, "utf8"]);
    if (typeof text !== "string") throw new Error(`could not read ${url.href}`);
    return text;
  };
}

const readText = loadReadText();

export function readTextFile(url: URL): string {
  return readText(url);
}

export function readTextFileIfExists(url: URL): string | undefined {
  try {
    return readText(url);
  } catch (error: unknown) {
    const code: unknown = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
    if (code === "ENOENT") return undefined;
    throw error;
  }
}
