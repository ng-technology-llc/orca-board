import type { FrontGateFinding } from "@orca-board/contract";
import type {
  GitleaksScannerPort,
  GitleaksTextScanOutcome,
  ScanLabeledLine,
} from "../../adapters/front-gate/outbound-types.ts";
import {
  scanEmails,
  scanHomePathsAndHostnames,
} from "./home-host-email-scanners.ts";
import type { OwnerQuoteMatcher } from "./owner-quote-matcher.ts";

export interface LeakScanSection {
  readonly location: string;
  readonly text: string;
}

export interface FiveCategoryLeakScannerOptions {
  readonly gitleaksScanner: GitleaksScannerPort;
  readonly ownerQuoteMatcher: OwnerQuoteMatcher;
  readonly homeDir: string;
  readonly hostnames: readonly string[];
  readonly ownerEmails: readonly string[];
  readonly allowedEmails?: readonly string[];
}

export type LeakScanResult =
  | { readonly ok: true; readonly findings: readonly FrontGateFinding[] }
  | { readonly ok: false; readonly reason: string };

export interface FiveCategoryLeakScanner {
  scanSections(sections: readonly LeakScanSection[]): Promise<LeakScanResult>;
  scanBareRepo(params: {
    readonly bareRepoDir: string;
    readonly stagingRef: string;
  }): Promise<LeakScanResult>;
}

function expandSectionsToLines(
  sections: readonly LeakScanSection[],
): readonly ScanLabeledLine[] {
  const lines: ScanLabeledLine[] = [];
  for (const section of sections) {
    const rawLines = section.text.split(/\r?\n/u);
    for (let i = 0; i < rawLines.length; i += 1) {
      const lineText = rawLines[i] ?? "";
      if (lineText.length === 0) continue;
      const loc =
        rawLines.length === 1
          ? section.location
          : `${section.location}:${String(i + 1)}`;
      lines.push({ location: loc, text: lineText });
    }
  }
  return lines;
}

function collectGitleaksFindings(
  outcome: GitleaksTextScanOutcome,
  category: "secret" | "private_word",
):
  | { readonly ok: true; readonly findings: readonly FrontGateFinding[] }
  | { readonly ok: false; readonly reason: string } {
  if (outcome.kind === "unavailable") {
    return { ok: false, reason: outcome.reason };
  }
  if (outcome.kind === "clean") {
    return { ok: true, findings: [] };
  }
  return {
    ok: true,
    findings: outcome.hits.map((hit) => ({
      category,
      location: hit.location,
      allowable: category !== "secret",
    })),
  };
}

export function deduplicateFindings(
  findings: readonly FrontGateFinding[],
): readonly FrontGateFinding[] {
  const out: FrontGateFinding[] = [];
  const seen = new Set<string>();
  for (const finding of findings) {
    const key = `${finding.category}::${finding.location}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(finding);
    }
  }
  return out;
}

async function scanTextSections(
  options: FiveCategoryLeakScannerOptions,
  sections: readonly LeakScanSection[],
): Promise<LeakScanResult> {
  const lines = expandSectionsToLines(sections);
  const [secretOutcome, privateOutcome] = await Promise.all([
    options.gitleaksScanner.scanLabeledLines({ lines, mode: "secret" }),
    options.gitleaksScanner.scanLabeledLines({ lines, mode: "private_word" }),
  ]);

  const secretRes = collectGitleaksFindings(secretOutcome, "secret");
  if (!secretRes.ok) return secretRes;
  const privateRes = collectGitleaksFindings(privateOutcome, "private_word");
  if (!privateRes.ok) return privateRes;

  const findings: FrontGateFinding[] = [
    ...secretRes.findings,
    ...privateRes.findings,
  ];
  for (const section of sections) {
    if (section.text.trim().length === 0) continue;
    if (options.ownerQuoteMatcher.inspect(section.text).matched) {
      findings.push({ category: "owner_quote", location: section.location, allowable: true });
    }
  }
  findings.push(
    ...scanHomePathsAndHostnames(lines, {
      homeDir: options.homeDir,
      hostnames: options.hostnames,
    }),
    ...scanEmails(lines, {
      ownerEmails: options.ownerEmails,
      ...(options.allowedEmails !== undefined ? { allowedEmails: options.allowedEmails } : {}),
    }),
  );
  return { ok: true, findings: deduplicateFindings(findings) };
}

export function createFiveCategoryLeakScanner(
  options: FiveCategoryLeakScannerOptions,
): FiveCategoryLeakScanner {
  return {
    scanSections(sections: readonly LeakScanSection[]): Promise<LeakScanResult> {
      return scanTextSections(options, sections);
    },

    async scanBareRepo(params): Promise<LeakScanResult> {
      const [secretOutcome, privateOutcome] = await Promise.all([
        options.gitleaksScanner.scanBareRepoCommits({
          bareRepoDir: params.bareRepoDir,
          stagingRef: params.stagingRef,
          mode: "secret",
        }),
        options.gitleaksScanner.scanBareRepoCommits({
          bareRepoDir: params.bareRepoDir,
          stagingRef: params.stagingRef,
          mode: "private_word",
        }),
      ]);
      const secretRes = collectGitleaksFindings(secretOutcome, "secret");
      if (!secretRes.ok) return secretRes;
      const privateRes = collectGitleaksFindings(privateOutcome, "private_word");
      if (!privateRes.ok) return privateRes;
      return {
        ok: true,
        findings: deduplicateFindings([...secretRes.findings, ...privateRes.findings]),
      };
    },
  };
}
