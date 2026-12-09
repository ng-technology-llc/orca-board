// #229 验收预写：第 5 条前半。发版签名公钥的位置不动：接口清单里写的仓库路径还是原来那个，
// 命令工具验签时去读的也正是仓库里这个文件（public-key.ts 和 release/ 文件夹没挪）。
import { resolve } from "node:path";
import { RELEASE_PUBLIC_KEY_REPO_PATH } from "@orca-board/contract";
import { expect, it } from "vitest";
import { loadPinnedReleasePublicKey } from "./public-key.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const ORIGINAL_REPO_PATH = "apps/cli/src/release/release-signing.pub.pem";

it("第 5 条：接口清单里的发版签名公钥仓库路径没变", () => {
  expect(RELEASE_PUBLIC_KEY_REPO_PATH).toBe(ORIGINAL_REPO_PATH);
});

it("第 5 条：命令工具验签时去读的公钥文件就是仓库里的 apps/cli/src/release/release-signing.pub.pem", async () => {
  const asked: string[] = [];
  const result = await loadPinnedReleasePublicKey({
    readFileText: (filePath) => {
      asked.push(filePath);
      return Promise.resolve(null);
    },
  });
  expect(asked).toEqual([resolve(REPO_ROOT, ORIGINAL_REPO_PATH)]);
  expect(result.ok).toBe(false);
});
