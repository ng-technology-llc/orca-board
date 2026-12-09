// #243 验收打回：独立代码审查查出、组长判为属于本单验收标准的三处问题，各写成一条会失败的测试。
// 只替最底层 runApi（在假 GitHub 响应上就地改字段），不改已有测试和夹具。
//   ① 改名记录（status: "renamed"）的旧路径受保护/越界，现在被放行；
//   ② 封存测试清单为空，现在被放行；
//   ③ maxFiles 传 NaN，文件数上限失效。
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { inspectMergeGate, type InspectMergeGateResult } from "./merge-gate-evidence.ts";
import { createFakeGithub } from "./merge-gate-fake-github-test-fixture.ts";
import { FAKE_PR_NUMBER, FAKE_REPO } from "./merge-gate-fake-shapes-test-fixture.ts";
import {
  HELPER_PATH,
  baselineScenario,
  runGate,
  useManyFiles,
  type GateScenario,
} from "./merge-gate-scenario-test-fixture.ts";
import type { MergeGateRunApi } from "./merge-gate-types.ts";

const PROTECTED_OLD_PATH = ".github/workflows/pr-policy-guard.yml";
const OUT_OF_SCOPE_OLD_PATH = "apps/server/src/other/secret-area.ts";

const RecordSchema = z.record(z.string(), z.unknown());

function asRecord(value: unknown): Record<string, unknown> | null {
  const parsed = RecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** 把 files 列表里 HELPER_PATH 那一条改成「从 previousFilename 改名而来」，其余字段不动。 */
function renameInList(list: unknown, previousFilename: string): unknown {
  if (!Array.isArray(list)) return list;
  return list.map((item: unknown) => {
    const record = asRecord(item);
    return record?.["filename"] === HELPER_PATH
      ? { ...record, status: "renamed", previous_filename: previousFilename }
      : item;
  });
}

function runGateWithRename(scenario: GateScenario, previousFilename: string): Promise<InspectMergeGateResult> {
  const fake = createFakeGithub(scenario.state);
  const runApi: MergeGateRunApi = async (request) => {
    const response = await fake.runApi(request);
    if (response.kind !== "response") return response;
    const path = request.path;
    if (/\/pulls\/\d+\/files(\?|$)/u.test(path)) {
      return { ...response, body: renameInList(response.body, previousFilename) };
    }
    if (/\/compare\//u.test(path)) {
      const body = asRecord(response.body);
      if (body === null || !("files" in body)) return response;
      return { ...response, body: { ...body, files: renameInList(body["files"], previousFilename) } };
    }
    return response;
  };
  const rows = new Map(scenario.registered.map((row) => [row.sha, row]));
  return inspectMergeGate({
    runApi,
    repo: FAKE_REPO,
    prNumber: FAKE_PR_NUMBER,
    expectedCommitSha: scenario.state.headSha,
    sealedTests: scenario.sealedTests,
    allowedPaths: scenario.allowedPaths,
    maxFiles: scenario.maxFiles,
    requiredChecks: scenario.requiredChecks,
    pushedCommits: { getPushedCommit: (sha: string) => rows.get(sha) ?? null },
  });
}

function renameScenario(): GateScenario {
  const scenario = baselineScenario();
  scenario.state.prFiles.push({ filename: HELPER_PATH, status: "modified" });
  scenario.state.compareFiles.push({ filename: HELPER_PATH, status: "modified" });
  return scenario;
}

describe("#243 打回①：改名记录的旧路径也要过范围和受保护路径检查", () => {
  it("#243 打回① 旧路径是受保护路径（.github/workflows/pr-policy-guard.yml 改名成范围内的新路径）→ 拒绝", async () => {
    const result = await runGateWithRename(renameScenario(), PROTECTED_OLD_PATH);
    expect(result.ok).toBe(false);
    expect(["out_of_scope_file", "protected_path"]).toContain(result.ok ? "ok" : result.code);
  });

  it("#243 打回① 旧路径越界（范围外的路径改名成范围内的新路径）→ 拒绝", async () => {
    const result = await runGateWithRename(renameScenario(), OUT_OF_SCOPE_OLD_PATH);
    expect(result.ok).toBe(false);
    expect(["out_of_scope_file", "protected_path"]).toContain(result.ok ? "ok" : result.code);
  });
});

describe("#243 打回②：封存测试清单为空不能当通过", () => {
  it("#243 打回② sealedTests 为空数组 → sealed_test_mismatch", async () => {
    const scenario = baselineScenario();
    scenario.sealedTests = [];
    const result = await runGate(scenario);
    expect(result).toMatchObject({ ok: false, code: "sealed_test_mismatch" });
  });
});

describe("#243 打回③：取证入口要校验 maxFiles", () => {
  it("#243 打回③ maxFiles 为 NaN（PR 改了 5 个范围内文件）→ 不放行（拒绝或抛明确的参数错误）", async () => {
    const scenario = baselineScenario();
    useManyFiles(scenario, 5, null);
    scenario.maxFiles = Number.NaN;
    const outcome = await runGate(scenario).catch((error: unknown) => ({ threw: error }));
    expect("threw" in outcome || !outcome.ok).toBe(true);
  });
});
