import {
  compareCodeUnitOrder,
  findBacktickCodeSpans,
} from "../check-shared.ts";
import type { RepoSlug } from "../stopgap-github.ts";
import { checkPnpmWorkspaceYamlChange } from "./pnpm-workspace-policy.ts";
import {
  CHECK_ADJUSTMENT_LABEL,
  checkPackageJsonScriptsChange,
  classifyProtectedPath,
  type PackageJsonDiffInput,
} from "./protected-paths.ts";

export {
  CHECK_ADJUSTMENT_LABEL,
  checkPackageJsonScriptsChange,
  classifyProtectedPath,
  type PackageJsonDiffInput,
};

export const BUG_LABEL = "bug";
export const WATCHED_ISSUE_LABELS: ReadonlySet<string> = new Set([
  BUG_LABEL,
  CHECK_ADJUSTMENT_LABEL,
]);

export interface ChangedFileEntry {
  readonly path: string;
  readonly status: "added" | "modified" | "deleted";
}

export interface PnpmWorkspaceDiffInput {
  readonly baseContent: string | null;
  readonly headContent: string | null;
}

export type LinkedIssueRecord =
  | {
      readonly kind: "issue";
      readonly number: number;
      readonly state: "open" | "closed";
      readonly title: string;
      readonly labels: readonly string[];
    }
  | { readonly kind: "not_found"; readonly number: number }
  | { readonly kind: "pull_request"; readonly number: number; readonly title: string }
  | { readonly kind: "error"; readonly number: number; readonly reason: string };

interface PrPolicyViolation {
  readonly code:
    | "missing_closing_issue"
    | "invalid_linked_issue"
    | "mixed_check_adjustment"
    | "protected_file_modified"
    | "protected_package_scripts_modified";
  readonly message: string;
  readonly path?: string;
}

type PrGuardMode = "normal" | "check-adjustment";

export interface PrPolicyEvaluation {
  readonly ok: boolean;
  readonly mode: PrGuardMode;
  readonly isBug: boolean;
  readonly linkedIssueNumbers: readonly number[];
  readonly violations: readonly PrPolicyViolation[];
}

const FENCED_CODE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/u;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/gu;
const CLOSING_KEYWORD_PREFIX =
  "(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\\s+";

function stripInlineCodeFromLine(line: string): string {
  const spans = findBacktickCodeSpans(line);
  if (spans.length === 0) {
    return line;
  }
  let output = "";
  let cursor = 0;
  for (const span of spans) {
    output += line.slice(cursor, span.start);
    output += " ";
    cursor = span.end;
  }
  output += line.slice(cursor);
  return output;
}

function isClosingFenceLine(
  line: string,
  fenceToken: string | undefined,
  activeChar: "`" | "~",
  activeLen: number,
): boolean {
  return (
    fenceToken !== undefined &&
    fenceToken[0] === activeChar &&
    fenceToken.length >= activeLen &&
    line.trim().length === fenceToken.length
  );
}

function stripMarkdownCodeAndComments(rawBody: string): string {
  const lines = rawBody.replace(HTML_COMMENT_RE, " ").split(/\r?\n/u);
  const kept: string[] = [];
  let activeChar: "`" | "~" | null = null;
  let activeLen = 0;

  for (const line of lines) {
    const fenceToken = FENCED_CODE_OPEN_RE.exec(line)?.[1];
    if (activeChar !== null) {
      if (isClosingFenceLine(line, fenceToken, activeChar, activeLen)) {
        activeChar = null;
        activeLen = 0;
      }
      continue;
    }
    if (fenceToken !== undefined) {
      activeChar = fenceToken[0] === "~" ? "~" : "`";
      activeLen = fenceToken.length;
      continue;
    }
    kept.push(stripInlineCodeFromLine(line));
  }
  return kept.join("\n");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * 从 PR 正文提取所有指向本仓库的 GitHub 关闭工单编号（忽略代码块与 HTML 注释）。
 */
export function extractClosingIssueNumbers(
  prBody: string,
  repo: RepoSlug,
): readonly number[] {
  const cleaned = stripMarkdownCodeAndComments(prBody);
  const ownerEsc = escapeRegExp(repo.owner);
  const repoEsc = escapeRegExp(repo.repo);
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_-])${CLOSING_KEYWORD_PREFIX}(?:(?:#([1-9]\\d*))|(?:${ownerEsc}\\/${repoEsc}#([1-9]\\d*))|(?:https?:\\/\\/github\\.com\\/${ownerEsc}\\/${repoEsc}\\/issues\\/([1-9]\\d*)))(?![A-Za-z0-9_])`,
    "giu",
  );

  const numbers = new Set<number>();
  for (const match of cleaned.matchAll(pattern)) {
    const rawNum = match[1] ?? match[2] ?? match[3];
    if (rawNum === undefined) continue;
    const parsed = Number(rawNum);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      numbers.add(parsed);
    }
  }
  return [...numbers].sort((a, b) => a - b);
}

