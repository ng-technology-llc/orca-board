import { runCliIfMain } from "./quality/check-shared.ts";
import { installShims } from "./guard/install-shims/shim-installer.ts";
import { INSTALL_SHIMS_USAGE, parseInstallShimsArgs } from "./guard/install-shims/shim-installer-render.ts";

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
    `- 快照目录：${result.releaseDir}`,
    `- 快照 SHA-256：${result.digest}`,
    `- 当前指针：${result.currentLinkPath}`,
    `- git 启动文件：${result.gitShimPath}`,
    `- gh 启动文件：${result.ghShimPath}`,
    `- bash：${result.resolvedPaths.bashBin}`,
    `- node：${result.resolvedPaths.nodeBin}`,
    `- 真 git：${result.resolvedPaths.realGit}`,
    `- 真 gh：${result.resolvedPaths.realGh}`,
    `- gitleaks：${result.resolvedPaths.gitleaksBin}`,
    `- 本机私人词配置：${result.resolvedPaths.privateConfig}`,
    "",
  ];
  process.stdout.write(lines.join("\n"));
}

runCliIfMain(import.meta.url, "防泄露替身安装", runCli);
