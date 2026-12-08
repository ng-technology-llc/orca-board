export interface ParsedGitRefspec {
  readonly raw: string;
  readonly force: boolean;
  readonly negative: boolean;
  readonly source: string | null;
  readonly destination: string | null;
  readonly isDeletion: boolean;
  readonly isTag: boolean;
  readonly isNotes: boolean;
  readonly hasExplicitColon: boolean;
}

export type ParseRefspecResult =
  | { readonly ok: true; readonly refspec: ParsedGitRefspec }
  | { readonly ok: false; readonly reason: "invalid_refspec"; readonly raw: string };

export function isGitRemoteUrlLike(token: string): boolean {
  return /^(?:https?:\/\/|ssh:\/\/|git@|file:\/\/|ext::|fd::|\/)/iu.test(token);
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

/**
 * Parses a Git push refspec (`[+]<src>[:<dst>]`, `:<dst>`, `^<neg>`), always
 * preserving `<src>` and accurately marking `+` forced updates.
 */
export function parseGitPushRefspec(raw: string): ParseRefspecResult {
  if (raw.length === 0) return { ok: false, reason: "invalid_refspec", raw };
  const force = raw.startsWith("+");
  const afterForce = force ? raw.slice(1) : raw;
  const negative = !force && afterForce.startsWith("^");
  const body = negative ? afterForce.slice(1) : afterForce;
  if (body.length === 0) return { ok: false, reason: "invalid_refspec", raw };

  const firstColon = body.indexOf(":");
  if (firstColon === -1) {
    return {
      ok: true,
      refspec: {
        raw,
        force,
        negative,
        source: body,
        destination: body,
        isDeletion: false,
        isTag: isTagRef(body),
        isNotes: isNotesRef(body),
        hasExplicitColon: false,
      },
    };
  }
  if (body.indexOf(":", firstColon + 1) !== -1) {
    return { ok: false, reason: "invalid_refspec", raw };
  }
  const srcPart = body.slice(0, firstColon);
  const dstPart = body.slice(firstColon + 1);
  if (dstPart.length === 0) return { ok: false, reason: "invalid_refspec", raw };

  const isDeletion = srcPart.length === 0;
  const source = isDeletion ? null : srcPart;
  return {
    ok: true,
    refspec: {
      raw,
      force,
      negative,
      source,
      destination: dstPart,
      isDeletion,
      isTag: isTagRef(source) || isTagRef(dstPart),
      isNotes: isNotesRef(source) || isNotesRef(dstPart),
      hasExplicitColon: true,
    },
  };
}
