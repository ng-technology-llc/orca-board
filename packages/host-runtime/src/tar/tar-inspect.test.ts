import { expect, it } from "vitest";
import {
  createTarEntryInspector,
  createTarStreamParser,
  encodeTarArchiveBuffer,
  inspectTarBuffer,
} from "../index.ts";

const ENC = new TextEncoder();

function buildRawTarHeader(params: {
  readonly name: string;
  readonly typeflag: string;
  readonly size: number;
  readonly linkname?: string;
}): Uint8Array {
  const block = new Uint8Array(512);
  block.set(ENC.encode(params.name).subarray(0, 100), 0);
  block.set(ENC.encode("0000644\0"), 100);
  block.set(ENC.encode("0000000\0"), 108);
  block.set(ENC.encode("0000000\0"), 116);
  block.set(ENC.encode(`${params.size.toString(8).padStart(11, "0")}\0`), 124);
  block.set(ENC.encode("00000000000\0"), 136);
  block.fill(0x20, 148, 156);
  block[156] = params.typeflag.charCodeAt(0);
  if (params.linkname !== undefined) {
    block.set(ENC.encode(params.linkname).subarray(0, 100), 157);
  }
  block.set(ENC.encode("ustar\0"), 257);
  block.set(ENC.encode("00"), 263);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.set(ENC.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  return block;
}

function buildTarArchive(
  entries: readonly {
    readonly name: string;
    readonly typeflag: string;
    readonly content?: string;
    readonly linkname?: string;
  }[],
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    const body = ENC.encode(entry.content ?? "");
    chunks.push(
      buildRawTarHeader({
        name: entry.name,
        typeflag: entry.typeflag,
        size: body.length,
        ...(entry.linkname !== undefined ? { linkname: entry.linkname } : {}),
      }),
    );
    if (body.length > 0) {
      const paddedLen = Math.ceil(body.length / 512) * 512;
      const padded = new Uint8Array(paddedLen);
      padded.set(body);
      chunks.push(padded);
    }
  }
  chunks.push(new Uint8Array(1024));
  let total = 0;
  for (const c of chunks) total += c.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

it("accepts clean tar archives with root dir, files, and safe relative symlinks across arbitrary chunk boundaries", () => {
  const tar = buildTarArchive([
    { name: "./", typeflag: "5" },
    { name: "./bin/", typeflag: "5" },
    { name: "./bin/orca", typeflag: "0", content: "#!/bin/sh\n" },
    { name: "./app/node_modules/@orca/pkg", typeflag: "2", linkname: "../../packages/pkg" },
    { name: "./release-metadata.json", typeflag: "0", content: '{"releaseSeq":2}\n' },
  ]);
  const inspector = createTarEntryInspector();
  for (let i = 0; i < tar.length; i += 73) {
    inspector.push(tar.subarray(i, Math.min(i + 73, tar.length)));
  }
  const res = inspector.finish();
  expect(res).toMatchObject({ ok: true });
});

it("rejects duplicate normalized entries such as ./release-metadata.json shadowed by release-metadata.json", () => {
  const tar = buildTarArchive([
    { name: "./release-metadata.json", typeflag: "0", content: '{"releaseSeq":5}' },
    { name: "release-metadata.json", typeflag: "0", content: '{"releaseSeq":1}' },
  ]);
  expect(inspectTarBuffer(tar)).toMatchObject({
    ok: false,
    code: "TAR_DUPLICATE_ENTRY",
    path: "release-metadata.json",
  });
});

it("rejects .. traversal, absolute paths, hard links, devices, escaping symlinks, and symlink-prefix traversal", () => {
  expect(
    inspectTarBuffer(
      buildTarArchive([{ name: "../escape.txt", typeflag: "0", content: "x" }]),
    ),
  ).toMatchObject({ ok: false, code: "TAR_PATH_UNSAFE" });

  expect(
    inspectTarBuffer(
      buildTarArchive([{ name: "/etc/passwd", typeflag: "0", content: "x" }]),
    ),
  ).toMatchObject({ ok: false, code: "TAR_PATH_UNSAFE" });

  for (const badType of ["1", "3", "4", "6"]) {
    expect(
      inspectTarBuffer(
        buildTarArchive([
          { name: "bad-entry", typeflag: badType, linkname: "target" },
        ]),
      ),
    ).toMatchObject({ ok: false, code: "TAR_UNSUPPORTED_TYPE" });
  }

  expect(
    inspectTarBuffer(
      buildTarArchive([
        { name: "a/escape", typeflag: "2", linkname: "../../outside" },
      ]),
    ),
  ).toMatchObject({ ok: false, code: "TAR_SYMLINK_ESCAPE" });

  expect(
    inspectTarBuffer(
      buildTarArchive([
        { name: "alias", typeflag: "2", linkname: "." },
        { name: "alias/release-metadata.json", typeflag: "0", content: "{}" },
      ]),
    ),
  ).toMatchObject({ ok: false, code: "TAR_SYMLINK_TRAVERSAL" });
});

it("round-trips writer and streaming parser across short paths, ustar prefix paths, >255B PAX paths, and >100B PAX symlinks", () => {
  const prefixPath = `app/node_modules/.pnpm/${"segment-".repeat(12)}pkg/index.js`;
  const veryLongPath = `app/${"deep-dir-".repeat(28)}target.txt`;
  const longSymlinkTarget = `../${"nested-dir-".repeat(12)}index.js`;
  const rawBytes = encodeTarArchiveBuffer([
    { path: "bin", kind: "directory" },
    { path: "bin/orca", kind: "file", mode: 0o755, content: ENC.encode("#!/bin/sh\n") },
    { path: prefixPath, kind: "file", mode: 0o644, content: ENC.encode("export {};\n") },
    { path: veryLongPath, kind: "file", mode: 0o644, content: ENC.encode("deep-content") },
    { path: "bin/long-sym", kind: "symlink", linkTarget: longSymlinkTarget },
  ]);

  const parser = createTarStreamParser();
  const collected = new Map<string, Uint8Array[]>();
  for (let i = 0; i < rawBytes.length; i += 61) {
    const step = parser.push(rawBytes.subarray(i, Math.min(i + 61, rawBytes.length)));
    if (!step.ok) throw new Error(step.message);
    for (const ev of step.events) {
      if (ev.type === "entry_data") {
        const list = collected.get(ev.entry.normalizedPath) ?? [];
        list.push(ev.chunk);
        collected.set(ev.entry.normalizedPath, list);
      }
    }
  }
  const done = parser.finish();
  if (!done.ok) throw new Error(done.message);
  expect(done.entries.map((e) => e.normalizedPath)).toEqual([
    "bin",
    "bin/orca",
    prefixPath,
    veryLongPath,
    "bin/long-sym",
  ]);
  expect(done.entries[1]?.mode).toBe(0o755);
  expect(done.entries[4]?.linkTarget).toBe(longSymlinkTarget);
  const dec = new TextDecoder();
  const deepChunks = collected.get(veryLongPath) ?? [];
  const totalLen = deepChunks.reduce((acc, c) => acc + c.length, 0);
  const merged = new Uint8Array(totalLen);
  let off = 0;
  for (const c of deepChunks) {
    merged.set(c, off);
    off += c.length;
  }
  expect(dec.decode(merged)).toBe("deep-content");
});

it("rejects non-canonical ustar headers (GNU magic, non-zero mtime/uid, setuid bit, non-zero padding, truncated EOF)", () => {
  const gnuBlock = buildRawTarHeader({ name: "a.txt", typeflag: "0", size: 0 });
  gnuBlock.set(ENC.encode("ustar  \0"), 257);
  gnuBlock.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of gnuBlock) sum += b;
  gnuBlock.set(ENC.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  const gnuTar = new Uint8Array(1536);
  gnuTar.set(gnuBlock, 0);
  expect(inspectTarBuffer(gnuTar)).toMatchObject({ ok: false, code: "TAR_MALFORMED" });

  const nonZeroMtime = buildRawTarHeader({ name: "a.txt", typeflag: "0", size: 0 });
  nonZeroMtime.set(ENC.encode("00000000001\0"), 136);
  nonZeroMtime.fill(0x20, 148, 156);
  let sum2 = 0;
  for (const b of nonZeroMtime) sum2 += b;
  nonZeroMtime.set(ENC.encode(`${sum2.toString(8).padStart(6, "0")}\0 `), 148);
  const mtimeTar = new Uint8Array(1536);
  mtimeTar.set(nonZeroMtime, 0);
  expect(inspectTarBuffer(mtimeTar)).toMatchObject({ ok: false, code: "TAR_MALFORMED" });

  const setuidBlock = buildRawTarHeader({ name: "a.txt", typeflag: "0", size: 0 });
  setuidBlock.set(ENC.encode("0004755\0"), 100);
  setuidBlock.fill(0x20, 148, 156);
  let sum3 = 0;
  for (const b of setuidBlock) sum3 += b;
  setuidBlock.set(ENC.encode(`${sum3.toString(8).padStart(6, "0")}\0 `), 148);
  const setuidTar = new Uint8Array(1536);
  setuidTar.set(setuidBlock, 0);
  expect(inspectTarBuffer(setuidTar)).toMatchObject({ ok: false, code: "TAR_MALFORMED" });

  const valid = encodeTarArchiveBuffer([{ path: "a.txt", kind: "file", content: ENC.encode("hi") }]);
  valid[512 + 5] = 0x41;
  expect(inspectTarBuffer(valid)).toMatchObject({ ok: false, code: "TAR_MALFORMED" });

  const truncated = encodeTarArchiveBuffer([{ path: "a.txt", kind: "file", content: ENC.encode("hi") }]).subarray(0, 1536);
  expect(inspectTarBuffer(truncated)).toMatchObject({ ok: false, code: "TAR_MALFORMED" });
});
