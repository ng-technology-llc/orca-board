import { expect, it } from "vitest";
import {
  evaluateOldCodeTestRun,
  findChangedTestFiles,
  findChangedTestHelperFiles,
  formatBugRegressionReport,
  parseVitestJsonReport,
} from "./bug-regression-eval.ts";

it("findChangedTestFiles 只收集新增和修改的 *.test.{ts,tsx}，排除已删除测试与非测试文件", () => {
  expect(
    findChangedTestFiles([
      { path: "apps/server/src/handler.ts", status: "modified" },
      { path: "apps/server/src/handler.test.ts", status: "added" },
      { path: "apps/board/src/App.test.tsx", status: "modified" },
      { path: "apps/server/src/obsolete.test.ts", status: "deleted" },
    ]),
  ).toEqual(["apps/board/src/App.test.tsx", "apps/server/src/handler.test.ts"]);

  expect(
    findChangedTestHelperFiles([
      { path: "apps/server/src/handler.ts", status: "modified" },
      { path: "apps/server/src/db.integration-helper.ts", status: "added" },
      { path: "apps/board/src/ui.e2e-helper.tsx", status: "modified" },
      { path: "packages/contract/src/demo-test-fixture.ts", status: "added" },
      { path: "packages/contract/src/old-test-fixture.ts", status: "deleted" },
    ]),
  ).toEqual([
    "apps/board/src/ui.e2e-helper.tsx",
    "apps/server/src/db.integration-helper.ts",
    "packages/contract/src/demo-test-fixture.ts",
  ]);
});

it("evaluateOldCodeTestRun 拦下缺测试、旧代码全过与未执行任何测试套件（No test files found）", () => {
  const missing = evaluateOldCodeTestRun({
    testedFiles: [],
    exitCode: 0,
    stdout: "",
    stderr: "",
    report: null,
  });
  expect(missing.ok).toBe(false);
  expect(missing.failureKind).toBe("missing_tests");

  const passedOnOld = evaluateOldCodeTestRun({
    testedFiles: ["apps/server/src/foo.test.ts"],
    exitCode: 0,
    stdout: "1 passed",
    stderr: "",
    report: null,
  });
  expect(passedOnOld.ok).toBe(false);
  expect(passedOnOld.failureKind).toBe("passed_on_old_code");

  const noTestFiles = evaluateOldCodeTestRun({
    testedFiles: ["docs/stray.test.ts"],
    exitCode: 1,
    stdout: "No test files found, exiting with code 1",
    stderr: "",
    report: null,
  });
  expect(noTestFiles.ok).toBe(false);
  expect(noTestFiles.failureKind).toBe("not_executed");
});

it("evaluateOldCodeTestRun 识别旧代码上的断言失败并生成验收明细报告", () => {
  const assertionReport = parseVitestJsonReport(
    JSON.stringify({
      numTotalTestSuites: 1,
      numFailedTestSuites: 1,
      numTotalTests: 1,
      numFailedTests: 1,
      success: false,
      testResults: [
        {
          name: "packages/contract/src/demo.test.ts",
          status: "failed",
          message: "",
          assertionResults: [
            {
              fullName: "复现 #99：空字符串应返回错误",
              status: "failed",
              failureMessages: ["AssertionError: expected true to be false"],
            },
          ],
        },
      ],
    }),
  );

  const assertionEval = evaluateOldCodeTestRun({
    testedFiles: ["packages/contract/src/demo.test.ts"],
    exitCode: 1,
    stdout: "",
    stderr: "",
    report: assertionReport,
  });
  expect(assertionEval.ok).toBe(true);
  expect(assertionEval.failureKind).toBe("assertion_failure");

  const md = formatBugRegressionReport({
    ok: true,
    mergeBaseSha: "aaaa111",
    headSha: "bbbb222",
    testedFiles: ["packages/contract/src/demo.test.ts"],
    evaluation: assertionEval,
    rawStdout: "",
    rawStderr: "",
  });
  expect(md).toContain("复现 #99：空字符串应返回错误");
  expect(md).toContain("AssertionError: expected true to be false");
});

it("evaluateOldCodeTestRun 识别旧代码上的套件加载/导入失败并提醒验收重点核对", () => {
  const loadFailureReport = parseVitestJsonReport(
    JSON.stringify({
      numTotalTestSuites: 1,
      numFailedTestSuites: 1,
      numTotalTests: 0,
      numFailedTests: 0,
      success: false,
      testResults: [
        {
          name: "packages/contract/src/new-export.test.ts",
          status: "failed",
          message: "SyntaxError: missing export 'parseDevice'",
          assertionResults: [],
        },
      ],
    }),
  );
  const loadEval = evaluateOldCodeTestRun({
    testedFiles: ["packages/contract/src/new-export.test.ts"],
    exitCode: 1,
    stdout: "",
    stderr: "",
    report: loadFailureReport,
  });
  expect(loadEval.ok).toBe(true);
  expect(loadEval.failureKind).toBe("load_or_compile_failure");
  expect(loadEval.reason).toContain("供验收重点核对");
});

it("evaluateOldCodeTestRun 在未产出 Vitest JSON 报告（report === null）时必须判失败", () => {
  const missingReport = evaluateOldCodeTestRun({
    testedFiles: ["packages/contract/src/demo.test.ts"],
    exitCode: 1,
    stdout: "",
    stderr: "Failed to load vitest config",
    report: null,
  });
  expect(missingReport.ok).toBe(false);
});
