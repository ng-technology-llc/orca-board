import { RELEASE_PUBLIC_KEY_REPO_PATH, parseJson } from "@orca-board/contract";
import { z } from "zod";
import { compareCodeUnitOrder, formatUnknownError } from "../shared/types.ts";

export const CHECK_ADJUSTMENT_LABEL = "check-adjustment";

export type ProtectedPathCategory =
  | "release_public_key"
  | "root_package_json"
  | "leak_scan_package"
  | "outbound_args_package"
  | "unmanaged_package_json"
  | "ignore_or_attributes"
  | "github_config"
  | "git_hooks"
  | "repo_tools"
  | "eslint_config"
  | "tsconfig"
  | "vitest_config"
  | "npmrc"
  | "dependency_cruiser_config"
  | "gitleaks_config"
  | "acceptance_test";

export type ProtectedPathClassification =
  | { readonly kind: "none" }
  | { readonly kind: "full"; readonly category: ProtectedPathCategory }
  | { readonly kind: "package-json-scripts" }
  | { readonly kind: "pnpm-workspace" };

export interface PackageJsonDiffInput {
  readonly path: string;
  readonly baseContent: string | null;
  readonly headContent: string | null;
}

export type WorkspacePackageJsonInspection =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason:
        | "head_invalid_json"
        | "base_invalid_json"
        | "head_invalid_scripts"
        | "base_invalid_scripts"
        | "policy_violation";
      readonly detail?: string;
      readonly changedScripts?: readonly string[];
      readonly disallowedDependencies?: readonly string[];
      readonly changedExtraFields?: readonly string[];
    };

const WORKSPACE_PACKAGE_JSON_RE = /^(?:apps|packages)\/[^/]+\/package\.json$/u;
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;
const ALLOWED_WORKSPACE_DEP_SPECS: ReadonlySet<string> = new Set([
  "catalog:",
  "workspace:*",
]);
const PROTECTED_WORKSPACE_EXTRA_FIELDS = [
  "pnpm",
  "overrides",
  "resolutions",
  "bundledDependencies",
  "bundleDependencies",
] as const;
const PROTECTED_IGNORE_FILES: ReadonlySet<string> = new Set([
  ".gitignore",
  ".gitattributes",
  ".eslintignore",
  ".prettierignore",
]);

const PackageJsonObjectSchema = z.record(z.string(), z.unknown());
const StringRecordSchema = z.record(z.string(), z.string());

function getBasename(filePath: string): string {
  const slashIdx = filePath.lastIndexOf("/");
  return slashIdx === -1 ? filePath : filePath.slice(slashIdx + 1);
}

function isAcceptanceTestPath(filePath: string, baseName: string): boolean {
  return (
    /\.acceptance(?:\.[^./]+)?\.test\.[^/]+$/u.test(baseName) ||
    /(?:^|\/)acceptance\/.+\.test\.[^/]+$/u.test(filePath)
  );
}

function classifyProtectedConfigBasename(
  baseName: string,
): ProtectedPathClassification | null {
  if (/^eslint\.config\.[^/]+$/u.test(baseName) || /^\.eslintrc(?:\.[^/]+)?$/u.test(baseName)) {
    return { kind: "full", category: "eslint_config" };
  }
  if (/^tsconfig[^/]*\.json$/u.test(baseName)) {
    return { kind: "full", category: "tsconfig" };
  }
  if (/^vitest\.config\.[^/]+$/u.test(baseName)) {
    return { kind: "full", category: "vitest_config" };
  }
  if (baseName === ".npmrc") {
    return { kind: "full", category: "npmrc" };
  }
  if (/^\.dependency-cruiser\.[^/]+$/u.test(baseName)) {
    return { kind: "full", category: "dependency_cruiser_config" };
  }
  if (baseName === ".gitleaks.toml" || baseName === ".gitleaksignore") {
    return { kind: "full", category: "gitleaks_config" };
  }
  return null;
}

const PROTECTED_PREFIX_CATEGORIES: ReadonlyArray<
  readonly [prefix: string, category: ProtectedPathCategory]
> = [
  [".github/", "github_config"],
  [".githooks/", "git_hooks"],
  ["tools/", "repo_tools"],
];

function classifyProtectedPrefix(
  filePath: string,
): ProtectedPathClassification | null {
  for (const [prefix, category] of PROTECTED_PREFIX_CATEGORIES) {
    if (filePath.startsWith(prefix)) {
      return { kind: "full", category };
    }
  }
  return null;
}

