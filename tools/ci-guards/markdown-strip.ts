const FENCED_CODE_OPEN_RE = /^\s{0,3}(`{3,}|~{3,})/u;

function matchInlineCodeEnd(text: string, openStart: number): number {
  let openEnd = openStart;
  while (openEnd < text.length && text[openEnd] === "`") {
    openEnd += 1;
  }
  const tickCount = openEnd - openStart;
  let pos = openEnd;
  while (pos < text.length && text[pos] !== "\n") {
    if (text[pos] !== "`") {
      pos += 1;
      continue;
    }
    let closeEnd = pos;
    while (closeEnd < text.length && text[closeEnd] === "`") {
      closeEnd += 1;
    }
    if (closeEnd - pos === tickCount) {
      return closeEnd;
    }
    pos = closeEnd;
  }
  return -1;
}

function isClosingFenceLine(
  line: string,
  fenceToken: string | undefined,
  activeChar: "`" | "~",
  activeLen: number,
): boolean {
  return (
    fenceToken !== undefined &&
    fenceToken[0] === activeChar &&
    fenceToken.length >= activeLen &&
    line.trim().length === fenceToken.length
  );
}

function skipFencedBlock(
  text: string,
  lineStart: number,
  openToken: string,
): number {
  const activeChar: "`" | "~" = openToken[0] === "~" ? "~" : "`";
  const activeLen = openToken.length;
  let cursor = text.indexOf("\n", lineStart);
  if (cursor === -1) return text.length;
  cursor += 1;
  while (cursor < text.length) {
    const nextNl = text.indexOf("\n", cursor);
    const lineEnd = nextNl === -1 ? text.length : nextNl;
    const line = text.slice(cursor, lineEnd);
    const closeToken = FENCED_CODE_OPEN_RE.exec(line)?.[1];
    cursor = nextNl === -1 ? text.length : nextNl + 1;
    if (isClosingFenceLine(line, closeToken, activeChar, activeLen)) {
      return cursor;
    }
  }
  return text.length;
}

function tryConsumeFenceAtLineStart(text: string, pos: number): number | null {
  if (pos !== 0 && text[pos - 1] !== "\n") {
    return null;
  }
  const nextNl = text.indexOf("\n", pos);
  const line = text.slice(pos, nextNl === -1 ? text.length : nextNl);
  const openFence = FENCED_CODE_OPEN_RE.exec(line)?.[1];
  return openFence === undefined ? null : skipFencedBlock(text, pos, openFence);
}

/**
 * 单遍从左到右剥离 Markdown 围栏代码块、行内反引号代码与 HTML 注释，
 * 防止代码区间里的 `<!--` / `-->` 吞掉正文，也防止注释里的孤立围栏吞掉后续正文。
 */
export function stripMarkdownCodeAndComments(rawBody: string): string {
  const normalized = rawBody.replace(/\r\n/gu, "\n");
  let out = "";
  let pos = 0;

  while (pos < normalized.length) {
    const afterFence = tryConsumeFenceAtLineStart(normalized, pos);
    if (afterFence !== null) {
      pos = afterFence;
      out += "\n";
      continue;
    }
    if (normalized[pos] === "`") {
      const codeEnd = matchInlineCodeEnd(normalized, pos);
      if (codeEnd !== -1) {
        pos = codeEnd;
        out += " ";
        continue;
      }
    }
    if (normalized.startsWith("<!--", pos)) {
      const commentEnd = normalized.indexOf("-->", pos + 4);
      pos = commentEnd === -1 ? normalized.length : commentEnd + 3;
      out += " ";
      continue;
    }
    out += normalized[pos] ?? "";
    pos += 1;
  }
  return out;
}
