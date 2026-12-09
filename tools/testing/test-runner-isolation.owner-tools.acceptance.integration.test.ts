// #216 验收：打回的测试（第 7 条：跑全部测试期间，测试的进程不打开交办人那份目录里的文件）。
// 本机实跑时抓到：测试里 `git push`（经 PATH 找 git）跑到的是本机装的防泄露替身，替身按写死的绝对路径
// 读交办人那份数据目录里的替身代码（orca-board/shims/...）和配置目录里的本机私人词配置。HOME、XDG 换成临时的挡不住它。
// 这里要求：测试进程和它起的子进程，经 PATH 找到的 git、gh 不是会去读交办人那份目录的程序。
// 测法：在测试进程里、和测试进程起的子进程里各取一次 PATH，按 PATH 找到 git、gh 实际会跑的文件（解开符号链接），
// 是文本脚本的话，里面不能出现交办人那份的三个目录（系统账号家目录下 .config/orca-board、.local/share/orca-board、
// .local/state/orca-board）。只读找到的这两个程序文件本身，不读、不碰交办人那份目录；报错只写目录名和程序名。
import { spawnSync } from "node:child_process";
import { accessSync, constants, openSync, readSync, closeSync, realpathSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { expect, it } from "vitest";

const TOOLS = ["git", "gh"] as const;
const OWNER_DIRS = [".config/orca-board", ".local/share/orca-board", ".local/state/orca-board"] as const;
const MAX_SCRIPT_BYTES = 1024 * 1024;

function findOnPath(name: string, pathValue: string): string | null {
  for (const dir of pathValue.split(delimiter)) {
    if (dir === "" || !isAbsolute(dir)) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return realpathSync(candidate);
    } catch (err: unknown) {
      const code = err instanceof Error && "code" in err ? err.code : null;
      if (code !== "ENOENT" && code !== "EACCES" && code !== "ENOTDIR") throw err;
    }
  }
  return null;
}

/** 文本脚本（#! 开头、不太大）的内容；二进制程序返回 null。 */
function scriptText(file: string): string | null {
  const size = statSync(file).size;
  if (size > MAX_SCRIPT_BYTES) return null;
  const buf = Buffer.alloc(size);
  const fd = openSync(file, "r");
  try {
    readSync(fd, buf, 0, size, 0);
  } finally {
    closeSync(fd);
  }
  return buf.subarray(0, 2).toString("latin1") === "#!" ? buf.toString("utf8") : null;
}

function ownerDirsReferencedBy(pathValue: string): string[] {
  const home = userInfo().homedir;
  const found: string[] = [];
  for (const tool of TOOLS) {
    const file = findOnPath(tool, pathValue);
    if (file === null) continue;
    const text = scriptText(file);
    if (text === null) continue;
    for (const rel of OWNER_DIRS) {
      if (text.includes(join(home, rel))) found.push(`${tool} 会读 ~/${rel}`);
    }
  }
  return found;
}

it("#216 7 测试进程经 PATH 找到的 git、gh 不会去读交办人那份目录", () => {
  expect(ownerDirsReferencedBy(process.env["PATH"] ?? "")).toEqual([]);
});

it("#216 7 测试进程起的子进程经 PATH 找到的 git、gh 不会去读交办人那份目录", () => {
  const r = spawnSync(process.execPath, ["-e", "process.stdout.write(process.env.PATH ?? '')"], { encoding: "utf8" });
  expect(r.status).toBe(0);
  expect(ownerDirsReferencedBy(r.stdout)).toEqual([]);
});
