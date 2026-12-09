// #242 验收（独立代码审查打回后补的）：4a③ 结果分类的两处漏洞。
// 打回②：gh 自身出错（没登录、找不到可执行文件、没权限执行）没拿到任何 HTTP 响应，不能当瞬时可重试，应落 hard_reject；超时、连接被拒照旧 transient。
// 打回③：PUT .../merge 回 200 但响应体不合格（空、不是 JSON、缺 merged 或 sha），不能当合成，应落 transient（由调用方按 ADR 0023 第 4 节先查 PR 是否已合）。
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GithubRepoSlugSchema } from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { createFrontGateMergePort } from "./front-gate-merge-port.ts";

const REPO = GithubRepoSlugSchema.parse("acme/demo");
const HEAD_SHA = "a".repeat(40);
const MERGED_SHA = "b".repeat(40);
const INPUT = { repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA } as const;
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "orca-merge-port-rework-"));
  tempDirs.push(dir);
  return dir;
}

function writeFakeGh(scriptBody: string, mode: number): string {
  const ghBin = join(makeTempDir(), "gh");
  writeFileSync(ghBin, `#!/bin/sh\n${scriptBody}\n`);
  chmodSync(ghBin, mode);
  return ghBin;
}

describe("#242 打回② gh 自身出错没拿到 HTTP 响应：认证、找不到、没权限落硬拒；网络错误仍瞬时", () => {
  it("#242 打回② gh 没登录（退出码 4，无 HTTP 响应）落 hard_reject", async () => {
    const ghBin = writeFakeGh(
      'cat > /dev/null\necho "To get started with GitHub CLI, please run:  gh auth login" >&2\nexit 4',
      0o755,
    );
    const outcome = await createFrontGateMergePort({ ghBin }).rebaseMerge(INPUT);
    expect(outcome.kind).toBe("hard_reject");
  });

  it("#242 打回② gh 可执行文件找不到（ENOENT）落 hard_reject", async () => {
    const ghBin = join(makeTempDir(), "no-such-gh");
    const outcome = await createFrontGateMergePort({ ghBin }).rebaseMerge(INPUT);
    expect(outcome.kind).toBe("hard_reject");
  });

  it("#242 打回② gh 没权限执行（EACCES）落 hard_reject", async () => {
    const ghBin = writeFakeGh("exit 0", 0o644);
    const outcome = await createFrontGateMergePort({ ghBin }).rebaseMerge(INPUT);
    expect(outcome.kind).toBe("hard_reject");
  });

  it("#242 打回② 对照：超时仍是 transient", async () => {
    const ghBin = writeFakeGh("exec sleep 5", 0o755);
    const outcome = await createFrontGateMergePort({ ghBin, timeoutMs: 150 }).rebaseMerge(INPUT);
    expect(outcome.kind).toBe("transient");
  });

  it("#242 打回② 对照：连接被拒（gh 报 dial tcp connection refused，无 HTTP 响应）仍是 transient", async () => {
    const ghBin = writeFakeGh(
      'cat > /dev/null\necho "error connecting to api.github.com: dial tcp 127.0.0.1:443: connect: connection refused" >&2\nexit 1',
      0o755,
    );
    const outcome = await createFrontGateMergePort({ ghBin }).rebaseMerge(INPUT);
    expect(outcome.kind).toBe("transient");
  });
});

function okResponse(body: unknown): Promise<{
  readonly kind: "response";
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}> {
  return Promise.resolve({
    kind: "response",
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
    body,
  });
}

describe("#242 打回③ PUT .../merge 回 200 但响应体不合格不能当合成", () => {
  const badBodies: ReadonlyArray<readonly [string, unknown]> = [
    ["响应体为空", null],
    ["响应体是空串", ""],
    ["响应体不是 JSON", "<html>OK</html>"],
    ["响应体是 {}（缺 merged 和 sha）", {}],
    ["缺 sha（只有 merged: true）", { merged: true }],
    ["缺 merged（只有 sha）", { sha: MERGED_SHA }],
    ["merged: true 但 sha 为空串", { merged: true, sha: "" }],
  ];

  for (const [label, body] of badBodies) {
    it(`#242 打回③ 200 + ${label}：结果不是 merged、也不是 already_merged，落 transient`, async () => {
      const port = createFrontGateMergePort({ runApi: () => okResponse(body) });
      const outcome = await port.rebaseMerge(INPUT);
      expect(outcome.kind).not.toBe("merged");
      expect(outcome.kind).not.toBe("already_merged");
      expect(outcome.kind).toBe("transient");
    });
  }

  it("#242 打回③ 对照：200 + merged: true + 非空 sha 仍是 merged", async () => {
    const port = createFrontGateMergePort({ runApi: () => okResponse({ merged: true, sha: MERGED_SHA, message: "Pull Request successfully merged" }) });
    expect(await port.rebaseMerge(INPUT)).toEqual({ kind: "merged", mergedSha: MERGED_SHA });
  });
});
