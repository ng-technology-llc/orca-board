import { spawn } from "node:child_process";
import { buildScanPayload } from "@orca-board/leak-scan";
import {
  GIT_WRAPPER_MARKERS,
  REINSTALL_SHIMS_HINT,
  parseWrapperDepth,
  resolvePinnedRealBinary,
  stripShimInternalEnv,
} from "../git-push/shim-config.ts";
import {
  checkGhOutboundOwnerQuotes,
  formatOwnerQuoteGuardFailure,
  type OwnerQuoteGuardOutcome,
} from "../owner-quote/owner-quote-guard.ts";
import {
  captureCommand,
  type GitleaksFinding,
  type GitleaksScanOutcome,
  type ScanSourceLine,
} from "../scan/types.ts";

export interface OutboundTextPart {
  readonly label: string;
  readonly text: string;
}

function assembleOutboundScanPayload(parts: readonly OutboundTextPart[]): {
  readonly buffer: Buffer;
  readonly locate: (line: number | undefined) => string;
} {
  const lines: ScanSourceLine[] = [];
  for (const part of parts) {
    if (part.text.length === 0) continue;
    const rawLines = part.text.endsWith("\n")
      ? part.text.slice(0, -1).split("\n")
      : part.text.split("\n");
    for (const [idx, text] of rawLines.entries()) {
      lines.push({ location: `${part.label} 第 ${String(idx + 1)} 行`, text });
    }
  }
  return buildScanPayload(lines, {
    unknownLocationLabel: "位置未知",
    formatFallbackLine: (line) => `第 ${String(line)} 行`,
  });
}

function appendOutboundFindingLines(
  source: string,
  outcomeFindings: readonly GitleaksFinding[],
  locate: (line: number | undefined) => string,
  seen: Set<string>,
  findings: string[],
): void {
  for (const finding of outcomeFindings) {
    const trimmedDesc = finding.Description?.trim() ?? "";
    const desc = trimmedDesc.length > 0 ? `（${trimmedDesc}）` : "";
    const line = `- [${source}] 规则 ${finding.RuleID}${desc}，位置：${locate(finding.StartLine)}（匹配内容已打码）`;
    if (!seen.has(line)) {
      seen.add(line);
      findings.push(line);
    }
  }
}

function evaluateOutboundScanOutcomes(
  planSummary: string,
  outcomes: ReadonlyArray<readonly [string, GitleaksScanOutcome]>,
  locate: (line: number | undefined) => string,
): string | null {
  const findings: string[] = [];
  const seen = new Set<string>();
  for (const [source, outcome] of outcomes) {
    if (outcome.kind === "clean") continue;
    if (outcome.kind === "missing_binary") {
      return `已拦下 ${planSummary}：未找到 gitleaks，无法检查密钥和隐私。请先运行 tools/install-gitleaks.sh，再${REINSTALL_SHIMS_HINT}`;
    }
    if (outcome.kind === "error") {
      return `已拦下 ${planSummary}：${source}扫描失败（${outcome.message}），不能查就不发。`;
    }
    appendOutboundFindingLines(source, outcome.findings, locate, seen, findings);
  }
  if (findings.length > 0) {
    return [
      `已拦下 ${planSummary}：gitleaks 检出 ${String(findings.length)} 处疑似密钥或隐私，请修改后再发：`,
      ...findings,
    ].join("\n");
  }
  return null;
}

export interface OutboundLeakAndQuoteParams {
  readonly summary: string;
  readonly args: readonly string[];
  readonly parts: readonly OutboundTextPart[];
  readonly boundRepo?: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly privateConfigPath: string;
  readonly runGitleaksStdin: (req: {
    readonly input: Buffer;
    readonly mode: "default" | "private";
    readonly configPath?: string;
  }) => Promise<GitleaksScanOutcome>;
  readonly checkOwnerQuotes?: (req: {
    readonly args: readonly string[];
    readonly parts: readonly OutboundTextPart[];
    readonly boundRepo?: string;
  }) => OwnerQuoteGuardOutcome | Promise<OwnerQuoteGuardOutcome>;
}

