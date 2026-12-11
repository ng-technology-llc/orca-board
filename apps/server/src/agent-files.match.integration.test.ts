// 验收测试：#514 第 2 条，模糊匹配和排序（在后台做）。只断言小单写明的几条规矩，同档之外的细节顺序不管。
import { expect, it } from "vitest";
import { okReply, paths, sortedPaths } from "./agent-files-reply-test-fixture.ts";
import { withFilesEnv, type FilesEnv } from "./agent-files-test-fixture.ts";

const FILES = [
  "composer.css",
  "deep/nested/folder/composer-panel.tsx",
  "src/composer/index.ts",
  "README.md",
  "docs/readme.md",
  "notes.txt",
  "alpha-1.txt",
  "alpha-2.txt",
  "alpha-3.txt",
  "alpha-4.txt",
  "alpha-5.txt",
];
const BIG_LIMIT = 200;

async function withRepo(body: (env: FilesEnv, agentId: string) => Promise<void>): Promise<void> {
  await withFilesEnv({ repos: { app: { committed: FILES } }, terminals: [{ name: "claude-a", provider: "claude", cwd: "app" }] }, async (env) => {
    await body(env, env.agentId("claude-a"));
  });
}

it("第 2 条：query 不分大小写；匹配不上的不出现", async () => {
  await withRepo(async (env, agentId) => {
    const upper = okReply(await env.listFiles(agentId, { query: "ReAdMe", limit: BIG_LIMIT }));
    expect(sortedPaths(upper)).toEqual(["README.md", "docs/readme.md"].sort());
    const lower = okReply(await env.listFiles(agentId, { query: "notes", limit: BIG_LIMIT }));
    expect(paths(lower)).toEqual(["notes.txt"]);
    const none = okReply(await env.listFiles(agentId, { query: "zzqx", limit: BIG_LIMIT }));
    expect(paths(none)).toEqual([]);
    expect(none.truncated).toBe(false);
  });
});

it("第 2 条：隔字也能匹配（cmpsr 匹配到 composer.css），字的顺序不对的不算", async () => {
  await withRepo(async (env, agentId) => {
    const reply = okReply(await env.listFiles(agentId, { query: "cmpsr", limit: BIG_LIMIT }));
    expect(paths(reply)).toContain("composer.css");
    expect(paths(reply)).not.toContain("notes.txt");
    const reversed = okReply(await env.listFiles(agentId, { query: "rspmc", limit: BIG_LIMIT }));
    expect(paths(reversed)).not.toContain("composer.css");
  });
});

it("第 2 条：文件名开头对上的排在只在上层目录名里对上的前面（即使路径更长）", async () => {
  await withRepo(async (env, agentId) => {
    const order = paths(okReply(await env.listFiles(agentId, { query: "compo", limit: BIG_LIMIT })));
    expect(order).toContain("deep/nested/folder/composer-panel.tsx");
    expect(order).toContain("src/composer/index.ts");
    expect(order.indexOf("deep/nested/folder/composer-panel.tsx")).toBeLessThan(order.indexOf("src/composer/index.ts"));
    expect(order.indexOf("composer.css")).toBeLessThan(order.indexOf("src/composer/index.ts"));
  });
});

it("第 2 条：同档里路径短的在前", async () => {
  await withRepo(async (env, agentId) => {
    const readme = paths(okReply(await env.listFiles(agentId, { query: "readme", limit: BIG_LIMIT })));
    expect(readme).toEqual(["README.md", "docs/readme.md"]);
    const composer = paths(okReply(await env.listFiles(agentId, { query: "composer", limit: BIG_LIMIT })));
    expect(composer.indexOf("composer.css")).toBeLessThan(composer.indexOf("deep/nested/folder/composer-panel.tsx"));
  });
});

it("第 2 条：匹配的超过 limit 时只给 limit 条、truncated: true；不超过时 truncated: false", async () => {
  await withRepo(async (env, agentId) => {
    const cut = okReply(await env.listFiles(agentId, { query: "alpha", limit: 2 }));
    expect(cut.files).toHaveLength(2);
    expect(cut.truncated).toBe(true);
    for (const path of paths(cut)) expect(path).toMatch(/^alpha-\d\.txt$/u);
    const whole = okReply(await env.listFiles(agentId, { query: "alpha", limit: 5 }));
    expect(sortedPaths(whole)).toEqual(["alpha-1.txt", "alpha-2.txt", "alpha-3.txt", "alpha-4.txt", "alpha-5.txt"]);
    expect(whole.truncated).toBe(false);
    const empty = okReply(await env.listFiles(agentId, { limit: 3 }));
    expect(empty.files).toHaveLength(3);
    expect(empty.truncated).toBe(true);
  });
});
