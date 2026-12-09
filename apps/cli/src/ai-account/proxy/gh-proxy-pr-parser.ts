import { GitBranchNameSchema } from "@orca-board/contract";
import { invalidOptionFailure } from "../../api-definition/arg-router.ts";
import type { CliTranslator } from "../../shared/messages.ts";
import {
  actionNotAllowedFailure,
  buildEditPatchFields,
  consumeFlagBag,
  extractEditMetadata,
  getLastFlag,
  parsePositiveNumber,
  type ParseGhOperationResult,
} from "./gh-proxy-flags.ts";

const REPO_VAL_FLAGS = ["-R", "--repo"] as const;
const BODY_VAL_FLAGS = ["-R", "--repo", "-b", "--body", "-F", "--body-file"] as const;

function parsePrList(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(rest, new Set([...REPO_VAL_FLAGS, "-s", "--state", "-L", "--limit"]), new Set());
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const s = getLastFlag(res.bag, "-s", "--state");
  const state = s === "open" || s === "closed" || s === "merged" || s === "all" ? s : undefined;
  const limitRaw = getLastFlag(res.bag, "-L", "--limit");
  const limit = limitRaw !== undefined ? parsePositiveNumber(limitRaw) ?? undefined : undefined;
  return {
    ok: true,
    plan: {
      operation: {
        action: "pr_list",
        ...(state !== undefined ? { state } : {}),
        ...(limit !== undefined ? { limit } : {}),
      },
    },
  };
}

function parsePrReadByNumber(
  sub: "view" | "checks" | "diff",
  rest: readonly string[],
  translator?: CliTranslator,
): ParseGhOperationResult {
  const res = consumeFlagBag(rest, new Set(REPO_VAL_FLAGS), new Set(["-c", "--comments"]));
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const num = parsePositiveNumber(res.bag.positionals[0]);
  if (num === null) return { ok: false, failure: invalidOptionFailure("pr", "missing_pr_number", translator) };
  if (sub === "view") {
    const includeComments = res.bag.booleans.has("-c") || res.bag.booleans.has("--comments");
    return {
      ok: true,
      plan: { operation: { action: "pr_view", prNumber: num, ...(includeComments ? { includeComments: true } : {}) } },
    };
  }
  if (sub === "checks") return { ok: true, plan: { operation: { action: "pr_checks", prNumber: num } } };
  return { ok: true, plan: { operation: { action: "pr_diff", prNumber: num } } };
}

function parsePrCreate(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(
    rest,
    new Set([...BODY_VAL_FLAGS, "-t", "--title", "-H", "--head", "-B", "--base"]),
    new Set(["-d", "--draft"]),
  );
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const title = getLastFlag(res.bag, "-t", "--title");
  if (title === undefined || title.length === 0) {
    return { ok: false, failure: invalidOptionFailure("title", "missing_title", translator) };
  }
  const rawHead = getLastFlag(res.bag, "-H", "--head");
  const rawBase = getLastFlag(res.bag, "-B", "--base");
  const baseParsed = rawBase !== undefined ? GitBranchNameSchema.safeParse(rawBase) : null;
  if (baseParsed !== null && !baseParsed.success) {
    return { ok: false, failure: invalidOptionFailure("base", "invalid_branch", translator) };
  }
  const headParsed = rawHead !== undefined ? GitBranchNameSchema.safeParse(rawHead) : null;
  if (headParsed !== null && !headParsed.success) {
    return { ok: false, failure: invalidOptionFailure("head", "invalid_branch", translator) };
  }
  const bodyFile = getLastFlag(res.bag, "-F", "--body-file");
  const draft = res.bag.booleans.has("-d") || res.bag.booleans.has("--draft");
  return {
    ok: true,
    plan: {
      operation: {
        action: "pr_create",
        title,
        body: getLastFlag(res.bag, "-b", "--body") ?? "",
        head: headParsed !== null ? headParsed.data : "placeholder-head",
        ...(baseParsed !== null ? { base: baseParsed.data } : {}),
        ...(draft ? { draft: true } : {}),
      },
      ...(bodyFile !== undefined ? { bodyFile } : {}),
      ...(headParsed === null ? { needsHeadBranch: true } : {}),
    },
  };
}

function parsePrComment(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(rest, new Set(BODY_VAL_FLAGS), new Set());
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const num = parsePositiveNumber(res.bag.positionals[0]);
  if (num === null) return { ok: false, failure: invalidOptionFailure("pr", "missing_pr_number", translator) };
  const body = getLastFlag(res.bag, "-b", "--body");
  const bodyFile = getLastFlag(res.bag, "-F", "--body-file");
  if (body === undefined && bodyFile === undefined) {
    return { ok: false, failure: invalidOptionFailure("body", "missing_body", translator) };
  }
  return {
    ok: true,
    plan: {
      operation: { action: "pr_comment", prNumber: num, body: body ?? "__PENDING_BODY__" },
      ...(bodyFile !== undefined ? { bodyFile } : {}),
    },
  };
}

function parsePrEdit(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(
    rest,
    new Set([...BODY_VAL_FLAGS, "-t", "--title", "--add-label", "--remove-label"]),
    new Set(),
  );
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const num = parsePositiveNumber(res.bag.positionals[0]);
  if (num === null) return { ok: false, failure: invalidOptionFailure("pr", "missing_pr_number", translator) };
  const meta = extractEditMetadata(res.bag, translator);
  if (!meta.ok) return meta;
  return {
    ok: true,
    plan: {
      operation: { action: "pr_edit", prNumber: num, ...buildEditPatchFields(meta) },
      ...(meta.bodyFile !== undefined ? { bodyFile: meta.bodyFile } : {}),
    },
  };
}

function parsePrReview(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(
    rest,
    new Set(BODY_VAL_FLAGS),
    new Set(["-c", "--comment", "-a", "--approve", "-r", "--request-changes"]),
  );
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const num = parsePositiveNumber(res.bag.positionals[0]);
  if (num === null) return { ok: false, failure: invalidOptionFailure("pr", "missing_pr_number", translator) };
  const isApprove = res.bag.booleans.has("-a") || res.bag.booleans.has("--approve");
  const isReqChanges = res.bag.booleans.has("-r") || res.bag.booleans.has("--request-changes");
  const event = isApprove ? "APPROVE" : isReqChanges ? "REQUEST_CHANGES" : "COMMENT";
  const body = getLastFlag(res.bag, "-b", "--body");
  const bodyFile = getLastFlag(res.bag, "-F", "--body-file");
  if (body === undefined && bodyFile === undefined) {
    return { ok: false, failure: invalidOptionFailure("body", "missing_body", translator) };
  }
  return {
    ok: true,
    plan: {
      operation: { action: "pr_review", prNumber: num, event, body: body ?? "__PENDING_BODY__" },
      ...(bodyFile !== undefined ? { bodyFile } : {}),
    },
  };
}

export function parsePrSubcommand(
  sub: string,
  rest: readonly string[],
  translator?: CliTranslator,
): ParseGhOperationResult {
  if (sub === "list") return parsePrList(rest, translator);
  if (sub === "view" || sub === "checks" || sub === "diff") {
    return parsePrReadByNumber(sub, rest, translator);
  }
  if (sub === "create") return parsePrCreate(rest, translator);
  if (sub === "comment") return parsePrComment(rest, translator);
  if (sub === "edit") return parsePrEdit(rest, translator);
  if (sub === "review") return parsePrReview(rest, translator);
  return { ok: false, failure: actionNotAllowedFailure(`pr ${sub}`, translator) };
}
