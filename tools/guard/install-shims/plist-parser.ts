export type PlistRecord = Readonly<Record<string, readonly string[]>>;

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/gu, (match, hex, dec, named) => {
    if (typeof hex === "string") return String.fromCodePoint(Number.parseInt(hex, 16));
    if (typeof dec === "string") return String.fromCodePoint(Number.parseInt(dec, 10));
    switch (named) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        return match;
    }
  });
}

function extractPlistBody(xml: string): string | null {
  const match = /<plist\b[^>]*>([\s\S]*?)<\/plist>/u.exec(xml);
  return match?.[1]?.trim() ?? null;
}

function parseStringArrayBody(arrayBody: string): readonly string[] | null {
  const values: string[] = [];
  const tokenRe = /<string>([\s\S]*?)<\/string>|<string\s*\/>/gu;
  let lastIndex = 0;
  for (const match of arrayBody.matchAll(tokenRe)) {
    if (arrayBody.slice(lastIndex, match.index).trim().length > 0) return null;
    values.push(decodeXmlEntities(match[1] ?? ""));
    lastIndex = match.index + match[0].length;
  }
  return arrayBody.slice(lastIndex).trim().length > 0 ? null : values;
}

function parseDictEntryValue(
  body: string,
  startPos: number,
): { readonly values: readonly string[]; readonly nextPos: number } | null {
  const rest = body.slice(startPos);
  const leadingWs = /^\s*/u.exec(rest)?.[0].length ?? 0;
  const offset = startPos + leadingWs;
  const slice = body.slice(offset);

  const emptyArray = /^<array\s*\/>/u.exec(slice);
  if (emptyArray !== null) return { values: [], nextPos: offset + emptyArray[0].length };

  const arrayMatch = /^<array>([\s\S]*?)<\/array>/u.exec(slice);
  if (arrayMatch !== null) {
    const parsed = parseStringArrayBody(arrayMatch[1] ?? "");
    return parsed === null ? null : { values: parsed, nextPos: offset + arrayMatch[0].length };
  }

  const stringMatch = /^<string>([\s\S]*?)<\/string>/u.exec(slice);
  if (stringMatch !== null) {
    return {
      values: [decodeXmlEntities(stringMatch[1] ?? "")],
      nextPos: offset + stringMatch[0].length,
    };
  }
  return null;
}

function parseDictBody(dictBody: string): PlistRecord | null {
  const result: Record<string, readonly string[]> = {};
  let pos = 0;
  while (pos < dictBody.length) {
    const remaining = dictBody.slice(pos);
    if (remaining.trim().length === 0) break;
    const keyMatch = /^\s*<key>([\s\S]*?)<\/key>/u.exec(remaining);
    if (keyMatch === null) return null;
    const key = decodeXmlEntities(keyMatch[1] ?? "");
    const valueParsed = parseDictEntryValue(dictBody, pos + keyMatch[0].length);
    if (valueParsed === null) return null;
    result[key] = valueParsed.values;
    pos = valueParsed.nextPos;
  }
  return result;
}

export function parsePlistDict(
  xml: string,
): { readonly ok: true; readonly record: PlistRecord } | { readonly ok: false; readonly reason: string } {
  const body = extractPlistBody(xml);
  if (body === null) return { ok: false, reason: "目录服务 plist 缺少根节点" };
  const dictMatch = /^<dict>([\s\S]*?)<\/dict>$/u.exec(body);
  if (dictMatch === null) return { ok: false, reason: "目录服务 plist 根节点不是 dict" };
  const parsed = parseDictBody(dictMatch[1] ?? "");
  return parsed === null
    ? { ok: false, reason: "目录服务 plist 字典结构无法解析" }
    : { ok: true, record: parsed };
}

export function parsePlistRecordArray(
  xml: string,
): { readonly ok: true; readonly records: readonly PlistRecord[] } | { readonly ok: false; readonly reason: string } {
  const body = extractPlistBody(xml);
  if (body === null) return { ok: false, reason: "目录服务 plist 缺少根节点" };
  if (/^<array\s*\/>$/u.test(body)) return { ok: true, records: [] };
  const arrayMatch = /^<array>([\s\S]*?)<\/array>$/u.exec(body);
  if (arrayMatch === null) return { ok: false, reason: "目录服务 plist 根节点不是 array" };

  const inner = arrayMatch[1] ?? "";
  const records: PlistRecord[] = [];
  let lastIndex = 0;
  for (const match of inner.matchAll(/<dict>([\s\S]*?)<\/dict>/gu)) {
    if (inner.slice(lastIndex, match.index).trim().length > 0) {
      return { ok: false, reason: "目录服务 plist 数组包含未识别节点" };
    }
    const parsed = parseDictBody(match[1] ?? "");
    if (parsed === null) return { ok: false, reason: "目录服务 plist 字典项无法解析" };
    records.push(parsed);
    lastIndex = match.index + match[0].length;
  }
  if (inner.slice(lastIndex).trim().length > 0) {
    return { ok: false, reason: "目录服务 plist 数组尾部包含未识别节点" };
  }
  return { ok: true, records };
}