export function classifyProtectedPath(
  filePath: string,
): ProtectedPathClassification {
  if (filePath === RELEASE_PUBLIC_KEY_REPO_PATH) {
    return { kind: "full", category: "release_public_key" };
  }
  if (filePath === "package.json") {
    return { kind: "full", category: "root_package_json" };
  }
  if (filePath.startsWith("packages/leak-scan/")) {
    return { kind: "full", category: "leak_scan_package" };
  }
  if (filePath.startsWith("packages/outbound-args/")) {
    return { kind: "full", category: "outbound_args_package" };
  }
  if (WORKSPACE_PACKAGE_JSON_RE.test(filePath)) {
    return { kind: "package-json-scripts" };
  }
  if (filePath === "pnpm-workspace.yaml") {
    return { kind: "pnpm-workspace" };
  }
  const baseName = getBasename(filePath);
  if (baseName === "package.json") {
    return { kind: "full", category: "unmanaged_package_json" };
  }
  if (PROTECTED_IGNORE_FILES.has(baseName)) {
    return { kind: "full", category: "ignore_or_attributes" };
  }
  if (isAcceptanceTestPath(filePath, baseName)) {
    return { kind: "full", category: "acceptance_test" };
  }
  return (
    classifyProtectedPrefix(filePath) ??
    classifyProtectedConfigBasename(baseName) ?? { kind: "none" }
  );
}

export function isProtectedPath(filePath: string): boolean {
  return classifyProtectedPath(filePath).kind !== "none";
}

function parsePackageJsonObject(
  rawContent: string | null,
):
  | { readonly ok: true; readonly obj: Record<string, unknown> | null }
  | { readonly ok: false; readonly reason: string } {
  if (rawContent === null) return { ok: true, obj: null };
  try {
    return { ok: true, obj: parseJson(rawContent, PackageJsonObjectSchema) };
  } catch (err: unknown) {
    return { ok: false, reason: formatUnknownError(err) };
  }
}

function extractScriptsMap(
  obj: Record<string, unknown> | null,
):
  | { readonly ok: true; readonly scripts: Readonly<Record<string, string>> }
  | { readonly ok: false } {
  if (obj === null || obj["scripts"] === undefined) {
    return { ok: true, scripts: {} };
  }
  const parsed = StringRecordSchema.safeParse(obj["scripts"]);
  return parsed.success ? { ok: true, scripts: parsed.data } : { ok: false };
}

function diffScriptKeys(
  baseScripts: Readonly<Record<string, string>>,
  headScripts: Readonly<Record<string, string>>,
): readonly string[] {
  const allKeys = [
    ...new Set([...Object.keys(baseScripts), ...Object.keys(headScripts)]),
  ].sort(compareCodeUnitOrder);
  return allKeys.filter((key) => baseScripts[key] !== headScripts[key]);
}

function findDisallowedWorkspaceDependencies(
  obj: Record<string, unknown> | null,
): readonly string[] {
  if (obj === null) return [];
  const bad: string[] = [];
  for (const section of DEPENDENCY_SECTIONS) {
    const rawSection = obj[section];
    if (rawSection === undefined) continue;
    const parsed = StringRecordSchema.safeParse(rawSection);
    if (!parsed.success) {
      bad.push(`${section} (invalid map)`);
      continue;
    }
    for (const [depName, spec] of Object.entries(parsed.data)) {
      if (!ALLOWED_WORKSPACE_DEP_SPECS.has(spec)) {
        bad.push(`${section}.${depName}="${spec}"`);
      }
    }
  }
  return bad;
}

function findChangedExtraProtectedFields(
  baseObj: Record<string, unknown> | null,
  headObj: Record<string, unknown> | null,
): readonly string[] {
  return PROTECTED_WORKSPACE_EXTRA_FIELDS.filter(
    (field) =>
      JSON.stringify(baseObj?.[field] ?? null) !==
      JSON.stringify(headObj?.[field] ?? null),
  );
}

export function inspectWorkspacePackageJsonChange(
  diff: PackageJsonDiffInput,
): WorkspacePackageJsonInspection {
  const baseObjRes = parsePackageJsonObject(diff.baseContent);
  const headObjRes = parsePackageJsonObject(diff.headContent);
  if (!headObjRes.ok) {
    return { ok: false, reason: "head_invalid_json", detail: headObjRes.reason };
  }
  if (!baseObjRes.ok) {
    return { ok: false, reason: "base_invalid_json", detail: baseObjRes.reason };
  }

  const baseScripts = extractScriptsMap(baseObjRes.obj);
  const headScripts = extractScriptsMap(headObjRes.obj);
  if (!headScripts.ok) return { ok: false, reason: "head_invalid_scripts" };
  if (!baseScripts.ok) return { ok: false, reason: "base_invalid_scripts" };

  const changedScripts = diffScriptKeys(baseScripts.scripts, headScripts.scripts);
  const disallowedDependencies = findDisallowedWorkspaceDependencies(headObjRes.obj);
  const changedExtraFields = findChangedExtraProtectedFields(baseObjRes.obj, headObjRes.obj);
  if (
    changedScripts.length === 0 &&
    disallowedDependencies.length === 0 &&
    changedExtraFields.length === 0
  ) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: "policy_violation",
    changedScripts,
    disallowedDependencies,
    changedExtraFields,
  };
}