export async function runOutboundLeakAndQuoteChecks(
  params: OutboundLeakAndQuoteParams,
): Promise<string | null> {
  const payload = assembleOutboundScanPayload(params.parts);
  const gitleaksPromise = Promise.all([
    params.runGitleaksStdin({ input: payload.buffer, mode: "default" }),
    params.runGitleaksStdin({
      input: payload.buffer,
      mode: "private",
      configPath: params.privateConfigPath,
    }),
  ]);
  const ownerQuoteReq = {
    args: params.args,
    parts: params.parts,
    ...(params.boundRepo !== undefined && params.boundRepo.length > 0
      ? { boundRepo: params.boundRepo }
      : {}),
  };
  const ownerQuotePromise = Promise.resolve(
    params.checkOwnerQuotes !== undefined
      ? params.checkOwnerQuotes(ownerQuoteReq)
      : checkGhOutboundOwnerQuotes({
          ...ownerQuoteReq,
          cwd: params.cwd,
          env: params.env,
          ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
        }),
  );
  const [[defaultOutcome, privateOutcome], ownerQuoteOutcome] = await Promise.all([
    gitleaksPromise,
    ownerQuotePromise,
  ]);
  const gitleaksDeny = evaluateOutboundScanOutcomes(
    params.summary,
    [
      ["默认密钥规则", defaultOutcome],
      ["本机私人词规则", privateOutcome],
    ],
    payload.locate,
  );
  const quoteDeny = formatOwnerQuoteGuardFailure({
    summary: params.summary,
    actionVerb: "发",
    outcome: ownerQuoteOutcome,
  });
  const denyReasons = [gitleaksDeny, quoteDeny].filter(
    (msg): msg is string => msg !== null && msg.length > 0,
  );
  return denyReasons.length > 0 ? denyReasons.join("\n\n") : null;
}

export interface RealGhResult {
  readonly exitCode: number;
  readonly signal: NodeJS.Signals | null;
}

export async function readLocalGitFillMessages(params: {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly baseBranch?: string;
}): Promise<string> {
  const realGitRes = await resolvePinnedRealBinary({
    env: params.env,
    envVar: "ORCA_BOARD_REAL_GIT",
    shimEnvVar: "ORCA_BOARD_GIT_SHIM",
    label: "真 git",
    selfPaths: [],
    wrapperMarkers: GIT_WRAPPER_MARKERS,
  });
  if (!realGitRes.ok) throw new Error(realGitRes.reason);
  const realGit = realGitRes.path;

  const candidates =
    params.baseBranch !== undefined && params.baseBranch.length > 0
      ? [`origin/${params.baseBranch}`, params.baseBranch]
      : ["origin/HEAD", "origin/main", "origin/master", "main", "master"];

  let revRange = "HEAD";
  for (const ref of candidates) {
    const check = await captureCommand(
      realGit,
      ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
      params.cwd,
      params.env,
    );
    if (check.exitCode === 0) {
      revRange = `${ref}..HEAD`;
      break;
    }
  }
  const logRes = await captureCommand(
    realGit,
    ["log", "--format=%B", revRange],
    params.cwd,
    params.env,
  );
  if (logRes.exitCode !== 0) {
    const stderrText = logRes.stderr.trim();
    throw new Error(stderrText.length > 0 ? stderrText : `git log 退出码 ${String(logRes.exitCode)}`);
  }
  return logRes.stdout;
}

export function spawnRealGhProcess(params: {
  readonly binary: string;
  readonly args: readonly string[];
  readonly stdinBytes: Buffer | null;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<RealGhResult> {
  return new Promise<RealGhResult>((resolvePromise, rejectPromise) => {
    const depthRes = parseWrapperDepth(params.env["ORCA_BOARD_GH_DEPTH"]);
    const nextDepth = depthRes.ok ? depthRes.depth + 1 : 1;
    const child = spawn(params.binary, params.args, {
      cwd: params.cwd,
      env: { ...stripShimInternalEnv(params.env), ORCA_BOARD_GH_DEPTH: String(nextDepth) },
      stdio: [params.stdinBytes === null ? "inherit" : "pipe", "inherit", "inherit"],
    });
    child.on("error", rejectPromise);
    child.on("close", (code, signal) => {
      resolvePromise({ exitCode: code ?? 1, signal });
    });
    if (params.stdinBytes !== null && child.stdin !== null) {
      child.stdin.on("error", () => {
        // 真 gh 提前退出时跳过 EPIPE，由 close 事件返回退出码
      });
      child.stdin.end(params.stdinBytes);
    }
  });
}
