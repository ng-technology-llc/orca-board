import {
  CLI_DETAIL_I18N_KEYS,
  defaultCliTranslator,
  type CliDetailKey,
  type CliTranslator,
} from "./messages.ts";
import { LOOPBACK_HOST } from "./paths.ts";
import {
  TAILSCALE_ADMIN_DNS_URL,
  TailscaleServeStatusSchema,
  TailscaleStatusSchema,
  buildServeCommand,
  createDefaultTailscaleRunner,
  findMatchingHttpsServe,
  normalizeDnsName,
  parseTailscaleJson,
  type TailscaleCommandOutcome,
  type TailscaleCommandRunner,
  type TailscaleReadOnlyArgs,
  type TailscaleStatus,
} from "./tailscale-schemas.ts";

export {
  TAILSCALE_ADMIN_DNS_URL,
  createDefaultTailscaleRunner,
  type TailscaleCommandOutcome,
  type TailscaleCommandRunner,
  type TailscaleReadOnlyArgs,
};

export type TailscaleIssueCode =
  | "not_installed"
  | "status_failed"
  | "not_running"
  | "magic_dns_disabled"
  | "https_disabled"
  | "serve_status_failed"
  | "serve_not_configured"
  | "funnel_enabled";

export interface TailscaleCheckIssue {
  readonly code: TailscaleIssueCode;
  readonly messageKey: CliDetailKey;
  readonly message: string;
  readonly command?: string;
}

export interface TailscaleCheckMatrix {
  readonly installed: boolean;
  readonly running: boolean;
  readonly magicDns: boolean;
  readonly https: boolean;
  readonly serve: boolean;
  readonly funnelDisabled: boolean;
}

export interface TailscaleCheckReport {
  readonly ready: boolean;
  readonly backendTarget: string;
  readonly boardUrl: string | null;
  readonly dnsName: string | null;
  readonly checks: TailscaleCheckMatrix;
  readonly issues: readonly TailscaleCheckIssue[];
  readonly suggestedCommands: readonly string[];
}

export interface CheckTailscaleOptions {
  readonly backendPort: number;
  readonly runCommand?: TailscaleCommandRunner;
  readonly translator?: CliTranslator;
}

function makeIssue(
  code: TailscaleIssueCode,
  messageKey: CliDetailKey,
  translate: CliTranslator,
  params: Readonly<Record<string, string | number | boolean>>,
  command?: string,
): TailscaleCheckIssue {
  return {
    code,
    messageKey,
    message: translate(messageKey, { ...params }),
    ...(command !== undefined ? { command } : {}),
  };
}

function buildReport(params: {
  readonly backendTarget: string;
  readonly boardUrl: string | null;
  readonly dnsName: string | null;
  readonly checks: TailscaleCheckMatrix;
  readonly issues: readonly TailscaleCheckIssue[];
}): TailscaleCheckReport {
  const { checks, issues } = params;
  const ready =
    checks.installed &&
    checks.running &&
    checks.magicDns &&
    checks.https &&
    checks.serve &&
    checks.funnelDisabled &&
    issues.length === 0;
  const seen = new Set<string>();
  const suggestedCommands: string[] = [];
  for (const issue of issues) {
    if (issue.command !== undefined && !seen.has(issue.command)) {
      seen.add(issue.command);
      suggestedCommands.push(issue.command);
    }
  }
  return {
    ready,
    backendTarget: params.backendTarget,
    boardUrl: ready ? params.boardUrl : null,
    dnsName: params.dnsName,
    checks,
    issues,
    suggestedCommands,
  };
}

function earlyFailedReport(
  backendTarget: string,
  installed: boolean,
  dnsName: string | null,
  issue: TailscaleCheckIssue,
): TailscaleCheckReport {
  return buildReport({
    backendTarget,
    boardUrl: null,
    dnsName,
    checks: {
      installed,
      running: false,
      magicDns: false,
      https: false,
      serve: false,
      funnelDisabled: true,
    },
    issues: [issue],
  });
}

function evaluateDnsAndHttps(
  status: TailscaleStatus,
  dnsName: string | null,
  translate: CliTranslator,
  issues: TailscaleCheckIssue[],
): {
  readonly magicDns: boolean;
  readonly https: boolean;
  readonly allowedDomains: ReadonlySet<string>;
} {
  const suffix = (
    status.MagicDNSSuffix ??
    status.CurrentTailnet?.MagicDNSSuffix ??
    ""
  ).trim();
  const magicDns =
    status.CurrentTailnet?.MagicDNSEnabled !== false &&
    suffix.length > 0 &&
    dnsName !== null;
  if (!magicDns) {
    issues.push(
      makeIssue(
        "magic_dns_disabled",
        CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_MAGIC_DNS_DISABLED,
        translate,
        { adminUrl: TAILSCALE_ADMIN_DNS_URL },
      ),
    );
  }
  const certDomains = (status.CertDomains ?? [])
    .map((entry) => normalizeDnsName(entry))
    .filter((entry): entry is string => entry !== null);
  const https =
    certDomains.length > 0 && (dnsName === null || certDomains.includes(dnsName));
  if (!https) {
    issues.push(
      makeIssue(
        "https_disabled",
        CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_HTTPS_DISABLED,
        translate,
        { adminUrl: TAILSCALE_ADMIN_DNS_URL },
      ),
    );
  }
  const allowedDomains = new Set<string>(certDomains);
  if (dnsName !== null) allowedDomains.add(dnsName);
  return { magicDns, https, allowedDomains };
}

