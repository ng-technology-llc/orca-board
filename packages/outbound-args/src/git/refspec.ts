export interface ParsedGitRefspec {
  readonly raw: string;
  readonly force: boolean;
  readonly negative: boolean;
  readonly source: string | null;
  readonly destination: string | null;
  readonly isDeletion: boolean;
  readonly isMatching: boolean;
  readonly isTag: boolean;
  readonly isNotes: boolean;
  readonly hasExplicitColon: boolean;
  readonly hasWildcard: boolean;
}

export type ParseRefspecResult =
  | { readonly ok: true; readonly refspec: ParsedGitRefspec }
  | { readonly ok: false; readonly reason: "invalid_refspec"; readonly raw: string };

const SAFE_NAMED_REMOTE_RE = /^[A-Za-z0-9._-]+$/u;

export function isGitRemoteUrlLike(token: string): boolean {
  if (token.length === 0) return true;
  if (token.startsWith("-") || token.startsWith("+") || token === "." || token === "..") return true;
  return !SAFE_NAMED_REMOTE_RE.test(token);
}

export function normalizeBranchDestination(rawDestination: string): string | null {
  if (rawDestination.length === 0) return null;
  if (rawDestination === "HEAD") return "HEAD";
  if (rawDestination.startsWith("refs/heads/")) {
    const rest = rawDestination.slice("refs/heads/".length);
    return rest.length > 0 ? rest : null;
  }
  if (rawDestination.startsWith("refs/")) return null;
  return rawDestination;
}

function isTagRef(ref: string | null): boolean {
  return ref !== null && (ref.startsWith("refs/tags/") || ref.includes("/tags/"));
}

function isNotesRef(ref: string | null): boolean {
  return ref !== null && (ref.startsWith("refs/notes/") || ref.includes("/notes/"));
}

function containsRefWildcard(raw: string): boolean {
  return /[*?[]/u.test(raw);
}

function makeRefspec(params: {
  readonly raw: string;
  readonly force: boolean;
  readonly negative: boolean;
  readonly source: string | null;
  readonly destination: string | null;
  readonly isDeletion: boolean;
  readonly isMatching: boolean;
  readonly hasExplicitColon: boolean;
  readonly hasWildcard: boolean;
}): ParseRefspecResult {
  const { source, destination } = params;
  return {
    ok: true,
    refspec: {
      ...params,
      isTag: isTagRef(source) || isTagRef(destination),
      isNotes: isNotesRef(source) || isNotesRef(destination),
    },
  };
}

/**
 * Parses a Git push refspec (`[+]<src>[:<dst>]`, `:<dst>`, `:` matching push,
 * `^<neg>`), always preserving `<src>` and marking `+` forced updates & wildcards.
 */
export function parseGitPushRefspec(raw: string): ParseRefspecResult {
  if (raw.length === 0) return { ok: false, reason: "invalid_refspec", raw };
  const force = raw.startsWith("+");
  const afterForce = force ? raw.slice(1) : raw;
  const negative = !force && afterForce.startsWith("^");
  const body = negative ? afterForce.slice(1) : afterForce;
  if (body.length === 0) return { ok: false, reason: "invalid_refspec", raw };

  const hasWildcard = containsRefWildcard(body);
  const firstColon = body.indexOf(":");
  if (firstColon === -1) {
    return makeRefspec({
      raw, force, negative, source: body, destination: body,
      isDeletion: false, isMatching: false, hasExplicitColon: false, hasWildcard,
    });
  }
  if (body.indexOf(":", firstColon + 1) !== -1) {
    return { ok: false, reason: "invalid_refspec", raw };
  }
  const srcPart = body.slice(0, firstColon);
  const dstPart = body.slice(firstColon + 1);
  if (srcPart.length === 0 && dstPart.length === 0) {
    return makeRefspec({
      raw, force, negative, source: null, destination: null,
      isDeletion: false, isMatching: true, hasExplicitColon: true, hasWildcard: false,
    });
  }
  if (dstPart.length === 0) return { ok: false, reason: "invalid_refspec", raw };

  const isDeletion = srcPart.length === 0;
  return makeRefspec({
    raw, force, negative, source: isDeletion ? null : srcPart, destination: dstPart,
    isDeletion, isMatching: false, hasExplicitColon: true, hasWildcard,
  });
}
