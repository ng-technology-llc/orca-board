// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  computeClampedQuotePosition,
  trimCodeBlankEdgeLines,
} from "./ReplyQuoteButton.tsx";

describe("trimCodeBlankEdgeLines", () => {
  it("keeps leading indentation and internal blank lines while trimming blank outer lines", () => {
    expect(
      trimCodeBlankEdgeLines("\n   \n  if (ok) {\n\n    run();\n  }\n  \n"),
    ).toBe("  if (ok) {\n\n    run();\n  }");
  });

  it("normalizes CRLF and CR line endings", () => {
    expect(trimCodeBlankEdgeLines("\r\n  alpha();\r\n  beta();\r\n")).toBe(
      "  alpha();\n  beta();",
    );
  });

  it("returns empty string when only whitespace and blank lines are selected", () => {
    expect(trimCodeBlankEdgeLines("   \n\t\n  ")).toBe("");
  });
});

const mobileViewport = { left: 0, top: 0, width: 390, height: 844 };
const scrollerRect = new DOMRect(0, 56, 390, 680);
const buttonSize = { width: 76, height: 44 };

describe("computeClampedQuotePosition placement", () => {
  it("places button below selection and centered horizontally on 390px mobile viewport", () => {
    const pos = computeClampedQuotePosition({
      selectionRect: new DOMRect(120, 200, 150, 24),
      scrollerRect,
      viewport: mobileViewport,
      buttonSize,
    });
    expect(pos).toEqual({ top: 232, left: 157 });
  });

  it("clamps horizontal position inside viewport when selection touches left or right edge", () => {
    const leftEdge = computeClampedQuotePosition({
      selectionRect: new DOMRect(0, 200, 20, 20),
      scrollerRect,
      viewport: mobileViewport,
      buttonSize,
    });
    expect(leftEdge).toEqual({ top: 228, left: 8 });

    const rightEdge = computeClampedQuotePosition({
      selectionRect: new DOMRect(370, 200, 20, 20),
      scrollerRect,
      viewport: mobileViewport,
      buttonSize,
    });
    expect(rightEdge).toEqual({ top: 228, left: 306 });
  });

  it("keeps entire 44px button inside viewport when selection is near bottom edge", () => {
    const nearBottom = computeClampedQuotePosition({
      selectionRect: new DOMRect(100, 790, 120, 24),
      scrollerRect: new DOMRect(0, 56, 390, 788),
      viewport: mobileViewport,
      buttonSize,
    });
    expect(nearBottom).toEqual({ top: 792, left: 122 });
  });
});

describe("computeClampedQuotePosition visibility and visualViewport", () => {
  it("returns null when selection has scrolled completely outside visible scroller", () => {
    const scrolledAbove = computeClampedQuotePosition({
      selectionRect: new DOMRect(40, 20, 120, 20),
      scrollerRect,
      viewport: mobileViewport,
      buttonSize,
    });
    expect(scrolledAbove).toBeNull();

    const scrolledBelow = computeClampedQuotePosition({
      selectionRect: new DOMRect(40, 750, 120, 20),
      scrollerRect,
      viewport: mobileViewport,
      buttonSize,
    });
    expect(scrolledBelow).toBeNull();
  });

  it("respects visualViewport offset and shrunk height when soft keyboard is visible", () => {
    const pos = computeClampedQuotePosition({
      selectionRect: new DOMRect(100, 480, 120, 20),
      scrollerRect,
      viewport: { left: 0, top: 10, width: 390, height: 500 },
      buttonSize,
    });
    expect(pos).toEqual({ top: 458, left: 122 });
  });
});