function validateLinkedIssues(
  linkedIssues: readonly LinkedIssueRecord[],
  prMerged: boolean,
): {
  readonly validIssues: readonly Extract<LinkedIssueRecord, { readonly kind: "issue" }>[];
  readonly violations: readonly PrPolicyViolation[];
} {
  const validIssues: Extract<LinkedIssueRecord, { readonly kind: "issue" }>[] = [];
  const violations: PrPolicyViolation[] = [];

  for (const record of linkedIssues) {
    switch (record.kind) {
      case "not_found":
        violations.push({
          code: "invalid_linked_issue",
          message: `PR 正文引用的工单 #${String(record.number)} 在当前仓库中不存在；请修正 Closes #工单号。`,
        });
        break;
      case "pull_request":
        violations.push({
          code: "invalid_linked_issue",
          message: `PR 正文引用的 #${String(record.number)} 是 Pull Request（${record.title}）而非工单；请改为指向真实工单。`,
        });
        break;
      case "error":
        violations.push({
          code: "invalid_linked_issue",
          message: `无法向 GitHub 核对工单 #${String(record.number)}：${record.reason}`,
        });
        break;
      case "issue":
        if (record.state === "closed" && !prMerged) {
          violations.push({
            code: "invalid_linked_issue",
            message: `PR 正文引用的工单 #${String(record.number)}（${record.title}）已关闭；未合入 PR 不允许引用已关闭工单，请关联当前未关闭的工单。`,
          });
        } else {
          validIssues.push(record);
        }
        break;
    }
  }
  return { validIssues, violations };
}

function checkSingleChangedEntry(
  entry: ChangedFileEntry,
  packageJsonDiffs: ReadonlyMap<string, PackageJsonDiffInput>,
  pnpmWorkspaceDiff: PnpmWorkspaceDiffInput | null,
): PrPolicyViolation | null {
  const classification = classifyProtectedPath(entry.path);
  if (classification.kind === "full") {
    return {
      code: "protected_file_modified",
      path: entry.path,
      message: `普通 PR 不允许改动受保护文件 "${entry.path}"（类别：${classification.category}）。请撤销该改动；若确需调整检查规则或配置，请另开带 "${CHECK_ADJUSTMENT_LABEL}"（「检查调整」）标签的单独工单（见 ADR 0012）。`,
    };
  }
  if (classification.kind === "pnpm-workspace") {
    if (pnpmWorkspaceDiff === null) {
      return {
        code: "protected_file_modified",
        path: entry.path,
        message: "缺少 pnpm-workspace.yaml 的变更前后内容，无法确认仅在 catalog 新增精确版本条目；已按安全默认拦截。",
      };
    }
    return checkPnpmWorkspaceYamlChange(pnpmWorkspaceDiff);
  }
  if (classification.kind !== "package-json-scripts") {
    return null;
  }
  const diff = packageJsonDiffs.get(entry.path);
  if (diff === undefined) {
    return {
      code: "protected_package_scripts_modified",
      path: entry.path,
      message: `缺少 ${entry.path} 的变更前后内容，无法确认未改动受保护字段；已按安全默认拦截。`,
    };
  }
  return checkPackageJsonScriptsChange(diff);
}

function collectProtectedFileViolations(
  changedFiles: readonly ChangedFileEntry[],
  packageJsonDiffs: ReadonlyMap<string, PackageJsonDiffInput>,
  pnpmWorkspaceDiff: PnpmWorkspaceDiffInput | null,
): readonly PrPolicyViolation[] {
  const sorted = [...changedFiles].sort((a, b) =>
    compareCodeUnitOrder(a.path, b.path),
  );
  const violations: PrPolicyViolation[] = [];
  for (const entry of sorted) {
    const violation = checkSingleChangedEntry(
      entry,
      packageJsonDiffs,
      pnpmWorkspaceDiff,
    );
    if (violation !== null) {
      violations.push(violation);
    }
  }
  return violations;
}

/**
 * 综合判定 PR 的工单关联有效性、审理模式（normal / check-adjustment）、是否 bug 单及受保护文件违规。
 */
export function evaluatePrPolicy(params: {
  readonly linkedIssues: readonly LinkedIssueRecord[];
  readonly changedFiles: readonly ChangedFileEntry[];
  readonly packageJsonDiffs: ReadonlyMap<string, PackageJsonDiffInput>;
  readonly pnpmWorkspaceDiff?: PnpmWorkspaceDiffInput | null;
  readonly prMerged: boolean;
}): PrPolicyEvaluation {
  const linkedIssueNumbers = params.linkedIssues
    .map((item) => item.number)
    .sort((a, b) => a - b);
  const violations: PrPolicyViolation[] = [];

  if (params.linkedIssues.length === 0) {
    violations.push({
      code: "missing_closing_issue",
      message:
        'PR 正文未检测到有效的本仓工单关闭引用（如 "Closes #48"）。请按底线「没有工单不干活」与 ADR 0012 在 PR 正文补写 Closes #工单号。',
    });
  }

  const validated = validateLinkedIssues(params.linkedIssues, params.prMerged);
  violations.push(...validated.violations);

  const adjustmentIssues = validated.validIssues.filter((issue) =>
    issue.labels.includes(CHECK_ADJUSTMENT_LABEL),
  );
  const isBug = validated.validIssues.some((issue) =>
    issue.labels.includes(BUG_LABEL),
  );

  let mode: PrGuardMode = "normal";
  if (adjustmentIssues.length > 0) {
    if (params.linkedIssues.length > 1) {
      violations.push({
        code: "mixed_check_adjustment",
        message: `检测到带 "${CHECK_ADJUSTMENT_LABEL}"（「检查调整」）标签的工单与其它工单混在同一个 PR 中（当前关联：${linkedIssueNumbers.map((n) => `#${String(n)}`).join("、")}）。按 ADR 0012，检查调整必须单独开单、单独提 PR，不准与其它改动混提。`,
      });
    } else if (validated.violations.length === 0) {
      mode = "check-adjustment";
    }
  }

  if (mode === "normal") {
    violations.push(
      ...collectProtectedFileViolations(
        params.changedFiles,
        params.packageJsonDiffs,
        params.pnpmWorkspaceDiff ?? null,
      ),
    );
  }

  return {
    ok: violations.length === 0,
    mode,
    isBug,
    linkedIssueNumbers,
    violations,
  };
}
