import { expect, it } from "vitest";
import { requireAbsoluteEnvPath, type AbsolutePathResult } from "../git-push/shim-config.ts";
import {
  INSTALL_SHIMS_USAGE,
  assertValidShebangBinary,
  parseInstallShimsArgs,
  renderGhLauncherScript,
  renderGitLauncherScript,
  rewriteScriptShebang,
  shellSingleQuote,
} from "./shim-installer-render.ts";
import { evaluateStatTrust, isExclusiveUpgFromEtc } from "./shim-probes.ts";

function requireErrorReason(result: AbsolutePathResult): string {
  if (result.ok) {
    throw new Error(`预期失败，但返回 ok=${result.path}`);
  }
  return result.reason;
}

it("parseInstallShimsArgs 正确解析参数、帮助并拒绝未知或空参数", () => {
  expect(parseInstallShimsArgs([])).toEqual({ ok: true, options: { showHelp: false } });
  expect(parseInstallShimsArgs(["--help"])).toEqual({ ok: true, options: { showHelp: true } });
  expect(
    parseInstallShimsArgs([
      "--bin-dir",
      "/tmp/bin",
      "--install-dir",
      "/tmp/shims",
      "--real-git",
      "/usr/bin/git",
      "--real-gh",
      "/usr/bin/gh",
      "--node-bin",
      "/usr/local/bin/node",
      "--gitleaks-bin",
      "/usr/local/bin/gitleaks",
      "--private-config",
      "/tmp/private.toml",
      "--bash-bin",
      "/usr/bin/bash",
    ]),
  ).toEqual({
    ok: true,
    options: {
      showHelp: false,
      binDir: "/tmp/bin",
      installDir: "/tmp/shims",
      realGit: "/usr/bin/git",
      realGh: "/usr/bin/gh",
      nodeBin: "/usr/local/bin/node",
      gitleaksBin: "/usr/local/bin/gitleaks",
      privateConfig: "/tmp/private.toml",
      bashBin: "/usr/bin/bash",
    },
  });

  expect(parseInstallShimsArgs(["--unknown"]).ok).toBe(false);
  expect(parseInstallShimsArgs(["--bin-dir"]).ok).toBe(false);
  expect(parseInstallShimsArgs(["--bin-dir", "   "]).ok).toBe(false);
  expect(INSTALL_SHIMS_USAGE).toContain("orca-board-shims");
  expect(INSTALL_SHIMS_USAGE).not.toContain("orca-board/shims");
});

it("shellSingleQuote、rewriteScriptShebang 与 shebang 校验安全处理特殊字符并拒绝非法路径", () => {
  expect(shellSingleQuote("/tmp/my 'dir'/file")).toBe("'/tmp/my '\\''dir'\\''/file'");
  expect(() => shellSingleQuote("/tmp/bad\npath")).toThrow();
  expect(() => {
    assertValidShebangBinary("bash");
  }).toThrow();
  expect(() => {
    assertValidShebangBinary("/tmp/dir with space/bash");
  }).toThrow();

  expect(rewriteScriptShebang("#!/usr/bin/env bash\necho ok\n", "/usr/bin/bash")).toBe(
    "#!/usr/bin/bash\necho ok\n",
  );
  expect(rewriteScriptShebang("echo ok\n", "/bin/bash")).toBe("#!/bin/bash\necho ok\n");
});

it("生成的 git 与 gh 启动脚本全部写死绝对路径与快照摘要且不依赖 env / PATH / HOME", () => {
  const digest = "a".repeat(64);
  const params = {
    version: "abc12345-deadbeef",
    digest,
    bashBin: "/usr/bin/bash",
    nodeBin: "/opt/node/bin/node",
    realGit: "/usr/bin/git",
    realGh: "/usr/bin/gh",
    gitleaksBin: "/opt/bin/gitleaks",
    privateConfig: "/opt/cfg/my 'private'.toml",
    gitShimPath: "/opt/local/bin/git",
    ghShimPath: "/opt/local/bin/gh",
    releaseDir: "/opt/share/orca-board/shims/releases/abc12345-deadbeef",
  };

  const gitScript = renderGitLauncherScript(params);
  expect(gitScript.startsWith("#!/usr/bin/bash\n")).toBe(true);
  expect(gitScript).not.toContain("/usr/bin/env");
  expect(gitScript).not.toContain("$HOME");
  expect(gitScript).not.toContain("git-push-shim.sh");
  expect(gitScript).toContain(`ORCA_BOARD_SHIM_DIGEST='${digest}'`);
  expect(gitScript).toContain("ORCA_BOARD_REAL_GIT='/usr/bin/git'");
  expect(gitScript).toContain("ORCA_BOARD_NODE_BIN='/opt/node/bin/node'");
  expect(gitScript).toContain("ORCA_BOARD_GITLEAKS_BIN='/opt/bin/gitleaks'");
  expect(gitScript).toContain("ORCA_BOARD_PRIVATE_GITLEAKS='/opt/cfg/my '\\''private'\\''.toml'");
  expect(gitScript).toContain(
    "exec '/opt/node/bin/node' '/opt/share/orca-board/shims/releases/abc12345-deadbeef/check-git-push.mjs' \"$@\"",
  );

  const ghScript = renderGhLauncherScript(params);
  expect(ghScript.startsWith("#!/usr/bin/bash\n")).toBe(true);
  expect(ghScript).not.toContain("/usr/bin/env");
  expect(ghScript).not.toContain("$HOME");
  expect(ghScript).toContain(`ORCA_BOARD_SHIM_DIGEST='${digest}'`);
  expect(ghScript).toContain("ORCA_BOARD_REAL_GH='/usr/bin/gh'");
  expect(ghScript).toContain("ORCA_BOARD_REAL_GIT='/usr/bin/git'");
  expect(ghScript).toContain("ORCA_BOARD_GITLEAKS_BIN='/opt/bin/gitleaks'");
  expect(ghScript).toContain(
    "exec '/opt/node/bin/node' '/opt/share/orca-board/shims/releases/abc12345-deadbeef/check-outbound-github.mjs' \"$@\"",
  );
});

