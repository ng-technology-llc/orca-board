import { join } from "node:path";
import { runCliIfMain } from "./quality/check-shared.ts";
import { installShims, type InstallShimsResult } from "./guard/install-shims/shim-installer.ts";
import { INSTALL_SHIMS_USAGE, parseInstallShimsArgs } from "./guard/install-shims/shim-installer-render.ts";

function formatLegacyMigrationLines(result: InstallShimsResult): readonly string[] {
  switch (result.legacyMigration.status) {
    case "none":
      return [];
    case "migrated":
      return [
        `- 旧位置迁移：发现旧位置 ${result.legacyMigration.legacyDir}，已迁至新位置 ${result.installDir}，旧位置已清掉`,
      ];
    case "deferred_custom_bin_dir":
      return [
        `- 旧位置保留：检测到旧位置 ${result.legacyMigration.legacyDir} 仍在，因本次指定了非默认 --bin-dir，未清理旧位置；不传 --bin-dir 重新运行安装脚本后会自动迁走并清理`,
      ];
  }
}

async function runCli(): Promise<void> {
  const parsed = parseInstallShimsArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(parsed.error);
    process.exitCode = 1;
    return;
  }
  if (parsed.options.showHelp) {
    process.stdout.write(INSTALL_SHIMS_USAGE);
    return;
  }
  const result = await installShims(parsed.options);
  const lines = [
    `已安装防泄露替身（版本：${result.version}）`,
    `- 安装根目录：${result.installDir}`,
    `- 快照目录：${result.releaseDir}`,
    `- 快照 SHA-256：${result.digest}`,
    `- 当前指针：${result.currentLinkPath}`,
    `- git 启动文件：${result.gitShimPath}`,
    `- gh 启动文件：${result.ghShimPath}`,
    `- 原话库预建命令：${result.resolvedPaths.nodeBin} ${join(result.currentLinkPath, "owner-quote.mjs")} update`,
    `- bash：${result.resolvedPaths.bashBin}`,
    `- node：${result.resolvedPaths.nodeBin}`,
    `- 真 git：${result.resolvedPaths.realGit}`,
    `- 真 gh：${result.resolvedPaths.realGh}`,
    `- gitleaks：${result.resolvedPaths.gitleaksBin}`,
    `- 本机私人词配置：${result.resolvedPaths.privateConfig}`,
    ...formatLegacyMigrationLines(result),
    "",
  ];
  process.stdout.write(lines.join("\n"));
}

runCliIfMain(import.meta.url, "防泄露替身安装", runCli);
