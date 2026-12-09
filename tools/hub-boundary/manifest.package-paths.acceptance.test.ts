// #210 验收预写：第 5 条前半。contract、leak-scan 在 eslint、依赖检查、ADR 0022 检查里写死的具体文件路径
// （packages/contract/src/…、packages/leak-scan/src/…）只写在 tools/hub-boundary/manifest.ts；
// manifest 里登记的这几处都指向分支上真有的文件（parse-json.ts、gitleaks-runner.ts、git-command.ts 搬到哪就指到哪）。
// 只读文件、读 manifest 导出的值，不起进程。包根目录写法（如 "^packages/contract/src/"、"packages/leak-scan/"）不算具体文件路径。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { expect, it } from "vitest";
import * as manifest from "./manifest.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const MANIFEST = "tools/hub-boundary/manifest.ts";
const PACKAGE_FILE_PATH = /packages[\\/]+(?:contract|leak-scan)[\\/]+src[\\/]+(?=[\w([])/u;
const MANIFEST_PACKAGE_PATH = /^\^?packages\/(?:contract|leak-scan)\/src\//u;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*)/u;
const NON_SOURCE = /\.test\.tsx?$|-test-fixture\.tsx?$|\.(?:integration|e2e)-helper\.tsx?$|(?:^|\/)testing\//u;

function listSources(dir: string): string[] {
  return readdirSync(join(REPO_ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((rel) => /\.(?:ts|mts|mjs|js)$/u.test(rel))
    .map((rel) => `${dir}/${rel}`)
    .filter((rel) => !NON_SOURCE.test(rel));
}

// eslint（配置与自定义规则）、依赖检查（配置与它引的规则文件）、ADR 0022 检查（入口与 hub-boundary 规则）。
const SCANNED: readonly string[] = [
  "eslint.config.ts",
  ".dependency-cruiser.mjs",
  "tools/hub-boundary/check-hub-boundary.ts",
  "tools/layout/depcruise-rules.ts",
  ...listSources("tools/hub-boundary"),
  ...listSources("tools/eslint-rules"),
].filter((rel) => rel !== MANIFEST && existsSync(join(REPO_ROOT, rel)));

function collectStrings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value instanceof RegExp) return [value.source];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(collectStrings);
  return [];
}

// 把 manifest 里的一条展开成具体路径：去掉首尾的 ^ $，展开 (?:a|b)，\. 还原成 .；还有别的正则符号就展不开（返回 null）。
function expandPattern(pattern: string): string[] | null {
  const body = pattern.replace(/^\^/u, "").replace(/\$$/u, "");
  const group = /\(\?:([^()]*)\)/u.exec(body);
  if (group !== null) {
    const expanded = (group[1] ?? "").split("|").map((alt) => expandPattern(body.replace(group[0], alt)));
    return expanded.some((item) => item === null) ? null : expanded.flatMap((item) => item ?? []);
  }
  const plain = body.replaceAll("\\.", ".").replaceAll("\\-", "-").replaceAll("\\/", "/");
  return /[\\^$*+?()[\]{}|]/u.test(plain) ? null : [plain];
}

function findInPackage(pkg: string, fileName: string): string[] {
  return readdirSync(join(REPO_ROOT, pkg, "src"), { recursive: true, encoding: "utf8" })
    .filter((rel) => basename(rel) === fileName && !rel.includes("node_modules"))
    .map((rel) => `${pkg}/src/${rel}`);
}

const MANIFEST_ENTRIES = [...new Set(collectStrings(manifest))].filter((value) => MANIFEST_PACKAGE_PATH.test(value));

function manifestCovers(file: string): boolean {
  return MANIFEST_ENTRIES.some((entry) => {
    const expanded = expandPattern(entry);
    return expanded === null ? new RegExp(entry, "u").test(file) : expanded.includes(file);
  });
}

it("第 5 条：eslint、依赖检查、ADR 0022 检查的配置里，contract、leak-scan 的具体文件路径只写在 tools/hub-boundary/manifest.ts", () => {
  expect(SCANNED.length).toBeGreaterThan(4);
  const offenders = SCANNED.flatMap((rel) =>
    readFileSync(join(REPO_ROOT, rel), "utf8")
      .split("\n")
      .flatMap((line, index) => (PACKAGE_FILE_PATH.test(line) && !COMMENT_LINE.test(line) ? [`${rel}:${String(index + 1)}: ${line.trim()}`] : [])),
  );
  expect(offenders).toEqual([]);
});

it("第 5 条：manifest.ts 登记着检查要用的 parse-json.ts、gitleaks-runner.ts、git-command.ts 现在的位置", () => {
  const required = [
    ...findInPackage("packages/contract", "parse-json.ts"),
    ...findInPackage("packages/leak-scan", "gitleaks-runner.ts"),
    ...findInPackage("packages/leak-scan", "git-command.ts"),
  ];
  expect(required, "这三个文件在包里各该恰好一份").toHaveLength(3);
  expect(required.filter((file) => !manifestCovers(file)), `manifest 里没登记这些文件现在的位置；manifest 里 contract、leak-scan 的条目：${MANIFEST_ENTRIES.length > 0 ? MANIFEST_ENTRIES.join("、") : "（无）"}`).toEqual([]);
});

it("第 5 条：manifest.ts 里 contract、leak-scan 的条目都指向分支上真有的文件（不留搬家前的旧路径）", () => {
  const stale = MANIFEST_ENTRIES.flatMap((entry) => {
    const expanded = expandPattern(entry);
    if (expanded === null) {
      const pkg = /packages\/(contract|leak-scan)\//u.exec(entry)?.[1] ?? "contract";
      const files = readdirSync(join(REPO_ROOT, "packages", pkg, "src"), { recursive: true, encoding: "utf8" }).map((rel) => `packages/${pkg}/src/${rel}`);
      return files.some((file) => new RegExp(entry, "u").test(file)) ? [] : [`${entry}（一个真文件都对不上）`];
    }
    return expanded.filter((file) => !existsSync(join(REPO_ROOT, file))).map((file) => `${entry} → ${file}（不存在）`);
  });
  expect(stale).toEqual([]);
});
