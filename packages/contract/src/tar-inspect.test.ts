import { expect, it } from "vitest";
import { createTarEntryInspector, inspectTarBuffer } from "./index.ts";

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
