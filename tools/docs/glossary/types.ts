import { z } from "zod";
import { RepoRelativePathSchema } from "../../quality/check-shared.ts";

export { RepoRelativePathSchema };

export const DEFAULT_GLOSSARY_PATH = "GLOSSARY.md";
export const RESEARCH_DIR_PREFIX = "docs/research/";

export const RepoFileListSchema = z.array(RepoRelativePathSchema);
export const ScannedFileContentSchema = z.string();

export type ScanTargetKind =
  | "glossary"
  | "markdown"
  | "yaml_template"
  | "html"
  | "code";

export interface FormalTermEntry {
  readonly term: string;
  readonly line: number;
}

export interface AvoidTermEntry {
  readonly avoid: string;
  readonly replacement: string;
  readonly line: number;
}

export interface GlossaryViolation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

export interface ParsedGlossary {
  readonly formalTerms: readonly FormalTermEntry[];
  readonly avoidTerms: readonly AvoidTermEntry[];
  readonly avoidDefinitionLines: ReadonlySet<number>;
  readonly violations: readonly GlossaryViolation[];
}

export interface GlossaryCheckSource {
  readonly glossaryPath?: string;
  readonly listRepoFiles: () => Promise<readonly string[]>;
  readonly readFileText: (filePath: string) => Promise<string | null>;
}

export interface GlossaryCheckResult {
  readonly ok: boolean;
  readonly formalTermCount: number;
  readonly avoidTermCount: number;
  readonly checkedFileCount: number;
  readonly violations: readonly GlossaryViolation[];
}

export interface TextSpan {
  readonly start: number;
  readonly end: number;
}

export function isPureAsciiTerm(term: string): boolean {
  return /^[A-Za-z0-9]+$/u.test(term);
}

export function isSameTerm(a: string, b: string): boolean {
  if (isPureAsciiTerm(a) && isPureAsciiTerm(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export function maskPreservingNewlines(segment: string): string {
  return segment.replace(/[^\r\n]/gu, " ");
}

export function stripHtmlCommentsPreservingLayout(content: string): string {
  const closed = content.replace(/<!--[\s\S]*?-->/gu, (m) =>
    maskPreservingNewlines(m),
  );
  return closed.replace(/<!--[\s\S]*$/gu, (m) => maskPreservingNewlines(m));
}