async function evaluateServeConfiguration(params: {
  readonly runCommand: TailscaleCommandRunner;
  readonly backendPort: number;
  readonly backendTarget: string;
  readonly allowedDomains: ReadonlySet<string>;
  readonly translate: CliTranslator;
  readonly issues: TailscaleCheckIssue[];
}): Promise<{
  readonly serve: boolean;
  readonly funnelDisabled: boolean;
  readonly boardUrl: string | null;
}> {
  const serveOut = await params.runCommand(["serve", "status", "--json"]);
  if (!serveOut.ok) {
    const command = buildServeCommand(params.backendTarget, null);
    const detail = serveOut.kind === "not_installed" ? "ENOENT" : serveOut.detail;
    params.issues.push(
      makeIssue("serve_status_failed", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_SERVE_STATUS_FAILED, params.translate, { detail, command }, command),
    );
    return { serve: false, funnelDisabled: true, boardUrl: null };
  }
  const parsedServe = parseTailscaleJson(serveOut.stdout, TailscaleServeStatusSchema);
  if (!parsedServe.ok) {
    const command = buildServeCommand(params.backendTarget, null);
    params.issues.push(
      makeIssue("serve_status_failed", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_SERVE_STATUS_FAILED, params.translate, { detail: parsedServe.detail, command }, command),
    );
    return { serve: false, funnelDisabled: true, boardUrl: null };
  }
  const matched = findMatchingHttpsServe(parsedServe.data, params.allowedDomains, params.backendPort);
  if (matched === null) {
    const command = buildServeCommand(params.backendTarget, parsedServe.data);
    params.issues.push(
      makeIssue("serve_not_configured", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_SERVE_NOT_CONFIGURED, params.translate, { backendTarget: params.backendTarget, command }, command),
    );
    return { serve: false, funnelDisabled: true, boardUrl: null };
  }
  if (matched.funnelEnabled) {
    const command = `tailscale funnel --https=${matched.port} off`;
    params.issues.push(
      makeIssue("funnel_enabled", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_FUNNEL_ENABLED, params.translate, { command }, command),
    );
    return { serve: true, funnelDisabled: false, boardUrl: null };
  }
  return { serve: true, funnelDisabled: true, boardUrl: matched.boardUrl };
}

async function loadRunningStatus(
  runCommand: TailscaleCommandRunner,
  backendTarget: string,
  translate: CliTranslator,
): Promise<
  | { readonly ok: true; readonly status: TailscaleStatus; readonly dnsName: string | null }
  | { readonly ok: false; readonly report: TailscaleCheckReport }
> {
  const statusOut = await runCommand(["status", "--json"]);
  if (!statusOut.ok) {
    const isMissing = statusOut.kind === "not_installed";
    const issue = isMissing
      ? makeIssue("not_installed", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_NOT_INSTALLED, translate, { command: "tailscale up" }, "tailscale up")
      : makeIssue("status_failed", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_STATUS_FAILED, translate, { detail: statusOut.detail }, "tailscale up");
    return { ok: false, report: earlyFailedReport(backendTarget, !isMissing, null, issue) };
  }
  const parsed = parseTailscaleJson(statusOut.stdout, TailscaleStatusSchema);
  if (!parsed.ok) {
    const issue = makeIssue("status_failed", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_STATUS_FAILED, translate, { detail: parsed.detail });
    return { ok: false, report: earlyFailedReport(backendTarget, true, null, issue) };
  }
  const state = parsed.data.BackendState ?? "Unknown";
  const dnsName = normalizeDnsName(parsed.data.Self?.DNSName);
  if (state !== "Running") {
    const issue = makeIssue("not_running", CLI_DETAIL_I18N_KEYS.TAILSCALE_ISSUE_NOT_RUNNING, translate, { state, command: "tailscale up" }, "tailscale up");
    return { ok: false, report: earlyFailedReport(backendTarget, true, dnsName, issue) };
  }
  return { ok: true, status: parsed.data, dnsName };
}

export async function checkTailscaleSetup(
  options: CheckTailscaleOptions,
): Promise<TailscaleCheckReport> {
  const runCommand = options.runCommand ?? createDefaultTailscaleRunner();
  const translate = options.translator ?? defaultCliTranslator;
  const backendTarget = `http://${LOOPBACK_HOST}:${String(options.backendPort)}`;
  const loaded = await loadRunningStatus(runCommand, backendTarget, translate);
  if (!loaded.ok) return loaded.report;

  const issues: TailscaleCheckIssue[] = [];
  const dnsHttps = evaluateDnsAndHttps(loaded.status, loaded.dnsName, translate, issues);
  const serveCheck = await evaluateServeConfiguration({
    runCommand,
    backendPort: options.backendPort,
    backendTarget,
    allowedDomains: dnsHttps.allowedDomains,
    translate,
    issues,
  });

  return buildReport({
    backendTarget,
    boardUrl: serveCheck.boardUrl,
    dnsName: loaded.dnsName,
    checks: {
      installed: true,
      running: true,
      magicDns: dnsHttps.magicDns,
      https: dnsHttps.https,
      serve: serveCheck.serve,
      funnelDisabled: serveCheck.funnelDisabled,
    },
    issues,
  });
}
