import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { palette256ToHex, resolveCellStyle } from "./terminal-colors.ts";

function renderAndReadCell(ansi: string, col = 0) {
  const term = new Terminal({ cols: 40, rows: 4, allowProposedApi: false });
  return new Promise<ReturnType<typeof resolveCellStyle>>((done) => {
    term.write(ansi, () => {
      const cell = term.buffer.active.getLine(0)?.getCell(col);
      if (cell === undefined) throw new Error("missing cell");
      const resolved = resolveCellStyle(cell);
      term.dispose();
      done(resolved);
    });
  });
}

describe("terminal-colors", () => {
  it("maps 256-color cube and grayscale indices to exact hex values", () => {
    expect(palette256ToHex(196)).toBe("#ff0000");
    expect(palette256ToHex(21)).toBe("#0000ff");
    expect(palette256ToHex(46)).toBe("#00ff00");
    expect(palette256ToHex(173)).toBe("#d7875f");
    expect(palette256ToHex(244)).toBe("#808080");
    expect(palette256ToHex(232)).toBe("#080808");
    expect(palette256ToHex(255)).toBe("#eeeeee");
  });

  it("maps 16 ANSI colors to token CSS classes and preserves truecolor hex values", async () => {
    const ansi16 = await renderAndReadCell("\u001b[31;44mA\u001b[0m");
    expect(ansi16.className).toBe("terminal-fg-1 terminal-bg-4");
    expect(ansi16.fgHex).toBeNull();
    expect(ansi16.bgHex).toBeNull();

    const rgb = await renderAndReadCell("\u001b[1;3;38;2;255;140;0;48;2;90;170;255mB\u001b[0m");
    expect(rgb.className).toBe("terminal-bold terminal-italic");
    expect(rgb.fgHex).toBe("#ff8c00");
    expect(rgb.bgHex).toBe("#5aaaff");
  });

  it("swaps foreground and background cleanly under inverse video", async () => {
    const invDefault = await renderAndReadCell("\u001b[7m \u001b[0m");
    expect(invDefault.className).toBe("terminal-fg-inv-default terminal-bg-inv-default");
    expect(invDefault.hasVisibleStyle).toBe(true);

    const invAnsi = await renderAndReadCell("\u001b[7;31m \u001b[0m");
    expect(invAnsi.className).toBe("terminal-fg-inv-default terminal-bg-1");

    const invRgb = await renderAndReadCell("\u001b[7;38;2;0;200;0m \u001b[0m");
    expect(invRgb.className).toBe("terminal-fg-inv-default");
    expect(invRgb.bgHex).toBe("#00c800");
  });
});
