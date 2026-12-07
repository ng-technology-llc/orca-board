import { realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { formatUnknownError } from "../check-shared.ts";
import { runGitleaksStdin } from "./gitleaks-runner.ts";
import { captureCommand } from "./types.ts";

function buildProbeGitHubToken(): string {
  return ["ghp", "_", "InstallProbe9", "AbCdEf1234", "GhIjKl5678", "MnOpQr90"].join("");
}

function getCurrentUid(): number {
  return typeof process.getuid === "function" ? process.getuid() : 0;
}

async function checkSinglePathTrust(
  targetPath: string,
  currentUid: number,
  kindLabel: string,
): Promise<string | null> {
  let info;
  try {
    info = await stat(targetPath);
  } catch (err: unknown) {
    return `无法检查${kindLabel}权限（${targetPath}：${formatUnknownError(err)}）`;
  }
  if (info.uid !== 0 && info.uid !== currentUid) {
    return `${kindLabel}属主不可信（${targetPath}，uid=${String(info.uid)}，仅允许 root 或当前账号）`;
  }
  if ((info.mode & 0o022) !== 0) {
    const modeOctal = (info.mode & 0o7777).toString(8).padStart(4, "0");
    return `${kindLabel}存在 group/other 写权限（${targetPath}，mode=${modeOctal}），请执行 chmod go-w 收紧权限`;
  }
  return null;
}

async function checkAncestorsTrust(targetPath: string, currentUid: number): Promise<string | null> {
  let cursor = dirname(targetPath);
  for (;;) {
    const err = await checkSinglePathTrust(cursor, currentUid, "父目录");
    if (err !== null) return err;
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return null;
}

/**
 * 校验二进制路径安全性：
 * - 文件自身（含 realpath 目标）属主必须为 root 或当前账号，且无 group/other 写位（mode & 0o022 === 0）。
 * - checkAncestors=true（自动发现模式）时，原始路径与 realpath 的各级父目录直至 / 也必须满足同样条件，自动拒绝 /tmp 与任意 group/other 可写目录。
 */
export async function checkBinaryPathTrust(
  candidatePath: string,
  options: { readonly checkAncestors: boolean },
): Promise<string | null> {
  if (!isAbsolute(candidatePath)) {
    return `路径必须是绝对路径：${candidatePath}`;
  }
  let resolvedPath: string;
  try {
    resolvedPath = await realpath(candidatePath);
  } catch (err: unknown) {
    return `无法解析真实路径（${candidatePath}：${formatUnknownError(err)}）`;
  }
  const currentUid = getCurrentUid();
  const selfErr = await checkSinglePathTrust(resolvedPath, currentUid, "目标文件");
  if (selfErr !== null) return selfErr;
  if (!options.checkAncestors) return null;

  const origAncErr = await checkAncestorsTrust(candidatePath, currentUid);
  if (origAncErr !== null) return origAncErr;
  if (resolvedPath !== candidatePath) {
    return checkAncestorsTrust(resolvedPath, currentUid);
  }
  return null;
}

export async function verifyBashBinary(
  bashBin: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const res = await captureCommand(bashBin, ["--version"], cwd, env);
  if (res.exitCode !== 0 || !/\bbash\b/i.test(res.stdout)) {
    return "指定的 bash 可执行文件无效（--version 校验失败）";
  }
  return null;
}

export async function verifyGhBinary(
  ghBin: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const res = await captureCommand(ghBin, ["--version"], cwd, env);
  if (res.exitCode !== 0 || !/^gh version\s+\d+\.\d+/i.test(res.stdout.trim())) {
    return "指定的 gh 可执行文件无效（--version 校验失败）";
  }
  return null;
}

export async function verifyGitleaksBinary(
  gitleaksBin: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const verRes = await captureCommand(gitleaksBin, ["version"], cwd, env);
  if (verRes.exitCode !== 0 || !/^v?\d+\.\d+\.\d+/i.test(verRes.stdout.trim())) {
    return "指定的 gitleaks 可执行文件无效（version 校验失败）";
  }
  const probeOutcome = await runGitleaksStdin({
    mode: "default",
    input: Buffer.from(`token=${buildProbeGitHubToken()}\n`, "utf8"),
    env,
    gitleaksBin,
  });
  if (
    probeOutcome.kind !== "leaks" ||
    !probeOutcome.findings.some((finding) => finding.RuleID === "github-pat")
  ) {
    return "指定的 gitleaks 探针校验失败（未能检出测试密钥，怀疑为无效或伪造二进制）";
  }
  return null;
}
