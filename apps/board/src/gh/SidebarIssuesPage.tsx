import type { IssueGroup, IssueSummary, ProjectId } from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useId, type ReactElement } from "react";
import { formatBoardApiError } from "../agents/labels.ts";
import type { BoardApiClientBundle } from "../shared/api-client.ts";
import { formatCiTextValue, formatGithubErrorLabel } from "./ci-labels.ts";
import {
  formatIssueGroupCount,
  formatIssueGroupLabel,
  formatIssueNumber,
} from "./issues-labels.ts";
import {
  useIssuesList,
  type IssuesProjectEntryState,
  type IssuesProjectOption,
} from "./use-issues-list.ts";

export interface SidebarIssuesPageProps {
  readonly locale: Locale;
  readonly projects: readonly IssuesProjectOption[];
  readonly selectedProjectId: ProjectId | null;
  readonly projectFilter: ReactElement;
  readonly apiBundle: BoardApiClientBundle;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

const DEFAULT_LOADING_STATE: IssuesProjectEntryState = { status: "loading" };

function IssueSummaryRow(props: {
  readonly locale: Locale;
  readonly issue: IssueSummary;
}): ReactElement {
  const { locale, issue } = props;
  return (
    <li className="issues-item">
      <button type="button" className="issues-row-button">
        <span className="issues-row-number">
          {formatIssueNumber(locale, issue.number)}
        </span>
        <span className="issues-row-title">
          {formatCiTextValue(locale, issue.title)}
        </span>
      </button>
    </li>
  );
}

function IssueGroupSection(props: {
  readonly locale: Locale;
  readonly group: IssueGroup;
}): ReactElement {
  const { locale, group } = props;
  const headingId = useId();
  const count = group.issues.length;

  return (
    <section className="issues-group" aria-labelledby={headingId}>
      <h4 id={headingId} className="issues-group-heading">
        <span className="issues-group-label">
          {formatIssueGroupLabel(locale, group.key)}
        </span>
        <span className="issues-group-count">
          {formatIssueGroupCount(locale, count)}
        </span>
      </h4>
      {count > 0 ? (
        <ul className="issues-list">
          {group.issues.map((issue) => (
            <IssueSummaryRow key={issue.number} locale={locale} issue={issue} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function IssuesProjectBody(props: {
  readonly locale: Locale;
  readonly entry: IssuesProjectEntryState;
  readonly onRetry: () => void;
}): ReactElement {
  const { locale, entry, onRetry } = props;

  if (entry.status === "loading") {
    return (
      <p className="ci-state-note" role="status">
        {t(locale, "board.issues_loading")}
      </p>
    );
  }

  if (entry.status === "error") {
    const message =
      entry.failure.kind === "github"
        ? formatGithubErrorLabel(locale, entry.failure.reason)
        : formatBoardApiError(locale, entry.failure.code);

    return (
      <div className="ci-project-error" role="alert">
        <p className="ci-inline-error">{message}</p>
        <button
          type="button"
          className="ci-action-button"
          disabled={entry.isRefreshing}
          onClick={onRetry}
        >
          {t(locale, "board.ci_retry")}
        </button>
      </div>
    );
  }

  return (
    <div className="issues-groups">
      {entry.truncated ? (
        <p className="issues-truncated-note" role="status">
          {t(locale, "board.issues_truncated")}
        </p>
      ) : null}
      {entry.groups.map((group) => (
        <IssueGroupSection key={group.key} locale={locale} group={group} />
      ))}
    </div>
  );
}

function IssuesProjectCard(props: {
  readonly locale: Locale;
  readonly project: IssuesProjectOption;
  readonly entry: IssuesProjectEntryState;
  readonly onRetry: () => void;
}): ReactElement {
  const { locale, project, entry, onRetry } = props;
  const headingId = useId();

  return (
    <section
      className="ci-project-card"
      aria-labelledby={headingId}
      data-testid={`issues-project-${project.id}`}
    >
      <header className="ci-project-header">
        <h3 id={headingId} className="ci-project-name">
          {t(locale, "board.project_title", { name: project.name })}
        </h3>
      </header>
      <IssuesProjectBody locale={locale} entry={entry} onRetry={onRetry} />
    </section>
  );
}

function IssuesPageContent(props: {
  readonly locale: Locale;
  readonly showProjectSections: boolean;
  readonly targetProjects: readonly IssuesProjectOption[];
  readonly entriesById: Readonly<Record<string, IssuesProjectEntryState>>;
  readonly onRetryProject: (projectId: ProjectId) => void;
}): ReactElement {
  const { locale, showProjectSections, targetProjects, entriesById, onRetryProject } = props;

  if (targetProjects.length === 0) {
    return (
      <p className="ci-state-note">{t(locale, "board.ci_no_github_projects")}</p>
    );
  }

  if (showProjectSections) {
    return (
      <div className="ci-project-list">
        {targetProjects.map((project) => (
          <IssuesProjectCard
            key={project.id}
            locale={locale}
            project={project}
            entry={entriesById[project.id] ?? DEFAULT_LOADING_STATE}
            onRetry={() => {
              onRetryProject(project.id);
            }}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="issues-single-project">
      {targetProjects.map((project) => (
        <IssuesProjectBody
          key={project.id}
          locale={locale}
          entry={entriesById[project.id] ?? DEFAULT_LOADING_STATE}
          onRetry={() => {
            onRetryProject(project.id);
          }}
        />
      ))}
    </div>
  );
}

/** Left-sidebar Issues view showing GitHub issues grouped into five fixed progress buckets. */
export function SidebarIssuesPage(props: SidebarIssuesPageProps): ReactElement {
  const { targetProjects, entriesById, isBusy, refreshAll, retryProject } =
    useIssuesList({
      apiBundle: props.apiBundle,
      projects: props.projects,
      selectedProjectId: props.selectedProjectId,
      onUnauthorized: props.onUnauthorized,
      onVersionMismatch: props.onVersionMismatch,
    });

  return (
    <section className="sidebar-issues-page" data-testid="sidebar-issues-page">
      <div className="ci-toolbar">
        <div className="ci-toolbar-filter">{props.projectFilter}</div>
        <button
          type="button"
          className="ci-action-button"
          disabled={isBusy}
          onClick={refreshAll}
        >
          {t(props.locale, "board.ci_refresh")}
        </button>
      </div>
      <IssuesPageContent
        locale={props.locale}
        showProjectSections={props.selectedProjectId === null}
        targetProjects={targetProjects}
        entriesById={entriesById}
        onRetryProject={retryProject}
      />
    </section>
  );
}
