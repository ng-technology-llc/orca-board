import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface OutboundBoundaryViolation {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly message: string;
}

const FRONT_GATE_OUTBOUND_ADAPTER_DIR = "apps/server/src/adapters/front-gate/";
const OUTBOUND_ADAPTER_IMPORTERS_ALLOWLIST: ReadonlySet<string> = new Set([
  "apps/server/src/index.ts",
  "apps/server/src/front-gate-assembly.ts",
]);

const OUTBOUND_ADAPTER_IMPORT_RE =
  /(?:from\s+["'][^"']*adapters\/front-gate\/(?:create-front-gate-ports|git-bare-repo-adapter|github-cli-adapter|research-http-adapter|gitleaks-adapter)\.ts["']|import\(\s*["'][^"']*adapters\/front-gate\/(?:create-front-gate-ports|git-bare-repo-adapter|github-cli-adapter|research-http-adapter|gitleaks-adapter)\.ts["']\s*\))/u;

const FORBIDDEN_OUTBOUND_PATTERNS: ReadonlyArray<{
  readonly rule: string;
  readonly pattern: RegExp;
  readonly message: string;
}> = [
  {
    rule: "no-git-push-outside-front-gate",
    pattern:
      /(?:\bgit\s+push\b|\bspawn(?:Sync)?\(\s*["']git["']\s*,\s*\[[^\]]*["']push["']|\bexecFile(?:Sync|Async)?\(\s*["']git["']\s*,\s*\[[^\]]*["']push["'])/u,
    message:
      "Outbound git push is only allowed inside apps/server/src/adapters/front-gate/.",
  },
  {
    rule: "no-gh-cli-outside-front-gate",
    pattern:
      /(?:\bspawn(?:Sync)?\(\s*["']gh["']|\bexecFile(?:Sync|Async)?\(\s*["']gh["'])/u,
    message:
      "Invoking gh CLI is only allowed inside apps/server/src/adapters/front-gate/.",
  },
  {
    rule: "no-github-api-outside-front-gate",
    pattern: /https?:\/\/api\.github\.com\b/u,
    message:
      "Calling GitHub API directly is only allowed inside apps/server/src/adapters/front-gate/.",
  },
  {
    rule: "no-memos-api-outside-front-gate",
    pattern: /\/api\/memos\b/u,
    message:
      "Calling Memos research library API is only allowed inside apps/server/src/adapters/front-gate/.",
  },
  {
    rule: "no-web-push-outside-front-gate",
    pattern: /(?:from\s+["']web-push["']|import\(\s*["']web-push["']\s*\)|require\(\s*["']web-push["']\s*\))/u,
    message:
      "Sending Web Push notifications is only allowed inside apps/server/src/adapters/front-gate/.",
  },
];

function isTestOrFixtureFile(relPath: string): boolean {
  return (
    /\.test\.tsx?$/u.test(relPath) ||
    /\.(?:integration|e2e)-helper\.tsx?$/u.test(relPath) ||
    /-test-fixture\.tsx?$/u.test(relPath)
  );
}

function isInsideFrontGateAdapters(relPath: string): boolean {
  return relPath.startsWith(FRONT_GATE_OUTBOUND_ADAPTER_DIR);
}

function isSelfGuardFile(relPath: string): boolean {
  return relPath === "apps/server/src/service/front-gate/outbound-boundary-guard.ts";
}

export function scanSourceTextForOutboundViolations(
  relPath: string,
  sourceText: string,
): readonly OutboundBoundaryViolation[] {
  if (isTestOrFixtureFile(relPath) || isInsideFrontGateAdapters(relPath) || isSelfGuardFile(relPath)) {
    return [];
  }
  const violations: OutboundBoundaryViolation[] = [];
  const lines = sourceText.split(/\r?\n/u);

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    const lineNo = i + 1;
    if (
      !OUTBOUND_ADAPTER_IMPORTERS_ALLOWLIST.has(relPath) &&
      OUTBOUND_ADAPTER_IMPORT_RE.test(lineText)
    ) {
      violations.push({
        file: relPath,
        line: lineNo,
        rule: "no-front-gate-outbound-adapter-import",
        message:
          "Only apps/server/src/index.ts may wire front-gate outbound adapters; other modules must not obtain outbound send capabilities.",
      });
    }
    for (const check of FORBIDDEN_OUTBOUND_PATTERNS) {
      if (check.pattern.test(lineText)) {
        violations.push({
          file: relPath,
          line: lineNo,
          rule: check.rule,
          message: check.message,
        });
      }
    }
  }
  return violations;
}

function collectSourceFiles(rootDir: string, prefix: string, out: string[]): void {
  const fullDir = join(rootDir, prefix);
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "coverage") {
      continue;
    }
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collectSourceFiles(rootDir, rel, out);
    } else if (/\.tsx?$/u.test(entry.name) && !isTestOrFixtureFile(rel)) {
      out.push(rel);
    }
  }
}

/**
 * Scans all production source files under apps/ and packages/ to enforce
 * ADR 0018 & ADR 0022: outbound code lives exclusively in the front-gate module.
 */
export function scanRepoForOutboundBoundaryViolations(
  repoRoot: string,
): readonly OutboundBoundaryViolation[] {
  const files: string[] = [];
  collectSourceFiles(repoRoot, "apps", files);
  collectSourceFiles(repoRoot, "packages", files);
  files.sort();

  const violations: OutboundBoundaryViolation[] = [];
  for (const relPath of files) {
    const content = readFileSync(join(repoRoot, relPath), "utf8");
    violations.push(...scanSourceTextForOutboundViolations(relPath, content));
  }
  return violations;
}
