import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import eslintReact from "@eslint-react/eslint-plugin";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

export const REPO_ROOT = resolve(import.meta.dirname, "..");

/**
 * 加载仓库真实的 eslint.config.ts，但关闭 TypeScript 类型服务。
 * 用于测纯 AST 规则、测试规则、体积/复杂度规则和 React hooks 规则，避免冷启动整仓 TypeScript Program。
 */
export function createSyntaxOnlyRepoEslint(): ESLint {
  return new ESLint({
    cwd: REPO_ROOT,
    overrideConfig: [
      tseslint.configs.disableTypeChecked,
      {
        files: ["apps/board/**/*.{ts,tsx}"],
        ...eslintReact.configs["disable-type-checked"],
      },
    ],
  });
}

export async function lintRepoSnippetSyntaxOnly(
  eslint: ESLint,
  code: string,
  relativePath: string,
): Promise<readonly string[]> {
  const results = await eslint.lintText(code, {
    filePath: resolve(REPO_ROOT, relativePath),
  });
  return results.flatMap((res) =>
    res.messages.map((msg) => msg.ruleId ?? "fatal"),
  );
}

/**
 * 加载仓库真实的 eslint.config.ts，但只对临时目录里的最小 tsconfig 启用类型检查
 * （types: [] + lib: ["ES5"]），避免加载整仓 100+ 文件与全部 @types。
 *
 * 每个样例写入独立真实文件并用 lintFiles 检查：CI=true 下 @typescript-eslint/typescript-estree
 * 会自动切到 single-run 模式（读磁盘文件而非 lintText 内存文本），写实文件可保证本地与 CI 行为完全一致。
 */
export async function lintMinimalTypedSamples(
  samples: readonly string[],
): Promise<readonly (readonly string[])[]> {
  const dir = await mkdtemp(join(tmpdir(), "orca-eslint-typed-"));
  try {
    const filePaths: string[] = [];
    for (const [idx, code] of samples.entries()) {
      const samplePath = join(dir, `sample-${String(idx)}.ts`);
      await writeFile(samplePath, code, "utf8");
      filePaths.push(samplePath);
    }

    const tsconfigPath = join(dir, "tsconfig.json");
    await writeFile(
      tsconfigPath,
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          lib: ["ES5"],
          types: [],
        },
        include: ["sample-*.ts"],
      }),
      "utf8",
    );

    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: join(REPO_ROOT, "eslint.config.ts"),
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: {
            parserOptions: {
              projectService: false,
              project: [tsconfigPath],
              tsconfigRootDir: dir,
            },
          },
        },
      ],
    });

    const results = await eslint.lintFiles(filePaths);
    const byPath = new Map<string, readonly string[]>(
      results.map((res) => [
        res.filePath,
        res.messages.map((msg) => msg.ruleId ?? "fatal"),
      ]),
    );
    return filePaths.map((p) => byPath.get(p) ?? []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
