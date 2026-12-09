export interface ParsedCliFlags {
  readonly values: ReadonlyMap<string, string>;
}

export function parseFlagArgs(argv: readonly string[]): ParsedCliFlags {
  const values = new Map<string, string>();
  for (let idx = 0; idx < argv.length; idx += 1) {
    const token = argv[idx];
    if (token === undefined || !token.startsWith("--")) {
      throw new Error(`未识别参数 "${token ?? ""}"`);
    }
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      values.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
      continue;
    }
    const nextVal = argv[idx + 1];
    if (nextVal === undefined || nextVal.startsWith("--")) {
      throw new Error(`参数 ${token} 缺少取值`);
    }
    values.set(token.slice(2), nextVal);
    idx += 1;
  }
  return { values };
}

export function requirePositiveIntFlag(
  values: ReadonlyMap<string, string>,
  name: string,
): number {
  const raw = values.get(name);
  if (raw === undefined || !/^[1-9]\d*$/u.test(raw)) {
    throw new Error(`参数 --${name} 必须是正整数，当前为 "${raw ?? ""}"`);
  }
  return Number(raw);
}
