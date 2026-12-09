// #229 验收预写：第 4 条（类型探针）。看板、命令工具里的 ADR 0022 类型探针搬家后，在真仓库、真 tsconfig 下逐个编译：
// 仍然报它原本期望的错误码，而且不是「找不到模块」（探针引的文件搬走了、路径没跟着改，就会只剩找不到模块）。
import { expect, it } from "vitest";
import { BOARD_PROBES, SERVER_PROBES, type ProbeCase } from "./ts-probe-cases.ts";

const APP_PREFIXES = ["apps/board/", "apps/cli/"] as const;
// 主干上看板、命令工具里的探针（搬家只改路径，不增不减）。
const ORIGINAL_APP_PROBE_IDS = ["board-client-no-launch", "board-client-no-send-message"] as const;

const APP_PROBES: readonly ProbeCase[] = [...SERVER_PROBES, ...BOARD_PROBES].filter((probe) =>
  APP_PREFIXES.some((prefix) => probe.relPath.startsWith(prefix)),
);

it("第 4 条：看板、命令工具里的类型探针还是主干上那几个（搬家不增不减）", () => {
  expect(APP_PROBES.map((probe) => probe.id).sort()).toEqual([...ORIGINAL_APP_PROBE_IDS]);
});
