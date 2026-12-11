import { expect } from "vitest";
import { errorCode } from "./agent-files-reply-test-fixture.ts";
import type { FilesReply } from "./agent-files-test-fixture.ts";
import { expectNewRegisteredErrorCode } from "./agent-slash-commands-test-fixture.ts";

// #514 acceptance helpers for error replies. The error code and reason names are the worker's to choose: these only
// check that the code is new (reusing #449's check: not an older code, registered in packages/contract, non-empty
// zh-CN and en dictionary text, and not #449's own SLASH_COMMANDS_UNAVAILABLE) and that the body names a reason.

function findReason(value: unknown): string | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findReason(item);
      if (found !== null) return found;
    }
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  for (const [key, item] of Object.entries(value)) {
    if (key === "reason" && typeof item === "string" && item.trim() !== "") return item;
  }
  for (const item of Object.values(value)) {
    const found = findReason(item);
    if (found !== null) return found;
  }
  return null;
}

/** Asserts a new, registered, translated #514 error code with a named reason; returns both. */
export async function expectFilesError(reply: FilesReply): Promise<{ readonly code: string; readonly reason: string }> {
  const code = errorCode(reply);
  expect(code).not.toBe("SLASH_COMMANDS_UNAVAILABLE");
  await expectNewRegisteredErrorCode(reply);
  const reason = findReason(reply.body);
  expect(reason, `no reason in ${JSON.stringify(reply.body)}`).not.toBeNull();
  return { code, reason: reason ?? "" };
}
