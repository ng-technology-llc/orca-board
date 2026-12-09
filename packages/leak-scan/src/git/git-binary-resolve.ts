import {
  accessSync,
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readSync,
  statSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { isIgnorableFsProbeError } from "../shared/types.ts";

const GIT_SHIM_MARKERS: readonly string[] = [
  "check-git-push.mjs",
  "check-git-push.ts",
  "git-push-shim.sh",
  "ORCA_BOARD_SHIM_DIGEST",
];

/**
 * 替身启动脚本检测的读取上限（1 MiB）。
 * 正常 `#!` 启动文件约数 KB；超过上限的 `#!` 脚本无法确认后半段不含替身标记，
 * 按 fail-closed 原则视为替身跳过，避免误将替身当成真程序，同时防止超大文本文件耗尽内存。
 * 非 `#!` 开头的可执行文件（如真 git / gh 二进制）只读前 2 字节即放行，不受此上限影响。
 */
export const MAX_SHIM_SCRIPT_BYTES = 1024 * 1024;
const SHIM_READ_CHUNK_BYTES = 64 * 1024;
const SHEBANG_HASH = 0x23;
const SHEBANG_BANG = 0x21;

function isExecutableRegularFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch (err: unknown) {
    if (err !== null && typeof err === "object" && "code" in err) return false;
    throw err;
  }
}

function readExactPrefixSync(fd: number, length: number): { readonly buf: Buffer; readonly bytesRead: number } {
  const buf = Buffer.allocUnsafe(length);
  let bytesRead = 0;
  while (bytesRead < length) {
    const n = readSync(fd, buf, bytesRead, length - bytesRead, bytesRead);
    if (n === 0) break;
    bytesRead += n;
  }
  return { buf, bytesRead };
}

/**
 * 判断候选可执行文件是否为含指定标记的替身脚本：
 * - 先只读前 2 字节，非 `#!` 立即返回 false（真二进制不读全文，也不受上限限制）；
 * - 确认 `#!` 后按 `maxBytes` 上限循环读完全文再匹配 `markers`，不截断在开头固定字节数；
 * - 若脚本超过 `maxBytes` 或打开后的描述符不是普通文件，按 fail-closed 返回 true（宁可当替身跳过）。
 */
export function isShimScriptFileSync(
  filePath: string,
  markers: readonly string[],
  maxBytes: number = MAX_SHIM_SCRIPT_BYTES,
): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const st = fstatSync(fd);
    if (!st.isFile()) return true;

    const prefix = readExactPrefixSync(fd, 2);
    if (prefix.bytesRead < 2 || prefix.buf[0] !== SHEBANG_HASH || prefix.buf[1] !== SHEBANG_BANG) {
      return false;
    }

    if (st.size > maxBytes || prefix.bytesRead > maxBytes) return true;

    const chunks: Buffer[] = [prefix.buf];
    let total = prefix.bytesRead;
    for (;;) {
      const toRead = Math.min(SHIM_READ_CHUNK_BYTES, maxBytes - total + 1);
      const chunk = Buffer.allocUnsafe(toRead);
      const n = readSync(fd, chunk, 0, toRead, total);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) return true;
      chunks.push(chunk.subarray(0, n));
    }

    const content = Buffer.concat(chunks, total).toString("utf8");
    return markers.some((marker) => content.includes(marker));
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function isGitShimScript(filePath: string): boolean {
  try {
    return isShimScriptFileSync(filePath, GIT_SHIM_MARKERS);
  } catch (err: unknown) {
    if (isIgnorableFsProbeError(err)) return true;
    throw err;
  }
}

/**
 * Resolves bare `"git"` directly to the underlying system `git` binary by
 * skipping installed orca-board `git` shims on `PATH`. Explicit paths are
 * returned unchanged.
 */
export function resolveNonShimGitBinary(
  gitBin: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (gitBin !== "git") return gitBin;
  const pathVal = env["PATH"] ?? "";
  if (pathVal.length === 0) return gitBin;
  for (const dir of pathVal.split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, "git");
    if (!isExecutableRegularFile(candidate)) continue;
    if (isGitShimScript(candidate)) continue;
    return candidate;
  }
  return gitBin;
}
