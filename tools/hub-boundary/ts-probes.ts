import { dirname, join } from "node:path";
import ts from "typescript";
import type { BoundaryViolation } from "./rule-integrity.ts";
import { BOARD_PROBES, SERVER_PROBES, type ProbeCase } from "./ts-probe-cases.ts";

function compileVirtualProbes(
  tsconfigPath: string,
  virtualFiles: ReadonlyMap<string, string>,
  probePaths: readonly string[],
): ReadonlyMap<string, readonly ts.Diagnostic[]> {
  const configFile = ts.readConfigFile(tsconfigPath, (file) => ts.sys.readFile(file));
  if (configFile.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
  }
  const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, dirname(tsconfigPath));
  const host = ts.createCompilerHost(parsed.options);
  const origGetSourceFile = host.getSourceFile.bind(host);
  const origFileExists = host.fileExists.bind(host);

  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const content = virtualFiles.get(fileName);
    return content !== undefined
      ? ts.createSourceFile(fileName, content, languageVersion)
      : origGetSourceFile(fileName, languageVersion, ...rest);
  };
  host.fileExists = (fileName) => virtualFiles.has(fileName) || origFileExists(fileName);

  const program = ts.createProgram([...probePaths], parsed.options, host);
  const byFile = new Map<string, readonly ts.Diagnostic[]>();
  for (const probePath of probePaths) {
    const sf = program.getSourceFile(probePath);
    byFile.set(probePath, sf === undefined ? [] : ts.getPreEmitDiagnostics(program, sf));
  }
  return byFile;
}

function formatDiagnostics(diags: readonly ts.Diagnostic[]): string {
  return diags
    .map((d) => `TS${String(d.code)}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`)
    .join("; ");
}

function checkProbeOutcome(
  probe: ProbeCase,
  tsconfigRelPath: string,
  diags: readonly ts.Diagnostic[],
): BoundaryViolation | null {
  if (probe.expectCompile === "pass") {
    return diags.length === 0
      ? null
      : {
          scope: `ts-probe:${probe.id}`,
          message: `正向类型探针失败（${probe.description}）：在真实 ${tsconfigRelPath} 下编译报错（${formatDiagnostics(diags)}）。`,
        };
  }
  if (diags.length === 0) {
    return {
      scope: `ts-probe:${probe.id}`,
      message: `类型探针失败（${probe.description}）：在真实 ${tsconfigRelPath} 下意外编译通过，说明公共对象上重新暴露了受限方法（ADR 0022）。`,
    };
  }
  if (
    probe.expectedCodes !== undefined &&
    !diags.some((d) => probe.expectedCodes?.includes(d.code) === true)
  ) {
    return {
      scope: `ts-probe:${probe.id}`,
      message: `类型探针未命中预期错误码（${probe.description}）：期望 TS${probe.expectedCodes.join("/TS")}，实际为 ${formatDiagnostics(diags)}。`,
    };
  }
  return null;
}

function evaluateProbeSuite(params: {
  readonly repoRoot: string;
  readonly tsconfigRelPath: string;
  readonly probes: readonly ProbeCase[];
  readonly virtualOverrides?: ReadonlyMap<string, string>;
}): readonly BoundaryViolation[] {
  const virtualFiles = new Map<string, string>(params.virtualOverrides ?? []);
  const probePaths: string[] = [];
  for (const probe of params.probes) {
    const absPath = join(params.repoRoot, probe.relPath);
    virtualFiles.set(absPath, probe.code);
    probePaths.push(absPath);
  }
  const diagsByFile = compileVirtualProbes(
    join(params.repoRoot, params.tsconfigRelPath),
    virtualFiles,
    probePaths,
  );
  const violations: BoundaryViolation[] = [];
  for (const probe of params.probes) {
    const absPath = join(params.repoRoot, probe.relPath);
    const violation = checkProbeOutcome(probe, params.tsconfigRelPath, diagsByFile.get(absPath) ?? []);
    if (violation !== null) violations.push(violation);
  }
  return violations;
}

export function runCapabilityTypeProbes(
  repoRoot: string,
  virtualOverrides?: ReadonlyMap<string, string>,
): {
  readonly ok: boolean;
  readonly probeCount: number;
  readonly violations: readonly BoundaryViolation[];
} {
  const violations = [
    ...evaluateProbeSuite({
      repoRoot,
      tsconfigRelPath: "tsconfig.json",
      probes: SERVER_PROBES,
      ...(virtualOverrides !== undefined ? { virtualOverrides } : {}),
    }),
    ...evaluateProbeSuite({
      repoRoot,
      tsconfigRelPath: "apps/board/tsconfig.json",
      probes: BOARD_PROBES,
      ...(virtualOverrides !== undefined ? { virtualOverrides } : {}),
    }),
  ];
  return {
    ok: violations.length === 0,
    probeCount: SERVER_PROBES.length + BOARD_PROBES.length,
    violations,
  };
}
