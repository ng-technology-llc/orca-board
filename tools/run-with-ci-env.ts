import { spawn } from "node:child_process";
import { CI_ENV_NOTICE, buildCiCheckEnv } from "./ci-guards/ci-env/ci-env.ts";
import { runCliIfMain } from "./quality/check-shared.ts";

function spawnWithCiEnv(
  command: string,
  args: readonly string[],
): Promise<number> {
  return new Promise<number>((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, {
      env: buildCiCheckEnv(process.env),
      stdio: "inherit",
      shell: process.platform === "win32",
    });

    child.on("error", (error) => {
      rejectPromise(
        new Error(
          `启动检查命令 "${command}" 失败：${error.message}。请先运行 pnpm install 确认工具已安装。`,
          { cause: error },
        ),
      );
    });

    child.on("close", (code, signal) => {
      if (code !== null) {
        resolvePromise(code);
        return;
      }
      process.stderr.write(
        `检查命令 "${command}" 被信号 ${signal ?? "UNKNOWN"} 终止。\n`,
      );
      resolvePromise(1);
    });
  });
}

async function runCli(): Promise<void> {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (command === undefined || command.length === 0) {
    process.stderr.write(
      "用法错误：请提供要执行的检查命令，例如 node tools/run-with-ci-env.ts vitest run。\n",
    );
    process.exitCode = 1;
    return;
  }

  const exitCode = await spawnWithCiEnv(command, argv.slice(1));
  if (exitCode !== 0) {
    process.stderr.write(`\n${CI_ENV_NOTICE}\n`);
    process.exitCode = exitCode;
  }
}

runCliIfMain(import.meta.url, "CI 环境变量统一检查包装器", runCli);
