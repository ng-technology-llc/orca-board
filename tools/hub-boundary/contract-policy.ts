import * as contractPackage from "@orca-board/contract";
import {
  ProcedureAccessSchema,
  ProcedureCliSchema,
  listContractProcedures,
  type AnyContractRouter,
  type ContractProcedureEntry,
} from "@orca-board/contract";
import { CHECK_ADJUSTMENT_LABEL } from "@orca-board/leak-scan";
import { compareCodeUnitOrder } from "../quality/check-shared.ts";

export interface NamedContractRouter {
  readonly name: string;
  readonly router: AnyContractRouter;
}

export interface ContractPolicyViolation {
  readonly path: string;
  readonly message: string;
}

const REQUIRED_CORE_CONTRACT_NAMES: readonly string[] = [
  "contract",
  "segment2Contract",
  "segment3Contract",
  "segment5Contract",
  "segment7Contract",
];

/**
 * Exhaustive allowlist of currently active procedures callable by roles or
 * standalone agents (or exposed in the AI CLI), per ADR 0022 item 4.
 * Adding a new AI-callable procedure requires a dedicated check-adjustment PR.
 */
export const REGISTERED_AI_CALLABLE_PROCEDURES: readonly string[] = [
  "agents.list",
  "conversations.get",
  "conversations.getOutput",
  "conversations.listSessions",
  "liaison.deleteNote",
  "liaison.getDossier",
  "liaison.upsertNote",
  "panelReviews.get",
  "questions.cancel",
  "questions.register",
  "questions.wait",
  "roleQuestions.ask",
  "roleQuestions.list",
  "roleReports.list",
  "roleReports.submit",
  "roles.list",
  "workGroups.get",
  "workGroups.list",
  "workGroups.requestScopeChange",
];

/**
 * Pre-approved AI-callable procedures reserved ahead of implementation:
 * - ADR 0018 front-gate procedures (#96 / PR #153)
 * - ADR 0023 fast-lane entry point (#237 / #258)
 * Not required to exist before their implementing PRs merge; once present,
 * validated under the exact same AI-callable & exposeToAiCli invariant as
 * active allowlist entries.
 */
export const RESERVED_AI_CALLABLE_PROCEDURES: readonly string[] = [
  "frontGate.githubProxy",
  "frontGate.pushCode",
  "frontGate.researchProxy",
  "workGroups.startFastLane",
];

const REGISTERED_ONE_TIME_CODE_PROCEDURES: ReadonlySet<string> = new Set([
  "auth.exchangeCode",
  "pairing.exchange",
]);

function readRecordField(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null || !(key in obj)) {
    return undefined;
  }
  return Object.getOwnPropertyDescriptor(obj, key)?.value;
}

function isOrpcProcedureValue(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const meta = readRecordField(value, "~orpc");
  if (typeof meta !== "object" || meta === null) return false;
  const route = readRecordField(meta, "route");
  if (typeof route !== "object" || route === null) return false;
  return (
    typeof readRecordField(route, "method") === "string" ||
    typeof readRecordField(route, "path") === "string"
  );
}

function isContractRouterExportName(name: string): boolean {
  return name === "contract" || /^segment\d+Contract$/u.test(name);
}

