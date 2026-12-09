// #229 验收预写：第 4 条（类型探针，对真仓库、真 tsconfig 起编译探针的部分，按性质归 e2e）。
import { join, resolve } from "node:path";
import ts from "typescript";
import { beforeAll, expect, it } from "vitest";
import { BOARD_PROBES, SERVER_PROBES, type ProbeCase } from "../../hub-boundary/ts-probe-cases.ts";
import { typecheckVirtualFiles } from "../fixtures/check-deps-fixture.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const APP_PREFIXES = ["apps/board/", "apps/cli/"] as const;
// TS2307 找不到模块、TS2306 不是模块、TS2792 找不到模块（提示改 moduleResolution）。
const MODULE_NOT_FOUND_CODES: readonly number[] = [2307, 2306, 2792];

const APP_PROBES: readonly ProbeCase[] = [...SERVER_PROBES, ...BOARD_PROBES].filter((probe) =>
  APP_PREFIXES.some((prefix) => probe.relPath.startsWith(prefix)),
);
const diagnosticsByProbe = new Map<string, readonly ts.Diagnostic[]>();

// 看板的文件归 apps/board/tsconfig.json 编译（不带 Node 类型），其余归根上的 tsconfig.json。
function tsconfigFor(relPath: string): string {
  return relPath.startsWith("apps/board/") ? "apps/board/tsconfig.json" : "tsconfig.json";
}

beforeAll(() => {
  const groups = new Map<string, ProbeCase[]>();
  for (const probe of APP_PROBES) {
    groups.set(tsconfigFor(probe.relPath), [...(groups.get(tsconfigFor(probe.relPath)) ?? []), probe]);
  }
  for (const [tsconfig, probes] of groups) {
    const virtualFiles = new Map(probes.map((probe) => [join(REPO_ROOT, probe.relPath), probe.code]));
    const byFile = typecheckVirtualFiles(join(REPO_ROOT, tsconfig), virtualFiles);
    for (const probe of probes) diagnosticsByProbe.set(probe.id, byFile.get(join(REPO_ROOT, probe.relPath)) ?? []);
  }
});

function describeDiagnostics(diags: readonly ts.Diagnostic[]): string {
  const lines = diags.map((d) => `TS${String(d.code)}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
  return lines.length === 0 ? "（编译通过，没有任何报错）" : lines.join("\n");
}

it.each(APP_PROBES.map((probe) => ({ id: probe.id, probe })))(
  "第 4 条：探针 $id 在真仓库、真 tsconfig 下仍报原来期望的错误码，不是找不到模块",
  ({ probe }) => {
    const diags = diagnosticsByProbe.get(probe.id) ?? [];
    const codes = diags.map((d) => d.code);
    const detail = `${probe.relPath}（${tsconfigFor(probe.relPath)}）：\n${describeDiagnostics(diags)}`;
    expect(probe.expectCompile, detail).toBe("fail");
    expect(codes.filter((code) => MODULE_NOT_FOUND_CODES.includes(code)), detail).toEqual([]);
    expect(codes.filter((code) => (probe.expectedCodes ?? []).includes(code)), detail).not.toEqual([]);
  },
);
