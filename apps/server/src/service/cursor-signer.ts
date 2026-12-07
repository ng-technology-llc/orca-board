import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  ConversationCursorSchema,
  matchesScopedCursorBinding,
  type ConversationCursor,
  type ScopedCursorBinding,
} from "@orca-board/contract";

export interface CursorSigner {
  sign(binding: ScopedCursorBinding, offsetBytes: number): ConversationCursor;
  verify(
    cursor: string,
    expected: ScopedCursorBinding,
  ): { readonly ok: true; readonly offsetBytes: number } | { readonly ok: false };
}

function buildMacInput(
  binding: ScopedCursorBinding,
  encodedPayload: string,
): string {
  return [
    "cur1",
    binding.scope,
    binding.agentId,
    binding.sessionId,
    binding.outputId ?? "",
    encodedPayload,
  ].join("\0");
}

function computeMacHex(secret: Buffer, macInput: string): string {
  return createHmac("sha256", secret).update(macInput).digest("hex").slice(0, 32);
}

function encodeOffsetPayload(offsetBytes: number, scope: "conversation" | "output"): string {
  const safe = Math.max(0, Math.floor(offsetBytes));
  const raw = `${scope === "conversation" ? "c" : "o"}:${String(safe)}`;
  // Pad to ensure >= 8 base64url characters matching ConversationCursorSchema
  const padded = raw.length < 6 ? `${raw}:${"0".repeat(6 - raw.length)}` : raw;
  return Buffer.from(padded, "utf8").toString("base64url");
}

function decodeOffsetPayload(
  encoded: string,
  expectedScope: "conversation" | "output",
): number | null {
  const raw = Buffer.from(encoded, "base64url").toString("utf8");
  const parts = raw.split(":");
  const expectedTag = expectedScope === "conversation" ? "c" : "o";
  if (parts.length < 2 || parts[0] !== expectedTag) {
    return null;
  }
  const offset = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return null;
  }
  return offset;
}

export function createCursorSigner(secret?: Buffer): CursorSigner {
  const key = secret !== undefined && secret.length >= 16 ? secret : randomBytes(32);

  return {
    sign(binding: ScopedCursorBinding, offsetBytes: number): ConversationCursor {
      const encodedPayload = encodeOffsetPayload(offsetBytes, binding.scope);
      const macHex = computeMacHex(key, buildMacInput(binding, encodedPayload));
      return ConversationCursorSchema.parse(`cur1.${encodedPayload}.${macHex}`);
    },

    verify(
      cursor: string,
      expected: ScopedCursorBinding,
    ): { readonly ok: true; readonly offsetBytes: number } | { readonly ok: false } {
      if (!ConversationCursorSchema.safeParse(cursor).success) {
        return { ok: false };
      }
      const parts = cursor.split(".");
      if (parts.length !== 3 || parts[0] !== "cur1") {
        return { ok: false };
      }
      const encodedPayload = parts[1] ?? "";
      const providedMac = parts[2] ?? "";
      const expectedMac = computeMacHex(key, buildMacInput(expected, encodedPayload));
      const providedBuf = Buffer.from(providedMac, "utf8");
      const expectedBuf = Buffer.from(expectedMac, "utf8");
      if (
        providedBuf.length !== expectedBuf.length ||
        !timingSafeEqual(providedBuf, expectedBuf)
      ) {
        return { ok: false };
      }
      if (!matchesScopedCursorBinding(expected, expected)) {
        return { ok: false };
      }
      const offsetBytes = decodeOffsetPayload(encodedPayload, expected.scope);
      if (offsetBytes === null) {
        return { ok: false };
      }
      return { ok: true, offsetBytes };
    },
  };
}