function isContractRouterObject(value: unknown): value is AnyContractRouter {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function discoverContractRouters(
  exportedNamespace: Readonly<Record<string, unknown>>,
  violations: ContractPolicyViolation[],
): readonly NamedContractRouter[] {
  const discovered: NamedContractRouter[] = [];
  const names = Object.keys(exportedNamespace).sort(compareCodeUnitOrder);
  for (const name of names) {
    if (!isContractRouterExportName(name)) continue;
    const val = exportedNamespace[name];
    if (isContractRouterObject(val)) {
      discovered.push({ name, router: val });
    }
  }
  const discoveredSet = new Set(discovered.map((r) => r.name));
  for (const coreName of REQUIRED_CORE_CONTRACT_NAMES) {
    if (!discoveredSet.has(coreName)) {
      violations.push({
        path: `@orca-board/contract:${coreName}`,
        message: `缺少核心接口清单 "${coreName}"；如属有意合并下线，请走 ${CHECK_ADJUSTMENT_LABEL} 同步更新 REQUIRED_CORE_CONTRACT_NAMES（ADR 0022）。`,
      });
    }
  }
  return discovered;
}

function validateOneTimeCodeProcedure(params: {
  readonly loc: string;
  readonly keyPath: string;
  readonly exposeToAiCli: boolean;
  readonly exposeToOwnerCli: boolean;
  readonly oneTimeCodeInRouter: string[];
  readonly violations: ContractPolicyViolation[];
}): void {
  params.oneTimeCodeInRouter.push(params.keyPath);
  if (!REGISTERED_ONE_TIME_CODE_PROCEDURES.has(params.keyPath)) {
    params.violations.push({
      path: params.loc,
      message: `未登记的一次性码免登录接口 "${params.keyPath}"；除 ADR 0014 唯一换码接口外，其余接口必须只许交办人经 bearer 凭证调用。`,
    });
  }
  if (params.exposeToAiCli) {
    params.violations.push({
      path: params.loc,
      message: "一次性码换凭证接口禁止暴露到 AI 命令行（cli.exposeToAiCli 必须为 false）。",
    });
  }
  if (params.exposeToOwnerCli) {
    params.violations.push({
      path: params.loc,
      message: "一次性码换凭证接口禁止暴露到交办人命令行（cli.exposeToOwnerCli 必须为 false）。",
    });
  }
}

function validateBearerProcedure(params: {
  readonly loc: string;
  readonly keyPath: string;
  readonly allowedIdentities: readonly string[];
  readonly exposeToAiCli: boolean;
  readonly exposeToOwnerCli: boolean;
  readonly allowSet: ReadonlySet<string>;
  readonly seenAiCallable: Set<string>;
  readonly violations: ContractPolicyViolation[];
}): void {
  const allowsAiIdentity = params.allowedIdentities.some(
    (id) => id === "role" || id === "standalone_agent",
  );
  const isOwnerOnly =
    params.allowedIdentities.length === 1 && params.allowedIdentities[0] === "owner";

  if (params.exposeToOwnerCli && !isOwnerOnly) {
    params.violations.push({
      path: params.loc,
      message: `仅只许交办人调用的接口才允许暴露到交办人命令行（cli.exposeToOwnerCli=true，实际 allowedIdentities=${JSON.stringify(params.allowedIdentities)}，ADR 0022）。`,
    });
  }

  if (allowsAiIdentity || params.exposeToAiCli) {
    params.seenAiCallable.add(params.keyPath);
    if (!params.allowSet.has(params.keyPath)) {
      params.violations.push({
        path: params.loc,
        message: `未登记的 AI 可调接口 "${params.keyPath}"（allowedIdentities=${JSON.stringify(params.allowedIdentities)}，exposeToAiCli=${String(params.exposeToAiCli)}）。如需对 AI 开放，请先评审并经 ${CHECK_ADJUSTMENT_LABEL} 单登记进 REGISTERED_AI_CALLABLE_PROCEDURES（ADR 0022）。`,
      });
    }
    if (!allowsAiIdentity || !params.exposeToAiCli) {
      params.violations.push({
        path: params.loc,
        message: `AI 可调接口 "${params.keyPath}" 的身份声明与 AI 命令行暴露不一致（allowedIdentities=${JSON.stringify(params.allowedIdentities)}，exposeToAiCli=${String(params.exposeToAiCli)}）。`,
      });
    }
    return;
  }
  if (!isOwnerOnly) {
    params.violations.push({
      path: params.loc,
      message: `非 AI 可调接口必须只允许 ["owner"] 调用（实际为 ${JSON.stringify(params.allowedIdentities)}，ADR 0022）。`,
    });
  }
}

function validateProcedurePolicy(params: {
  readonly routerName: string;
  readonly entry: ContractProcedureEntry;
  readonly allowSet: ReadonlySet<string>;
  readonly seenAiCallable: Set<string>;
  readonly oneTimeCodeInRouter: string[];
  readonly violations: ContractPolicyViolation[];
}): void {
  const { routerName, entry, allowSet, seenAiCallable, oneTimeCodeInRouter, violations } = params;
  const loc = `${routerName}.${entry.keyPath}`;
  const rawMeta: unknown = entry.procedure["~orpc"].meta;
  const parsedAccess = ProcedureAccessSchema.safeParse(readRecordField(rawMeta, "access"));
  const parsedCli = ProcedureCliSchema.safeParse(readRecordField(rawMeta, "cli"));

  if (!parsedAccess.success || !parsedCli.success) {
    violations.push({
      path: loc,
      message: "接口缺少合法的 access 或 cli 元数据；必须经 defineProcedure 声明完整访问控制（ADR 0022）。",
    });
    return;
  }
  const { exposeToAiCli, exposeToOwnerCli } = parsedCli.data;
  if (parsedAccess.data.auth === "one_time_code") {
    validateOneTimeCodeProcedure({
      loc,
      keyPath: entry.keyPath,
      exposeToAiCli,
      exposeToOwnerCli,
      oneTimeCodeInRouter,
      violations,
    });
    return;
  }
  validateBearerProcedure({
    loc,
    keyPath: entry.keyPath,
    allowedIdentities: parsedAccess.data.allowedIdentities,
    exposeToAiCli,
    exposeToOwnerCli,
    allowSet,
    seenAiCallable,
    violations,
  });
}

function auditContractPackageExports(params: {
  readonly exportedNamespace: Readonly<Record<string, unknown>>;
  readonly auditedProcedureObjects: ReadonlySet<unknown>;
  readonly violations: ContractPolicyViolation[];
}): void {
  const entries = Object.entries(params.exportedNamespace).sort(([a], [b]) =>
    compareCodeUnitOrder(a, b),
  );
  for (const [exportName, exportVal] of entries) {
    if (isOrpcProcedureValue(exportVal) && !params.auditedProcedureObjects.has(exportVal)) {
      params.violations.push({
        path: `@orca-board/contract:${exportName}`,
        message: `发现已导出但未挂入任何受审接口清单的接口 "${exportName}"；请挂入对应 contract 并纳入权限断言（ADR 0022）。`,
      });
    }
  }
}

function auditMissingAllowlistEntries(
  requiredAllowlist: readonly string[],
  seenAiCallable: ReadonlySet<string>,
  violations: ContractPolicyViolation[],
): void {
  for (const registered of [...requiredAllowlist].sort(compareCodeUnitOrder)) {
    if (!seenAiCallable.has(registered)) {
      violations.push({
        path: `allowlist:${registered}`,
        message: `已登记的 AI 可调接口 "${registered}" 在接口清单中不存在或已不再对 AI 开放；请同步更新 REGISTERED_AI_CALLABLE_PROCEDURES（ADR 0022）。`,
      });
    }
  }
}

export function checkContractAccessPolicy(options?: {
  readonly routers?: readonly NamedContractRouter[];
  readonly allowlist?: readonly string[];
  readonly reservedAllowlist?: readonly string[];
  readonly exportedNamespace?: Readonly<Record<string, unknown>>;
}): {
  readonly ok: boolean;
  readonly totalProcedures: number;
  readonly aiCallableCount: number;
  readonly violations: readonly ContractPolicyViolation[];
} {
  const violations: ContractPolicyViolation[] = [];
  const ns = options?.exportedNamespace ?? contractPackage;
  const routers = options?.routers ?? discoverContractRouters(ns, violations);
  const requiredAllowlist = options?.allowlist ?? REGISTERED_AI_CALLABLE_PROCEDURES;
  const reservedAllowlist = options?.reservedAllowlist ?? RESERVED_AI_CALLABLE_PROCEDURES;
  const allowSet = new Set([...requiredAllowlist, ...reservedAllowlist]);
  const seenAiCallable = new Set<string>();
  const auditedProcedureObjects = new Set<unknown>();
  let totalProcedures = 0;

  for (const { name, router } of routers) {
    const oneTimeCodeInRouter: string[] = [];
    for (const entry of listContractProcedures(router)) {
      totalProcedures += 1;
      auditedProcedureObjects.add(entry.procedure);
      validateProcedurePolicy({ routerName: name, entry, allowSet, seenAiCallable, oneTimeCodeInRouter, violations });
    }
    if (oneTimeCodeInRouter.length > 1) {
      violations.push({
        path: name,
        message: `接口清单 "${name}" 声明了 ${String(oneTimeCodeInRouter.length)} 个 one_time_code 接口（${oneTimeCodeInRouter.join("、")}）；ADR 0014 只允许唯一一个换码接口。`,
      });
    }
  }

  auditMissingAllowlistEntries(requiredAllowlist, seenAiCallable, violations);
  if (options?.exportedNamespace !== undefined || options?.routers === undefined) {
    auditContractPackageExports({ exportedNamespace: ns, auditedProcedureObjects, violations });
  }
  return { ok: violations.length === 0, totalProcedures, aiCallableCount: seenAiCallable.size, violations };
}
