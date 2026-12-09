import {
  ORCA_HOME_ENV,
  XDG_CONFIG_HOME_ENV,
  XDG_DATA_HOME_ENV,
  XDG_STATE_HOME_ENV,
} from "@orca-board/host-runtime";
import { PRACTICE_SCRUBBED_ENV_KEYS } from "./paths.ts";
import type {
  PracticeIsolationEnv,
  PracticeManifest,
  PracticeTerminalRecord,
} from "./types.ts";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function buildPracticeEnvScript(isolation: PracticeIsolationEnv): string {
  return [
    "# Source or inspect this file to attach an isolated orca-board instance",
    "# to the practice herdr-core session without touching owner data.",
    `unset ${PRACTICE_SCRUBBED_ENV_KEYS.join(" ")}`,
    `export ${ORCA_HOME_ENV}=${shellQuote(isolation.orcaHome)}`,
    `export HC_SESSION=${shellQuote(isolation.hcSession)}`,
    `export ${XDG_CONFIG_HOME_ENV}=${shellQuote(isolation.hcXdgConfigHome)}`,
    `export ${XDG_DATA_HOME_ENV}=${shellQuote(isolation.hcXdgDataHome)}`,
    `export ${XDG_STATE_HOME_ENV}=${shellQuote(isolation.hcXdgStateHome)}`,
    `export XDG_RUNTIME_DIR=${shellQuote(isolation.hcXdgRuntimeDir)}`,
    "",
  ].join("\n");
}

function formatExpectedColumn(record: PracticeTerminalRecord): string {
  if (record.expectedExitBehavior === "normal_exit_hidden") {
    return "hidden (normal exit)";
  }
  if (record.expectedExitBehavior === "crash_exit_error_24h") {
    return "error (crash, 24h)";
  }
  if (record.expectedWaitingKind !== null) {
    return `${record.expectedStatus}/${record.expectedWaitingKind}`;
  }
  return record.expectedStatus;
}

function formatObservedColumn(record: PracticeTerminalRecord): string {
  const obs = record.observed;
  if (obs.hcState === "not_launched" || obs.hcState === "missing") {
    return obs.hcState;
  }
  if (obs.hcState === "finished") {
    if (obs.signal !== null) {
      return `finished(sig=${String(obs.signal)})`;
    }
    return `finished(code=${String(obs.exitCode ?? "null")})`;
  }
  if (!obs.reported) {
    return "live(unreported)";
  }
  const stateLabel = obs.statusState ?? "none";
  return obs.statusKind !== null ? `${stateLabel}/${obs.statusKind}` : stateLabel;
}

function pad(text: string, width: number): string {
  return text.length >= width ? text : `${text}${" ".repeat(width - text.length)}`;
}

function formatChecklistTable(terminals: readonly PracticeTerminalRecord[]): string[] {
  const headers = [
    "TERMINAL",
    "PROVIDER",
    "WORKSPACE",
    "PROJECT",
    "EXPECTED",
    "OBSERVED",
    "OK",
  ];
  const rows = terminals.map((rec) => [
    rec.terminalName,
    rec.provider,
    rec.workspaceKey,
    rec.expectedProjectName,
    formatExpectedColumn(rec),
    formatObservedColumn(rec),
    rec.observed.matchedExpectation ? "YES" : "NO",
  ]);
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)),
  );
  const renderRow = (cols: readonly string[]): string =>
    cols.map((col, i) => pad(col, widths[i] ?? col.length)).join("  ");
  return [
    renderRow(headers),
    widths.map((w) => "-".repeat(w)).join("  "),
    ...rows.map(renderRow),
  ];
}

export function formatPracticeChecklist(manifest: PracticeManifest): string {
  const iso = manifest.isolation;
  const ws = manifest.workspaces;
  const matchedCount = manifest.terminals.filter(
    (t) => t.observed.matchedExpectation,
  ).length;
  const unsetArgs = PRACTICE_SCRUBBED_ENV_KEYS.map((key) => `-u ${key}`).join(" ");
  const serveCmd = [
    `env ${unsetArgs}`,
    `${ORCA_HOME_ENV}=${shellQuote(iso.orcaHome)}`,
    `HC_SESSION=${shellQuote(iso.hcSession)}`,
    `${XDG_CONFIG_HOME_ENV}=${shellQuote(iso.hcXdgConfigHome)}`,
    `${XDG_DATA_HOME_ENV}=${shellQuote(iso.hcXdgDataHome)}`,
    `${XDG_STATE_HOME_ENV}=${shellQuote(iso.hcXdgStateHome)}`,
    `XDG_RUNTIME_DIR=${shellQuote(iso.hcXdgRuntimeDir)}`,
    "node apps/cli/src/bin.ts serve",
  ].join(" ");

  const lines: string[] = [
    "=== orca-board Practice Environment ===",
    `Root dir:      ${iso.rootDir}`,
    `${ORCA_HOME_ENV}:     ${iso.orcaHome} (isolated port: ${String(iso.orcaPort)})`,
    `HC_SESSION:    ${iso.hcSession}`,
    `Workspaces:    repo=${ws.repoDir}`,
    `               worktree=${ws.worktreeDir} -> merges into project "${ws.repoProjectName}"`,
    `               outside=${ws.outsideDir} -> separate project "${ws.outsideProjectName}"`,
    `Env helper:    ${iso.rootDir}/env.sh`,
    `Start server:  ${serveCmd}`,
    "",
    `Checklist (${String(matchedCount)}/${String(manifest.terminals.length)} matched):`,
    ...formatChecklistTable(manifest.terminals),
  ];

  if (manifest.unreproducibleNotes.length > 0) {
    lines.push("", "Known non-reproducible real-AI combinations:");
    for (const item of manifest.unreproducibleNotes) {
      lines.push(
        `- ${item.provider} (${item.scenarioKind} -> ${item.expectedStatus}/${item.expectedWaitingKind ?? "-"}): ${item.reason} Covered by: ${item.coveredBy}.`,
      );
    }
  }
  lines.push(
    "",
    `Cleanup:       node apps/cli/src/practice-bin.ts down --dir ${shellQuote(iso.rootDir)}`,
  );
  return `${lines.join("\n")}\n`;
}

export function formatPracticeHelp(): string {
  return [
    "orca-practice: generate and clean up the isolated acceptance practice project.",
    "",
    "Usage:",
    "  node apps/cli/src/practice-bin.ts up [options]",
    "  node apps/cli/src/practice-bin.ts down [--dir <path>] [--json]",
    "  node apps/cli/src/practice-bin.ts status [--dir <path>] [--json]",
    "",
    "Options:",
    "  --dir <path>           Isolated directory outside any git repo (default: <tmpdir>/orca-board-practice)",
    "  --providers <list>     Comma-separated subset: claude_code,agy (default: both)",
    "  --scenarios <list>     Comma-separated subset of scenario kinds (default: all)",
    "  --no-launch            Create workspaces and manifest without starting hc/AI terminals",
    "  --timeout-sec <sec>    Per-terminal convergence timeout in seconds (default: 45)",
    "  --json                 Emit structured JSON manifest/result to stdout",
    "  -h, --help             Show this help message",
    "",
  ].join("\n");
}
