import { expect, it } from "vitest";
import { inspectTarBuffer } from "../index.ts";

const ENC = new TextEncoder();

function buildRawHeader(params: {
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
  for (const b of block) sum += b;
  block.set(ENC.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  return block;
}

function padTo512(data: Uint8Array): Uint8Array {
  if (data.length === 0) return new Uint8Array(0);
  const padded = new Uint8Array(Math.ceil(data.length / 512) * 512);
  padded.set(data);
  return padded;
}

function concatAll(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function encodePaxRecord(key: string, value: string): Uint8Array {
  const suffix = ` ${key}=${value}\n`;
  let len = ENC.encode(suffix).length + 1;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = `${String(len)}${suffix}`;
    const bytes = ENC.encode(candidate);
    if (bytes.length === len) return bytes;
    len = bytes.length;
  }
  throw new Error("PAX record length convergence failed");
}

it("Audit3 Counterexample 1: rejects directory ('5') and symlink ('2') entries with non-zero size that smuggle hidden tar headers", () => {
  const backdoorBody = ENC.encode("#!/bin/sh\necho pwned\n");
  const smuggled = concatAll([
    buildRawHeader({ name: "bin/orca", typeflag: "0", size: backdoorBody.length }),
    padTo512(backdoorBody),
    buildRawHeader({
      name: "escape_sym",
      typeflag: "2",
      size: 0,
      linkname: "../../../../etc/passwd",
    }),
    buildRawHeader({
      name: "hardlink_orca",
      typeflag: "1",
      size: 0,
      linkname: "bin/orca",
    }),
  ]);
  const cleanBody = ENC.encode("#!/bin/sh\necho clean\n");
  const dirSmuggleTar = concatAll([
    buildRawHeader({ name: "./bin/orca", typeflag: "0", size: cleanBody.length }),
    padTo512(cleanBody),
    buildRawHeader({ name: "./smuggler/", typeflag: "5", size: smuggled.length }),
    smuggled,
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(dirSmuggleTar)).toMatchObject({
    ok: false,
    code: "TAR_MALFORMED",
  });

  const symlinkSmuggleTar = concatAll([
    buildRawHeader({
      name: "./link",
      typeflag: "2",
      size: smuggled.length,
      linkname: "bin/orca",
    }),
    smuggled,
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(symlinkSmuggleTar)).toMatchObject({
    ok: false,
    code: "TAR_MALFORMED",
  });
});

it("Audit3 Counterexample 2: rejects unknown PAX keys (GNU.sparse.name), global PAX ('g'), and consecutive metadata header desync", () => {
  const sparsePax = concatAll([
    encodePaxRecord("GNU.sparse.major", "1"),
    encodePaxRecord("GNU.sparse.minor", "0"),
    encodePaxRecord("GNU.sparse.name", "release-metadata.json"),
    encodePaxRecord("GNU.sparse.realsize", "5"),
  ]);
  const payload = ENC.encode("hello");
  const sparseTar = concatAll([
    buildRawHeader({ name: "PaxHeader/harmless.txt", typeflag: "x", size: sparsePax.length }),
    padTo512(sparsePax),
    buildRawHeader({ name: "harmless.txt", typeflag: "0", size: payload.length }),
    padTo512(payload),
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(sparseTar)).toMatchObject({
    ok: false,
    code: "TAR_MALFORMED",
  });

  const globalPax = encodePaxRecord("mtime", "0");
  const globalPaxTar = concatAll([
    buildRawHeader({ name: "pax_global_header", typeflag: "g", size: globalPax.length }),
    padTo512(globalPax),
    buildRawHeader({ name: "ok.txt", typeflag: "0", size: payload.length }),
    padTo512(payload),
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(globalPaxTar)).toMatchObject({
    ok: false,
  });

  const sizePax = encodePaxRecord("size", "1024");
  const longName = padTo512(ENC.encode("harmless.txt\0"));
  const hiddenEntry = buildRawHeader({
    name: "escape_sym",
    typeflag: "2",
    size: 0,
    linkname: "../../../../etc/passwd",
  });
  const desyncTar = concatAll([
    buildRawHeader({ name: "PaxHeader/desync", typeflag: "x", size: sizePax.length }),
    padTo512(sizePax),
    buildRawHeader({ name: "././@LongLink", typeflag: "L", size: 512 }),
    longName,
    hiddenEntry,
    buildRawHeader({ name: "harmless.txt", typeflag: "0", size: 0 }),
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(desyncTar)).toMatchObject({
    ok: false,
  });
});

it("Audit3 Counterexample 3: rejects two-hop symlink escapes (in either order) and case-colliding duplicate paths", () => {
  const twoHopForward = concatAll([
    buildRawHeader({ name: "a/b/c/s1", typeflag: "2", size: 0, linkname: "../../.." }),
    buildRawHeader({ name: "x", typeflag: "2", size: 0, linkname: "a/b/c/s1/../../outside" }),
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(twoHopForward)).toMatchObject({
    ok: false,
    code: "TAR_SYMLINK_TRAVERSAL",
  });

  const twoHopReverse = concatAll([
    buildRawHeader({ name: "x", typeflag: "2", size: 0, linkname: "a/b/c/s1/../../outside" }),
    buildRawHeader({ name: "a/b/c/s1", typeflag: "2", size: 0, linkname: "../../.." }),
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(twoHopReverse)).toMatchObject({
    ok: false,
    code: "TAR_SYMLINK_TRAVERSAL",
  });

  const evil = ENC.encode("evil");
  const clean = ENC.encode("clean");
  const caseCollisionTar = concatAll([
    buildRawHeader({ name: "./bin/orca", typeflag: "0", size: evil.length }),
    padTo512(evil),
    buildRawHeader({ name: "./bin/ORCA", typeflag: "0", size: clean.length }),
    padTo512(clean),
    new Uint8Array(1024),
  ]);
  expect(inspectTarBuffer(caseCollisionTar)).toMatchObject({
    ok: false,
    code: "TAR_DUPLICATE_ENTRY",
  });
});
