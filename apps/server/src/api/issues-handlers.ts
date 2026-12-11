import type { GithubUnavailableReason } from "@orca-board/contract";
import type { IssuesServiceError } from "../service/issues-service.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

interface GithubErrorMeta {
  readonly status: number;
  readonly retryable: boolean;
  readonly aiHint: "retry_with_backoff" | "fix_input" | "request_owner_action";
}

function mapGithubUnavailableMeta(reason: GithubUnavailableReason): GithubErrorMeta {
  switch (reason) {
    case "not_on_github":
      return { status: 422, retryable: false, aiHint: "fix_input" };
    case "gh_not_found":
      return { status: 503, retryable: false, aiHint: "request_owner_action" };
    case "not_logged_in":
      return { status: 503, retryable: false, aiHint: "request_owner_action" };
    case "no_access":
      return { status: 403, retryable: false, aiHint: "request_owner_action" };
    case "timeout":
      return { status: 504, retryable: true, aiHint: "retry_with_backoff" };
    case "failed":
      return { status: 502, retryable: true, aiHint: "retry_with_backoff" };
  }
}

export function throwIssuesServiceError(err: IssuesServiceError): never {
  if (err.code === "ISSUE_NOT_FOUND") {
    throw buildOrpcError(
      "ISSUE_NOT_FOUND",
      404,
      { projectId: err.projectId, number: err.number },
      false,
      "fix_input",
    );
  }
  const meta = mapGithubUnavailableMeta(err.reason);
  throw buildOrpcError(
    "GITHUB_UNAVAILABLE",
    meta.status,
    { reason: err.reason },
    meta.retryable,
    meta.aiHint,
  );
}
