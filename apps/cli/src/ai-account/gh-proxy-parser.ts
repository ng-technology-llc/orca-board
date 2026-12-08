import { invalidOptionFailure } from "../arg-router.ts";
import type { CliTranslator } from "../messages.ts";
import {
  actionNotAllowedFailure,
  buildEditPatchFields,
  consumeFlagBag,
  extractEditMetadata,
  getAllLabels,
  getLastFlag,
  parsePositiveNumber,
  validateLabels,
  type ParseGhOperationResult,
  type ParsedGhOperationPlan,
} from "./gh-proxy-flags.ts";
import { parsePrSubcommand } from "./gh-proxy-pr-parser.ts";

export type { ParseGhOperationResult, ParsedGhOperationPlan };

const REPO_VAL_FLAGS = ["-R", "--repo"] as const;
const BODY_VAL_FLAGS = ["-R", "--repo", "-b", "--body", "-F", "--body-file"] as const;

function parseIssueList(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(
    rest,
    new Set([...REPO_VAL_FLAGS, "-s", "--state", "-L", "--limit", "-l", "--label"]),
    new Set(),
  );
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const stateRaw = getLastFlag(res.bag, "-s", "--state");
  const state = stateRaw === "open" || stateRaw === "closed" || stateRaw === "all" ? stateRaw : undefined;
  const limitRaw = getLastFlag(res.bag, "-L", "--limit");
  const limit = limitRaw !== undefined ? parsePositiveNumber(limitRaw) ?? undefined : undefined;
  const labels = getAllLabels(res.bag, "-l", "--label");
  const lblErr = validateLabels(labels, translator);
  if (lblErr !== null) return { ok: false, failure: lblErr };
  return {
    ok: true,
    plan: {
      operation: {
        action: "issue_list",
        ...(state !== undefined ? { state } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(labels.length > 0 ? { labels: [...labels] } : {}),
      },
    },
  };
}

function parseIssueView(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(rest, new Set(REPO_VAL_FLAGS), new Set(["-c", "--comments"]));
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const num = parsePositiveNumber(res.bag.positionals[0]);
  if (num === null) return { ok: false, failure: invalidOptionFailure("issue", "missing_issue_number", translator) };
  const includeComments = res.bag.booleans.has("-c") || res.bag.booleans.has("--comments");
  return {
    ok: true,
    plan: {
      operation: {
        action: "issue_view",
        issueNumber: num,
        ...(includeComments ? { includeComments: true } : {}),
      },
    },
  };
}

function parseIssueCreate(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(rest, new Set([...BODY_VAL_FLAGS, "-t", "--title", "-l", "--label"]), new Set());
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const title = getLastFlag(res.bag, "-t", "--title");
  if (title === undefined || title.length === 0) {
    return { ok: false, failure: invalidOptionFailure("title", "missing_title", translator) };
  }
  const labels = getAllLabels(res.bag, "-l", "--label");
  const lblErr = validateLabels(labels, translator);
  if (lblErr !== null) return { ok: false, failure: lblErr };
  const bodyFile = getLastFlag(res.bag, "-F", "--body-file");
  return {
    ok: true,
    plan: {
      operation: {
        action: "issue_create",
        title,
        body: getLastFlag(res.bag, "-b", "--body") ?? "",
        ...(labels.length > 0 ? { labels: [...labels] } : {}),
      },
      ...(bodyFile !== undefined ? { bodyFile } : {}),
    },
  };
}

function parseIssueComment(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(rest, new Set(BODY_VAL_FLAGS), new Set());
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const num = parsePositiveNumber(res.bag.positionals[0]);
  if (num === null) return { ok: false, failure: invalidOptionFailure("issue", "missing_issue_number", translator) };
  const body = getLastFlag(res.bag, "-b", "--body");
  const bodyFile = getLastFlag(res.bag, "-F", "--body-file");
  if (body === undefined && bodyFile === undefined) {
    return { ok: false, failure: invalidOptionFailure("body", "missing_body", translator) };
  }
  return {
    ok: true,
    plan: {
      operation: { action: "issue_comment", issueNumber: num, body: body ?? "__PENDING_BODY__" },
      ...(bodyFile !== undefined ? { bodyFile } : {}),
    },
  };
}

function parseIssueEdit(rest: readonly string[], translator?: CliTranslator): ParseGhOperationResult {
  const res = consumeFlagBag(
    rest,
    new Set([...BODY_VAL_FLAGS, "-t", "--title", "--add-label", "--remove-label"]),
    new Set(),
  );
  if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
  const num = parsePositiveNumber(res.bag.positionals[0]);
  if (num === null) return { ok: false, failure: invalidOptionFailure("issue", "missing_issue_number", translator) };
  const meta = extractEditMetadata(res.bag, translator);
  if (!meta.ok) return meta;
  return {
    ok: true,
    plan: {
      operation: { action: "issue_edit", issueNumber: num, ...buildEditPatchFields(meta) },
      ...(meta.bodyFile !== undefined ? { bodyFile: meta.bodyFile } : {}),
    },
  };
}

function parseIssueSubcommand(
  sub: string,
  rest: readonly string[],
  translator?: CliTranslator,
): ParseGhOperationResult {
  if (sub === "list") return parseIssueList(rest, translator);
  if (sub === "view") return parseIssueView(rest, translator);
  if (sub === "create") return parseIssueCreate(rest, translator);
  if (sub === "comment") return parseIssueComment(rest, translator);
  if (sub === "edit") return parseIssueEdit(rest, translator);
  return { ok: false, failure: actionNotAllowedFailure(`issue ${sub}`, translator) };
}

/**
 * Parses real `gh` CLI arguments strictly into the ADR 0018 allowlisted
 * `GithubProxyOperation` union. Any non-allowlisted subcommand (`gist`,
 * `release`, `workflow`, `pr merge`, `api`, `auth`, etc.) is rejected with
 * `GITHUB_ACTION_NOT_ALLOWED`.
 */
export function parseGhCliToProxyPlan(
  ghArgs: readonly string[],
  translator?: CliTranslator,
): ParseGhOperationResult {
  const group = ghArgs[0];
  const sub = ghArgs[1];
  if (group === undefined || sub === undefined) {
    return { ok: false, failure: actionNotAllowedFailure(group ?? "empty", translator) };
  }
  const rest = ghArgs.slice(2);
  if (group === "repo" && sub === "view") {
    const res = consumeFlagBag(rest, new Set(REPO_VAL_FLAGS), new Set());
    if (!res.ok) return { ok: false, failure: invalidOptionFailure(res.badFlag, "invalid_flag", translator) };
    return { ok: true, plan: { operation: { action: "repo_view" } } };
  }
  if (group === "issue") return parseIssueSubcommand(sub, rest, translator);
  if (group === "pr") return parsePrSubcommand(sub, rest, translator);
  return { ok: false, failure: actionNotAllowedFailure(`${group} ${sub}`, translator) };
}
