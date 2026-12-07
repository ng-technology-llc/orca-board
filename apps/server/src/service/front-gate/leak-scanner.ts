import type { FrontGateFinding } from "@orca-board/contract";
import type {
  GitleaksScannerPort,
  OutboundVirtualFile,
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
  readonly isPath?: boolean;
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
  scanVirtualFiles(params: {
    readonly files: readonly OutboundVirtualFile[];
    readonly defaultConfigPath?: string;
  }): Promise<LeakScanResult>;
}

function sectionsToVirtualFiles(
  sections: readonly LeakScanSection[],
): readonly OutboundVirtualFile[] {
  const files: OutboundVirtualFile[] = [];
  for (const section of sections) {
    if (section.text.length === 0) continue;
    const rawLines = section.text.split(/\r?\n/u);
    const lines: ScanLabeledLine[] = rawLines.map((lineText, idx) => ({
      location: rawLines.length === 1 ? section.location : `${section.location}:${String(idx + 1)}`,
      text: lineText,
      ...(section.isPath === true ? { isPath: true } : {}),
    }));
    files.push({
      locationPrefix: section.location,
      safeLocationPrefix: section.location,
      lines,
    });
  }
  return files;
}

function appendVirtualFileNonSecretInputs(
  vf: OutboundVirtualFile,
  quoteSections: LeakScanSection[],
  scanLines: ScanLabeledLine[],
): void {
  if (vf.relPath !== undefined && vf.relPath.length > 0) {
    const pathLoc = `${vf.safeLocationPrefix ?? vf.locationPrefix} (path)`;
    quoteSections.push({ location: pathLoc, text: vf.relPath });
    scanLines.push({ location: pathLoc, text: vf.relPath, isPath: true });
  }
  if (vf.lines.length === 0) return;
  for (const line of vf.lines) {
    if (line.text.length > 0) scanLines.push(line);
  }
  const joined = vf.lines.map((l) => l.text).join("\n");
  if (joined.trim().length > 0) {
    quoteSections.push({ location: vf.locationPrefix, text: joined });
  }
}

function collectNonSecretInputsFromVirtualFiles(
  files: readonly OutboundVirtualFile[],
): {
  readonly quoteSections: readonly LeakScanSection[];
  readonly scanLines: readonly ScanLabeledLine[];
} {
  const quoteSections: LeakScanSection[] = [];
  const scanLines: ScanLabeledLine[] = [];
  for (const vf of files) {
    appendVirtualFileNonSecretInputs(vf, quoteSections, scanLines);
  }
  return { quoteSections, scanLines };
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

async function runFiveCategoryVirtualFileScan(
  options: FiveCategoryLeakScannerOptions,
  files: readonly OutboundVirtualFile[],
  defaultConfigPath: string | undefined,
): Promise<LeakScanResult> {
  const glOutcome = await options.gitleaksScanner.scanVirtualFiles({
    files,
    ...(defaultConfigPath !== undefined ? { defaultConfigPath } : {}),
  });
  if (glOutcome.kind === "unavailable") {
    return { ok: false, reason: glOutcome.reason };
  }

  const findings: FrontGateFinding[] =
    glOutcome.kind === "leaks"
      ? glOutcome.hits.map((hit) => ({
          category: hit.category,
          location: hit.location,
          allowable: hit.category !== "secret",
        }))
      : [];

  const { quoteSections, scanLines } = collectNonSecretInputsFromVirtualFiles(files);
  for (const section of quoteSections) {
    if (section.text.trim().length === 0) continue;
    if (options.ownerQuoteMatcher.inspect(section.text).matched) {
      findings.push({ category: "owner_quote", location: section.location, allowable: true });
    }
  }
  findings.push(
    ...scanHomePathsAndHostnames(scanLines, {
      homeDir: options.homeDir,
      hostnames: options.hostnames,
    }),
    ...scanEmails(scanLines, {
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
      return runFiveCategoryVirtualFileScan(options, sectionsToVirtualFiles(sections), undefined);
    },
    scanVirtualFiles(params): Promise<LeakScanResult> {
      return runFiveCategoryVirtualFileScan(options, params.files, params.defaultConfigPath);
    },
  };
}
