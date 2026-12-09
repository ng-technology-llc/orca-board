// #257 验收预写：标准 3 里能在一棵树上判的两条（packages/ 下的包没多、目录检查和依赖检查的配置没放松，要比改前改后，
// 由验收的比对脚本判，不在这里）。
// - host-runtime 的 exports 仍只有 "."（#188 的验收也守着，这里按本单再核一次）。
// - 原来在 host-runtime 的两份 schema（config/shared-config-schema.ts、credentials/owner-credential.ts 定义的名字，按 #257 开工时的主干列）
//   只在一处定义：packages/host-runtime 下一处都没有（原位置不留副本），apps/、packages/、tools/ 的源码里每个名字恰好定义一处。
//   「定义」按 TypeScript 语法树认：变量、函数、类、类型别名、接口、枚举的声明；import、export { … } from 不算。
//   例外：apps/server/src/adapters/sqlite-role-runtime.ts 里文件内私有的 RoleEffortSchema 在 #257 之前就有，不是这次搬家留下的，不算。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import ts from "typescript";
import { expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const HOST_RUNTIME_DIR = "packages/host-runtime/";

/** #257 开工时主干（321e921）上两份 schema 文件定义的全部名字。 */
const SCHEMA_NAMES = [
  // config/shared-config-schema.ts
  "RoleEffortSchema",
  "ModelAssignmentSchema",
  "ModelAssignmentConfig",
  "KnownCommandRuleSchema",
  "KnownCommandRule",
  "ServerSectionSchema",
  "HerdrSectionSchema",
  "LoggingSectionSchema",
  "AgentsSectionSchema",
  "refineSharedHerdrSection",
  "SharedMergedConfigSchema",
  "SharedMergedConfig",
  "SharedOverrideConfigSchema",
  // credentials/owner-credential.ts
  "OwnerCredentialFileSchema",
  "OwnerCredentialFile",
] as const;

/** 本单以前就有、不是从 host-runtime 抄的同名定义（文件::名字）。 */
const PRE_EXISTING = new Set(["apps/server/src/adapters/sqlite-role-runtime.ts::RoleEffortSchema"]);

function sourceFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "apps", "packages", "tools"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split("\0")
    .filter((rel) => /\.(?:[cm]?ts|tsx)$/u.test(rel) && !/(?:^|\/)node_modules\//u.test(rel))
    .filter((rel) => existsSync(join(REPO_ROOT, rel)));
}

function declaredNames(node: ts.Node): string[] {
  if (ts.isVariableDeclaration(node)) return ts.isIdentifier(node.name) ? [node.name.text] : [];
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isEnumDeclaration(node)
  ) {
    return node.name === undefined ? [] : [node.name.text];
  }
  return [];
}

/** 名字 → 定义它的「文件::名字」。只解析文本里出现过这些名字的文件。 */
function schemaDefinitions(files: readonly string[]): Map<string, string[]> {
  const wanted = new Set<string>(SCHEMA_NAMES);
  const found = new Map<string, string[]>(SCHEMA_NAMES.map((name) => [name, []]));
  for (const rel of files) {
    const text = readFileSync(join(REPO_ROOT, rel), "utf8");
    if (!SCHEMA_NAMES.some((name) => text.includes(name))) continue;
    const kind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, kind);
    const visit = (node: ts.Node): void => {
      for (const name of declaredNames(node)) {
        if (wanted.has(name)) found.get(name)?.push(`${rel}::${name}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

it('#257 3 host-runtime 仍只露一个入口（package.json 的 exports 只有 "."）', () => {
  const pkgFile = join(REPO_ROOT, HOST_RUNTIME_DIR, "package.json");
  expect(existsSync(pkgFile)).toBe(true);
  const pkg = parseJson(readFileSync(pkgFile, "utf8"), z.looseObject({ name: z.string(), exports: z.record(z.string(), z.unknown()) }));
  expect(pkg.name).toBe("@orca-board/host-runtime");
  expect(Object.keys(pkg.exports)).toEqual(["."]);
});

it("#257 3 两份 schema 只在一处定义：host-runtime 下不留副本，apps/packages/tools 的源码里每个名字恰好定义一处", () => {
  const files = sourceFiles();
  expect(files.length, "git ls-files 没列出源码").toBeGreaterThan(100);
  const definitions = schemaDefinitions(files);
  const all = [...definitions.values()].flat();
  expect(all.filter((where) => where.startsWith(HOST_RUNTIME_DIR)), "原位置（packages/host-runtime）不该再定义").toEqual([]);
  const notExactlyOnce = Object.fromEntries(
    [...definitions.entries()]
      .map(([name, where]) => [name, where.filter((w) => !PRE_EXISTING.has(w))] as const)
      .filter(([, where]) => where.length !== 1),
  );
  expect(notExactlyOnce, "每个名字应恰好定义一处").toEqual({});
});
