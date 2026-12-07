import { spawn } from "node:child_process";
import { findRealBinary } from "./fs-binary.ts";
import { captureCommand } from "./types.ts";

export interface RealGhResult {
  readonly exitCode: number;
  readonly signal: NodeJS.Signals | null;
}

export async function readLocalGitFillMessages(params: {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly baseBranch?: string;
}): Promise<string> {
  const realGit = await findRealBinary({
    binaryName: "git",
    env: params.env,
    shimEnvVar: "ORCA_BOARD_GIT_SHIM",
    realEnvVar: "ORCA_BOARD_REAL_GIT",
    selfPaths: [],
    wrapperMarkers: ["check-git-push.ts", "git-push-shim.sh"],
  });
  if (realGit === null) throw new Error("未找到 git 可执行文件");

  const candidates =
    params.baseBranch !== undefined && params.baseBranch.length > 0
      ? [`origin/${params.baseBranch}`, params.baseBranch]
      : ["origin/HEAD", "origin/main", "origin/master", "main", "master"];

  let revRange = "HEAD";
  for (const ref of candidates) {
    const check = await captureCommand(
      realGit,
      ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
      params.cwd,
      params.env,
    );
    if (check.exitCode === 0) {
      revRange = `${ref}..HEAD`;
      break;
    }
  }
  const logRes = await captureCommand(
    realGit,
    ["log", "--format=%B", revRange],
    params.cwd,
    params.env,
  );
  if (logRes.exitCode !== 0) {
    const stderrText = logRes.stderr.trim();
    throw new Error(stderrText.length > 0 ? stderrText : `git log 退出码 ${String(logRes.exitCode)}`);
  }
  return logRes.stdout;
}

export function spawnRealGhProcess(params: {
  readonly binary: string;
  readonly args: readonly string[];
  readonly stdinBytes: Buffer | null;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<RealGhResult> {
  return new Promise<RealGhResult>((resolvePromise, rejectPromise) => {
    const currentDepth = Number(params.env["ORCA_BOARD_GH_DEPTH"] ?? "0");
    const nextDepth = Number.isFinite(currentDepth) ? currentDepth + 1 : 1;
    const child = spawn(params.binary, params.args, {
      cwd: params.cwd,
      env: { ...params.env, ORCA_BOARD_GH_DEPTH: String(nextDepth) },
      stdio: [params.stdinBytes === null ? "inherit" : "pipe", "inherit", "inherit"],
    });
    child.on("error", rejectPromise);
    child.on("close", (code, signal) => {
      resolvePromise({ exitCode: code ?? 1, signal });
    });
    if (params.stdinBytes !== null && child.stdin !== null) {
      child.stdin.on("error", () => {
        // 真 gh 提前退出时跳过 EPIPE，由 close 事件返回退出码
      });
      child.stdin.end(params.stdinBytes);
    }
  });
}
