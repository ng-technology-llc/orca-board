import {
  GITHUB_UNAVAILABLE_ERROR,
  ISSUE_NOT_FOUND_ERROR,
  type GithubUnavailableReason,
} from "@orca-board/contract";
import type { IssuesServiceError } from "../service/issues-service.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

interface GithubErrorMeta {
  readonly retryable: boolean;
  readonly aiHint: "retry_with_backoff" | "fix_input" | "request_owner_action";
}

function mapGithubUnavailableMeta(reason: GithubUnavailableReason): GithubErrorMeta {
  switch (reason) {
    case "not_on_github":
      return { retryable: false, aiHint: "fix_input" };
    case "gh_not_found":
    case "not_logged_in":
    case "no_access":
      return { retryable: false, aiHint: "request_owner_action" };
    case "timeout":
    case "failed":
      return { retryable: true, aiHint: "retry_with_backoff" };
  }
}

export function throwIssuesServiceError(err: IssuesServiceError): never {
  if (err.code === "ISSUE_NOT_FOUND") {
    throw buildOrpcError(
      "ISSUE_NOT_FOUND",
      ISSUE_NOT_FOUND_ERROR.ISSUE_NOT_FOUND.status,
      { projectId: err.projectId, number: err.number },
      false,
      "fix_input",
    );
  }
  const meta = mapGithubUnavailableMeta(err.reason);
  throw buildOrpcError(
    "GITHUB_UNAVAILABLE",
    GITHUB_UNAVAILABLE_ERROR.GITHUB_UNAVAILABLE.status,
    { reason: err.reason },
    meta.retryable,
    meta.aiHint,
  );
}
