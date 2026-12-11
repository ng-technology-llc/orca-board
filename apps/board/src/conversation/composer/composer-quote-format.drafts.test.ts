import { describe, expect, it } from "vitest";
import {
  appendComposerQuote,
  removeComposerQuoteAt,
  removeSentComposerQuotes,
  updateQuoteListForKey,
  type ComposerQuote,
} from "./composer-quote-format.ts";

describe("composer quote draft helpers", () => {
  it("appends quotes in order with distinct object identities", () => {
    const input: ComposerQuote = { text: "same text", fromCode: false };
    const one = appendComposerQuote([], input);
    const two = appendComposerQuote(one, input);

    expect(two).toEqual([
      { text: "same text", fromCode: false },
      { text: "same text", fromCode: false },
    ]);
    expect(two[0]).not.toBe(input);
    expect(two[0]).not.toBe(two[1]);
  });

  it("removes a quote by index and leaves list untouched on out-of-range index", () => {
    const first: ComposerQuote = { text: "first", fromCode: false };
    const second: ComposerQuote = { text: "const x = 1;", fromCode: true };
    const list = [first, second] as const;

    expect(removeComposerQuoteAt(list, -1)).toBe(list);
    expect(removeComposerQuoteAt(list, 2)).toBe(list);
    expect(removeComposerQuoteAt(list, 0)).toEqual([second]);
  });

  it("removes only the sent snapshot even when an identical quote is appended mid-flight", () => {
    const initial = appendComposerQuote(
      appendComposerQuote([], { text: "duplicate line", fromCode: false }),
      { text: "code()", fromCode: true },
    );
    const sentSnapshot = [...initial];
    const withNew = appendComposerQuote(initial, { text: "duplicate line", fromCode: false });

    const remaining = removeSentComposerQuotes(withNew, sentSnapshot);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toEqual({ text: "duplicate line", fromCode: false });
    expect(remaining[0]).toBe(withNew[2]);
  });

  it("isolates quotes per key and deletes key entry once empty", () => {
    const q1: ComposerQuote = { text: "alpha", fromCode: false };
    const q2: ComposerQuote = { text: "beta", fromCode: true };
    let map: ReadonlyMap<string, readonly ComposerQuote[]> = new Map();

    map = updateQuoteListForKey(map, "m1:t1", (prev) => appendComposerQuote(prev, q1));
    map = updateQuoteListForKey(map, "m1:t2", (prev) => appendComposerQuote(prev, q2));
    expect(map.get("m1:t1")).toEqual([q1]);
    expect(map.get("m1:t2")).toEqual([q2]);

    const unchanged = updateQuoteListForKey(map, "m1:t1", (prev) => removeComposerQuoteAt(prev, 9));
    expect(unchanged).toBe(map);

    const afterClear = updateQuoteListForKey(map, "m1:t1", (prev) =>
      removeSentComposerQuotes(prev, prev),
    );
    expect(afterClear.has("m1:t1")).toBe(false);
    expect(afterClear.get("m1:t2")).toEqual([q2]);
  });
});
