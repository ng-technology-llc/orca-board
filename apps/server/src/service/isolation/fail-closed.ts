import type { IsolationCheckItem, IsolationCheckName } from "@orca-board/contract";

export type ProbeEvidence =
  | { readonly passed: true; readonly code: string }
  | { readonly passed: false; readonly code: string };

/**
 * Structural fail-closed wrapper for every isolation check.
 * A check passes ONLY when the verifier returns explicit positive evidence
 * (`{ passed: true, code: non-empty }`). Any thrown error, rejection, nullish
 * output, or missing code becomes a failure (or warn for non-blocking checks).
 */
export async function runFailClosedCheck(
  name: IsolationCheckName,
  verify: () => Promise<ProbeEvidence | null | undefined> | ProbeEvidence | null | undefined,
  failStatus: "fail" | "warn" = "fail",
): Promise<IsolationCheckItem> {
  try {
    const evidence = await verify();
    if (
      evidence !== null &&
      evidence !== undefined &&
      evidence.passed &&
      evidence.code.length > 0
    ) {
      return { name, status: "pass", code: evidence.code };
    }
    const failCode =
      evidence !== null && evidence !== undefined && evidence.code.length > 0
        ? evidence.code
        : "unverified";
    return { name, status: failStatus, code: failCode };
  } catch (err: unknown) {
    const code = err instanceof Error && err.name === "TimeoutError" ? "timeout" : "probe_error";
    return { name, status: failStatus, code };
  }
}
