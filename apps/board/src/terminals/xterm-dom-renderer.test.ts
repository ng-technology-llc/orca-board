// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { createXtermDomRenderer, decodeBase64ToBytes } from "./xterm-dom-renderer.ts";

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return globalThis.btoa(binary);
}

describe("xterm-dom-renderer", () => {
  it("decodes base64 UTF-8 chunks without corrupting multi-byte characters", () => {
    const sample = "你好世界-orca";
    const bytes = decodeBase64ToBytes(toBase64(sample));
    expect(new TextDecoder().decode(bytes)).toBe(sample);
  });

  it("renders exact viewport rows, applies CSSOM colors without style tags, and follows resize/reset", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const renderer = createXtermDomRenderer(container);
    try {
      renderer.resetAndResize(12, 3);
      expect(container.querySelectorAll("style")).toHaveLength(0);
      expect(container.children).toHaveLength(3);

      renderer.writeBase64(toBase64("\u001b[48;2;255;80;80m  \u001b[0m\u001b[1mHi\u001b[0m\r\nRow2\r\nRow3\r\nRow4"));
      await waitFor(() => {
        expect(container.textContent).toContain("Row4");
      });
      expect(container.textContent).not.toContain("Hi");
      expect(container.children).toHaveLength(3);
      expect(document.querySelectorAll("style")).toHaveLength(0);

      renderer.resetAndResize(20, 2);
      renderer.writeBase64(toBase64("\u001b[38;2;255;140;0mFresh\u001b[0m"));
      await waitFor(() => {
        expect(container.textContent).toContain("Fresh");
      });
      expect(container.children).toHaveLength(2);
      const coloredSpan = container.querySelector("span");
      expect(coloredSpan?.style.color).toBeTruthy();
    } finally {
      renderer.dispose();
      container.remove();
    }
  });
});
