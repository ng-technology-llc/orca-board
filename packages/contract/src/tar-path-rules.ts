import type {
  InspectedTarEntry,
  ParsedUstarHeader,
  PendingTarOverrides,
  TarInspectFailure,
} from "./tar-rules.ts";

export function canonicalTarLookupKey(normalizedPath: string): string {
  return normalizedPath.normalize("NFC").toLowerCase();
}

export function normalizeAndValidateTarPath(
  rawPath: string,
  kind: "file" | "directory" | "symlink",
): { readonly ok: true; readonly normalized: string } | TarInspectFailure {
  if (rawPath.length === 0 || rawPath.includes("\0") || rawPath.includes("\\")) {
    return { ok: false, code: "TAR_PATH_UNSAFE", path: rawPath, message: `Unsafe tar entry path "${rawPath}".` };
  }
  if (rawPath.startsWith("/")) {
    return { ok: false, code: "TAR_PATH_UNSAFE", path: rawPath, message: `Absolute tar entry path "${rawPath}" is forbidden.` };
  }
  const cleanSegments: string[] = [];
  for (const segment of rawPath.split("/")) {
    if (segment === "..") {
      return { ok: false, code: "TAR_PATH_UNSAFE", path: rawPath, message: `Parent traversal ".." in tar entry path "${rawPath}" is forbidden.` };
    }
    if (segment.length > 0 && segment !== ".") cleanSegments.push(segment);
  }
  if (cleanSegments.length === 0) {
    return kind === "directory"
      ? { ok: true, normalized: "." }
      : { ok: false, code: "TAR_PATH_UNSAFE", path: rawPath, message: `Non-directory tar entry cannot target root "${rawPath}".` };
  }
  return { ok: true, normalized: cleanSegments.join("/") };
}

export function validateTarSymlinkTarget(
  normalizedPath: string,
  linkTarget: string,
  symlinkPathsLower: ReadonlySet<string>,
): TarInspectFailure | null {
  if (
    linkTarget.length === 0 ||
    linkTarget.includes("\0") ||
    linkTarget.includes("\\") ||
    linkTarget.startsWith("/")
  ) {
    return {
      ok: false,
      code: "TAR_SYMLINK_ESCAPE",
      path: normalizedPath,
      message: `Unsafe symlink target "${linkTarget}" for "${normalizedPath}".`,
    };
  }
  const stack = normalizedPath.split("/").slice(0, -1);
  for (const seg of linkTarget.split("/")) {
    if (seg.length === 0 || seg === ".") continue;
    if (seg === "..") {
      if (stack.length === 0) {
        return {
          ok: false,
          code: "TAR_SYMLINK_ESCAPE",
          path: normalizedPath,
          message: `Symlink "${normalizedPath}" -> "${linkTarget}" escapes archive root.`,
        };
      }
      stack.pop();
      continue;
    }
    stack.push(seg);
    const stepKey = canonicalTarLookupKey(stack.join("/"));
    if (symlinkPathsLower.has(stepKey)) {
      return {
        ok: false,
        code: "TAR_SYMLINK_TRAVERSAL",
        path: normalizedPath,
        message: `Symlink "${normalizedPath}" -> "${linkTarget}" traverses another symlink "${stack.join("/")}".`,
      };
    }
  }
  return null;
}

export function checkTarAncestorPaths(
  normalizedPath: string,
  nonDirPathsLower: ReadonlySet<string>,
  symlinkPathsLower: ReadonlySet<string>,
): TarInspectFailure | null {
  if (normalizedPath === ".") return null;
  const parts = normalizedPath.split("/");
  let prefix = "";
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i];
    if (part === undefined) continue;
    prefix = prefix.length === 0 ? part : `${prefix}/${part}`;
    const key = canonicalTarLookupKey(prefix);
    if (symlinkPathsLower.has(key)) {
      return {
        ok: false,
        code: "TAR_SYMLINK_TRAVERSAL",
        path: normalizedPath,
        message: `Tar entry "${normalizedPath}" traverses through symlink "${prefix}".`,
      };
    }
    if (nonDirPathsLower.has(key)) {
      return {
        ok: false,
        code: "TAR_PATH_UNSAFE",
        path: normalizedPath,
        message: `Tar entry "${normalizedPath}" treats non-directory "${prefix}" as a directory.`,
      };
    }
  }
  return null;
}

