import { expect, it } from "vitest";
import { requireAbsoluteEnvPath, type AbsolutePathResult } from "./guard/shim-config.ts";
import {
  assertValidShebangBinary,
  parseInstallShimsArgs,
  renderGhLauncherScript,
  renderGitLauncherScript,
  rewriteScriptShebang,
  shellSingleQuote,
} from "./guard/shim-installer-render.ts";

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
