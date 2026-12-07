import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import eslintReact from "@eslint-react/eslint-plugin";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";

export const REPO_ROOT = resolve(import.meta.dirname, "..");

export interface TypedJsxLintMessage {
  readonly ruleId: string;
  readonly message: string;
}

const MINIMAL_JSX_DECLARATIONS = [
  "declare namespace JSX {",
  "  interface Element { readonly __jsxElement: true; }",
  "  interface IntrinsicElements {",
  "    [elemName: string]: {",
  "      readonly children?: unknown;",
  "      readonly className?: string;",
  "      readonly placeholder?: string | undefined;",
  "      readonly title?: string | undefined;",
  '      readonly "aria-label"?: string | undefined;',
  "      readonly alt?: string | undefined;",
  "      readonly type?: string | undefined;",
  "    };",
  "  }",
  "}",
  "",
].join("\n");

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
        files: ["apps/**/*.{ts,tsx}", "packages/**/*.{ts,tsx}"],
        rules: {
          "orca/no-hardcoded-jsx-text": "off",
          "orca/no-non-hub-ai-dispatch": "off",
          "orca/no-direct-hub-state-mutation": "off",
        },
      },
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

export interface TypedJsxSampleInput {
  readonly code: string;
  readonly relativePath?: string;
}

async function runMinimalTypedLint(params: {
  readonly dir: string;
  readonly entries: readonly { readonly relativePath: string; readonly code: string }[];
  readonly compilerOptions: Readonly<Record<string, unknown>>;
  readonly include: readonly string[];
}): Promise<readonly (readonly TypedJsxLintMessage[])[]> {
  const filePaths: string[] = [];
  for (const entry of params.entries) {
    const samplePath = join(params.dir, entry.relativePath);
    await mkdir(dirname(samplePath), { recursive: true });
    await writeFile(samplePath, entry.code, "utf8");
    filePaths.push(samplePath);
  }

  const tsconfigPath = join(params.dir, "tsconfig.json");
  await writeFile(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        types: [],
        ...params.compilerOptions,
      },
      include: params.include,
    }),
    "utf8",
  );

  const eslint = new ESLint({
    cwd: params.dir,
    overrideConfigFile: join(REPO_ROOT, "eslint.config.ts"),
    overrideConfig: [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
          parserOptions: {
            projectService: false,
            project: [tsconfigPath],
            tsconfigRootDir: params.dir,
          },
        },
      },
    ],
  });

  const results = await eslint.lintFiles(filePaths);
  const byPath = new Map<string, readonly TypedJsxLintMessage[]>(
    results.map((res) => [
      res.filePath,
      res.messages.map((msg) => ({ ruleId: msg.ruleId ?? "fatal", message: msg.message })),
    ]),
  );
  return filePaths.map((p) => byPath.get(p) ?? []);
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
    const results = await runMinimalTypedLint({
      dir,
      entries: samples.map((code, idx) => ({
        relativePath: `sample-${String(idx)}.ts`,
        code,
      })),
      compilerOptions: { lib: ["ES5"] },
      include: ["sample-*.ts"],
    });
    return results.map((msgs) => msgs.map((m) => m.ruleId));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface MinimalTypedRepoEntry {
  readonly relativePath: string;
  readonly code: string;
}

/**
 * 加载仓库真实的 eslint.config.ts，在最小隔离目录中写入一组文件并按真实路径启用类型检查。
 * 用于验证依赖跨文件类型溯源的架构边界规则（如中枢边界规则）在真实配置下能精准拦截。
 */
export async function lintMinimalTypedRepoSamples(params: {
  readonly supportFiles: readonly MinimalTypedRepoEntry[];
  readonly targets: readonly MinimalTypedRepoEntry[];
}): Promise<readonly (readonly TypedJsxLintMessage[])[]> {
  const dir = await mkdtemp(join(tmpdir(), "orca-eslint-repo-typed-"));
  try {
    for (const file of params.supportFiles) {
      const fullPath = join(dir, file.relativePath);
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, file.code, "utf8");
    }
    return await runMinimalTypedLint({
      dir,
      entries: params.targets,
      compilerOptions: { lib: ["ES2022"] },
      include: [
        ...params.supportFiles.map((f) => f.relativePath),
        ...params.targets.map((t) => t.relativePath),
      ],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * 加载仓库真实的 eslint.config.ts，在最小隔离目录中对指定 `.tsx` 文件
 * 启用完整类型检查（带仓库真实的 `packages/i18n/src/types.ts`），用于验证
 * `orca/no-hardcoded-jsx-text` 的 `LocalizedText` 类型区分、展开属性与防伪造检查。
 */
export async function lintMinimalTypedJsxSamples(
  samples: readonly (string | TypedJsxSampleInput)[],
): Promise<readonly (readonly TypedJsxLintMessage[])[]> {
  const dir = await mkdtemp(join(tmpdir(), "orca-eslint-jsx-"));
  try {
    const i18nTypesTarget = join(dir, "packages", "i18n", "src", "types.ts");
    await mkdir(dirname(i18nTypesTarget), { recursive: true });
    const i18nTypesSource = await readFile(
      join(REPO_ROOT, "packages", "i18n", "src", "types.ts"),
      "utf8",
    );
    await writeFile(i18nTypesTarget, i18nTypesSource, "utf8");
    await writeFile(join(dir, "jsx-env.d.ts"), MINIMAL_JSX_DECLARATIONS, "utf8");

    const entries = samples.map((item, idx) =>
      typeof item === "string"
        ? { relativePath: `apps/board/src/sample-${String(idx)}.tsx`, code: item }
        : {
            relativePath:
              item.relativePath ?? `apps/board/src/sample-${String(idx)}.tsx`,
            code: item.code,
          },
    );
    return await runMinimalTypedLint({
      dir,
      entries,
      compilerOptions: { jsx: "preserve", lib: ["ES2022"] },
      include: [
        "jsx-env.d.ts",
        "packages/i18n/src/types.ts",
        ...entries.map((entry) => entry.relativePath),
      ],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
