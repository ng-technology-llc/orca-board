import { expect, it } from "vitest";
import { analyzeGhCommand } from "../index.ts";

const BOUND_REPO = "ng-technology-llc/orca-board";

it("正常用法：绑定仓库下的合法完整资源 URL 与含斜杠分支名照常放行", () => {
  const allowedReadCases: ReadonlyArray<readonly string[]> = [
    ["pr", "view", "https://github.com/ng-technology-llc/orca-board/pull/167"],
    ["pr", "diff", "https://github.com/ng-technology-llc/orca-board/pull/167"],
    ["pr", "checks", "https://github.com/ng-technology-llc/orca-board/pull/167"],
    ["issue", "view", "https://github.com/ng-technology-llc/orca-board/issues/166"],
    ["pr", "view", "feat/166-outbound-args"],
    ["pr", "diff", "feat/166-outbound-args"],
  ];

  for (const mode of ["strict-allowlist", "guard"] as const) {
    for (const args of allowedReadCases) {
      expect(
        analyzeGhCommand(args, { boundRepo: BOUND_REPO, mode }),
        `mode=${mode} 下合法本仓 URL 或分支名应放行：gh ${args.join(" ")}`,
      ).toMatchObject({ kind: "passthrough" });
    }
  }
});

it("防绕过：gh 读命令位置参数含 userinfo、双斜杠或 % 编码的跨仓 URL 必须被拒", () => {
  const bypassUrlCases: ReadonlyArray<readonly string[]> = [
    ["pr", "view", "https://x@github.com/other-org/private/pull/1"],
    ["issue", "view", "https://user:pass@github.com/other-org/private/issues/2"],
    ["pr", "diff", "https://x@github.com/other-org/private/pull/1"],
    ["pr", "view", "https://github.com//other-org/private/pull/1"],
    ["pr", "checks", "https://github.com/other-org//private/pull/1"],
    ["pr", "view", "https://github.com/other-org/private%2egit/pull/1"],
    ["issue", "view", "https://github.com/other-org/priv%61te/issues/1"],
    ["pr", "view", "https://github.com/ng-technology-llc/orca-board/..%2f..%2fother-org/private/pull/1"],
  ];

  for (const mode of ["strict-allowlist", "guard"] as const) {
    for (const args of bypassUrlCases) {
      expect(
        analyzeGhCommand(args, { boundRepo: BOUND_REPO, mode }),
        `mode=${mode} 下跨仓变形 URL 必须 fail-closed 拒绝：gh ${args.join(" ")}`,
      ).toMatchObject({ kind: "deny" });
    }
  }
});