it("requireAbsoluteEnvPath 拒绝缺失、空白与相对路径并给出重装提示", () => {
  const missingReason = requireErrorReason(
    requireAbsoluteEnvPath({}, "ORCA_BOARD_PRIVATE_GITLEAKS", "本机私人词配置"),
  );
  expect(missingReason).toContain("ORCA_BOARD_PRIVATE_GITLEAKS");
  expect(missingReason).toContain("install-shims");

  const relativeReason = requireErrorReason(
    requireAbsoluteEnvPath(
      { ORCA_BOARD_PRIVATE_GITLEAKS: "relative/path.toml" },
      "ORCA_BOARD_PRIVATE_GITLEAKS",
      "本机私人词配置",
    ),
  );
  expect(relativeReason).toContain("绝对路径");
  expect(relativeReason).toContain("install-shims");

  expect(
    requireAbsoluteEnvPath(
      { ORCA_BOARD_PRIVATE_GITLEAKS: "/abs/path.toml" },
      "ORCA_BOARD_PRIVATE_GITLEAKS",
      "本机私人词配置",
    ),
  ).toEqual({ ok: true, path: "/abs/path.toml" });
});

it("UPG 权限判定：放行当前账号独占私有组 0775 与 root:root 0775，拒绝共享组 0775 与任意 other 写位", () => {
  const etcGroupText = [
    "root:x:0:",
    "alice:x:1000:",
    "shared:x:2000:alice,bob",
    "bobgrp:x:1001:",
  ].join("\n");
  const etcPasswdText = [
    "root:x:0:0:root:/root:/bin/bash",
    "alice:x:1000:1000:Alice:/home/alice:/bin/bash",
    "bob:x:1001:1001:Bob:/home/bob:/bin/bash",
    "charlie:x:1002:2000:Charlie:/home/charlie:/bin/bash",
  ].join("\n");

  expect(
    isExclusiveUpgFromEtc({ gid: 1000, currentUid: 1000, username: "alice", etcGroupText, etcPasswdText }),
  ).toBe(true);
  expect(
    isExclusiveUpgFromEtc({ gid: 2000, currentUid: 1000, username: "alice", etcGroupText, etcPasswdText }),
  ).toBe(false);
  expect(
    isExclusiveUpgFromEtc({ gid: 1001, currentUid: 1000, username: "alice", etcGroupText, etcPasswdText }),
  ).toBe(false);

  const policy = {
    currentUid: 1000,
    currentGid: 1000,
    isExclusiveUserPrivateGroup: (gid: number): boolean =>
      isExclusiveUpgFromEtc({ gid, currentUid: 1000, username: "alice", etcGroupText, etcPasswdText }),
  };

  expect(
    evaluateStatTrust({ targetPath: "/home/alice/.local/bin", uid: 1000, gid: 1000, mode: 0o40775, kindLabel: "父目录", policy }),
  ).toBeNull();
  expect(
    evaluateStatTrust({ targetPath: "/usr/local/bin", uid: 0, gid: 0, mode: 0o40775, kindLabel: "父目录", policy }),
  ).toBeNull();
  expect(
    evaluateStatTrust({ targetPath: "/opt/shared/bin", uid: 1000, gid: 2000, mode: 0o40775, kindLabel: "父目录", policy }),
  ).toContain("共享用户组写权限");
  expect(
    evaluateStatTrust({ targetPath: "/tmp", uid: 0, gid: 0, mode: 0o41777, kindLabel: "父目录", policy }),
  ).toContain("other 写权限");
  expect(
    evaluateStatTrust({ targetPath: "/home/bob/bin", uid: 1001, gid: 1001, mode: 0o40755, kindLabel: "父目录", policy }),
  ).toContain("属主不可信");
});