function checkTarPathConflicts(
  normalizedPath: string,
  kind: "file" | "directory" | "symlink",
  seenPathsLower: ReadonlySet<string>,
  nonDirPathsLower: ReadonlySet<string>,
  symlinkPathsLower: ReadonlySet<string>,
): TarInspectFailure | null {
  const key = canonicalTarLookupKey(normalizedPath);
  if (seenPathsLower.has(key)) {
    return {
      ok: false,
      code: "TAR_DUPLICATE_ENTRY",
      path: normalizedPath,
      message: `Duplicate or case-colliding tar entry "${normalizedPath}".`,
    };
  }
  const ancErr = checkTarAncestorPaths(normalizedPath, nonDirPathsLower, symlinkPathsLower);
  if (ancErr !== null) return ancErr;
  if (kind === "directory") return null;
  const asDirPrefix = `${key}/`;
  for (const prev of seenPathsLower) {
    if (prev.startsWith(asDirPrefix)) {
      return {
        ok: false,
        code: kind === "symlink" ? "TAR_SYMLINK_TRAVERSAL" : "TAR_PATH_UNSAFE",
        path: normalizedPath,
        message: `Non-directory entry "${normalizedPath}" conflicts with existing child entry "${prev}".`,
      };
    }
  }
  return null;
}

function classifyCanonicalTypeflag(flag: string): "file" | "directory" | "symlink" | null {
  if (flag === "0") return "file";
  if (flag === "5") return "directory";
  if (flag === "2") return "symlink";
  return null;
}

export function buildValidatedTarEntry(params: {
  readonly header: ParsedUstarHeader;
  readonly overrides: PendingTarOverrides | null;
  readonly seenPathsLower: ReadonlySet<string>;
  readonly nonDirPathsLower: ReadonlySet<string>;
  readonly symlinkPathsLower: ReadonlySet<string>;
}): { readonly ok: true; readonly entry: InspectedTarEntry } | TarInspectFailure {
  const { header, overrides } = params;
  const kind = classifyCanonicalTypeflag(header.typeflag);
  const rawPath = overrides?.path ?? header.rawName;
  const rawLink = overrides?.linkpath ?? header.rawLink;
  if (kind === null) {
    return { ok: false, code: "TAR_UNSUPPORTED_TYPE", path: rawPath, message: `Unsupported tar entry type "${header.typeflag}" for "${rawPath}".` };
  }
  if ((kind === "directory" || kind === "symlink") && header.size !== 0) {
    return { ok: false, code: "TAR_MALFORMED", message: `Tar ${kind} entry must have size 0, got ${String(header.size)}.` };
  }
  if (kind !== "symlink" && (header.rawLink.length > 0 || overrides?.linkpath !== undefined)) {
    return { ok: false, code: "TAR_MALFORMED", message: `Tar ${kind} entry must not specify a link target.` };
  }
  const norm = normalizeAndValidateTarPath(rawPath, kind);
  if (!norm.ok) return norm;
  const conflictErr = checkTarPathConflicts(
    norm.normalized,
    kind,
    params.seenPathsLower,
    params.nonDirPathsLower,
    params.symlinkPathsLower,
  );
  if (conflictErr !== null) return conflictErr;
  if (kind === "symlink") {
    const symErr = validateTarSymlinkTarget(norm.normalized, rawLink, params.symlinkPathsLower);
    if (symErr !== null) return symErr;
  }
  return {
    ok: true,
    entry: {
      normalizedPath: norm.normalized,
      kind,
      size: header.size,
      mode: header.mode,
      ...(kind === "symlink" ? { linkTarget: rawLink } : {}),
    },
  };
}
