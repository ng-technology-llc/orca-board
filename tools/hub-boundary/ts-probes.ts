import { dirname, join } from "node:path";
import ts from "typescript";
import type { BoundaryViolation } from "./rule-integrity.ts";

interface ProbeCase {
  readonly id: string;
  readonly relPath: string;
  readonly expectCompile: "fail" | "pass";
  readonly expectedCodes?: readonly number[];
  readonly code: string;
  readonly description: string;
}

const PROPERTY_MISSING_CODES = [2339, 2551] as const;
const EXPORT_MISSING_CODES = [2305, 2459, 2724] as const;

const SERVER_PROBES: readonly ProbeCase[] = [
  {
    id: "server-herdr-client-no-send",
    relPath: "apps/server/src/__probe-herdr-client-send.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HerdrClientPort 上禁止存在 sendToTerminal",
    code: 'import type { HerdrClientPort } from "./adapters/herdr-types.ts";\nexport function bad(c: HerdrClientPort): unknown { return c.sendToTerminal({ terminal: "t1", text: "hi" }); }\n',
  },
  {
    id: "server-herdr-client-no-run",
    relPath: "apps/server/src/__probe-herdr-client-run.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HerdrClientPort 上禁止存在 runTerminal",
    code: 'import type { HerdrClientPort } from "./adapters/herdr-types.ts";\nexport function bad(c: HerdrClientPort): unknown { return c.runTerminal({ argv: ["claude"] }); }\n',
  },
  {
    id: "server-herdr-client-no-keys",
    relPath: "apps/server/src/__probe-herdr-client-keys.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HerdrClientPort 上禁止存在 sendKeys",
    code: 'import type { HerdrClientPort } from "./adapters/herdr-types.ts";\nexport function bad(c: HerdrClientPort): unknown { return c.sendKeys({ terminal: "t1", keys: ["Enter"] }); }\n',
  },
  {
    id: "server-hub-storage-no-upsert-wg",
    relPath: "apps/server/src/__probe-hub-storage-wg.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 upsertWorkGroup",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.upsertWorkGroup; }\n',
  },
  {
    id: "server-hub-storage-no-update-wg",
    relPath: "apps/server/src/__probe-hub-storage-update-wg.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 updateWorkGroup",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.updateWorkGroup; }\n',
  },
  {
    id: "server-hub-storage-no-halt-wg",
    relPath: "apps/server/src/__probe-hub-storage-halt.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 setWorkGroupQueueHalted",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.setWorkGroupQueueHalted; }\n',
  },
  {
    id: "server-hub-storage-no-update-subtask",
    relPath: "apps/server/src/__probe-hub-storage-st.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 updateSubTask",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.updateSubTask; }\n',
  },
  {
    id: "server-hub-storage-no-save-liaison",
    relPath: "apps/server/src/__probe-hub-storage-liaison.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 saveLiaison",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.saveLiaison; }\n',
  },
  {
    id: "server-storage-no-state-writer",
    relPath: "apps/server/src/__probe-storage-writer.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 StoragePort 上禁止暴露 stateWriter",
    code: 'import type { StoragePort } from "./adapters/sqlite-store.ts";\nexport function bad(s: StoragePort): unknown { return s.stateWriter; }\n',
  },
  {
    id: "server-sqlite-store-no-bundle-export",
    relPath: "apps/server/src/__probe-sqlite-store-export.ts",
    expectCompile: "fail",
    expectedCodes: EXPORT_MISSING_CODES,
    description: "公共 sqlite-store.ts 禁止导出 createSqliteStoreBundle",
    code: 'import { createSqliteStoreBundle } from "./adapters/sqlite-store.ts";\nexport const leaked = createSqliteStoreBundle;\n',
  },
  {
    id: "server-hub-index-no-runtime-factory",
    relPath: "apps/server/src/__probe-hub-index-runtime.ts",
    expectCompile: "fail",
    expectedCodes: EXPORT_MISSING_CODES,
    description: "中枢公共入口 service/hub/index.ts 禁止导出 HubRoleRuntimeFactory",
    code: 'import type { HubRoleRuntimeFactory } from "./service/hub/index.ts";\nexport type Leaked = HubRoleRuntimeFactory;\n',
  },
  {
    id: "server-hub-runtime-compiles",
    relPath: "apps/server/src/service/hub/runtime/__probe-role-runtime.ts",
    expectCompile: "pass",
    description: "service/hub/runtime/ 下基于 HerdrDispatchPort 实现 HubRoleRuntimePort 必须编译得过",
    code: [
      'import { AgentIdSchema, TerminalIdSchema } from "@orca-board/contract";',
      'import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";',
      'import type { HubRoleRuntimePort } from "../hub-types.ts";',
      'import type { HubRoleRuntimeCapabilities, HubRoleRuntimeFactory } from "./index.ts";',
      "export const createProbeRuntime: HubRoleRuntimeFactory = (caps: HubRoleRuntimeCapabilities): HubRoleRuntimePort => {",
      "  const dispatch: HerdrDispatchPort = caps.herdrDispatch;",
      "  return {",
      "    getAgentRuntimeSnapshot: () => null,",
      "    async dispatchWake(batch) {",
      '      if (batch.terminalId === null) return { delivered: false, reason: "missing_terminal" };',
      "      await dispatch.sendToTerminal({ terminal: batch.terminalId, text: batch.wakeId });",
      "      return { delivered: true };",
      "    },",
      "    confirmWakeRead: () => Promise.resolve(true),",
      "    stopRoleForBreaker: () => Promise.resolve(),",
      "    async respawnLostRole(params) {",
      '      const term = await dispatch.runTerminal({ name: params.roleSlotKey, cwd: "/workspace", argv: ["claude"] });',
      "      return { agentId: AgentIdSchema.parse(`m1:${term.address}`), terminalId: TerminalIdSchema.parse(`m1:${term.address}`) };",
      "    },",
      "  };",
      "};",
      "",
    ].join("\n"),
  },
];

const BOARD_PROBES: readonly ProbeCase[] = [
  {
    id: "board-client-no-send-message",
    relPath: "apps/board/src/__probe-board-send.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "看板通用客户端 BoardApiClientBundle 上禁止存在 client.agents.sendMessage",
    code: 'import type { BoardApiClientBundle } from "./api-client.ts";\nexport function bad(b: BoardApiClientBundle): unknown { return b.client.agents.sendMessage; }\n',
  },
  {
    id: "board-client-no-launch",
    relPath: "apps/board/src/__probe-board-launch.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "看板通用客户端 BoardApiClientBundle 上禁止存在 client.agents.launch",
    code: 'import type { BoardApiClientBundle } from "./api-client.ts";\nexport function bad(b: BoardApiClientBundle): unknown { return b.client.agents.launch; }\n',
  },
];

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
