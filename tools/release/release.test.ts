import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import {
  RELEASE_MANIFEST_FILENAME,
  RELEASE_SIGNATURE_FILENAME,
  RELEASE_TARGETS,
  buildReleaseSigningPayload,
  formatReleaseArchiveFilename,
  serializeReleaseManifest,
  serializeReleaseSignatureFile,
  type ReleaseManifest,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import {
  isExcludedFromReleaseCopy,
  renderOrcaLauncherScript,
} from "./bundle.ts";
import {
  assertEncryptedPrivateKeyPem,
  assertNotInAiTerminal,
  generateEncryptedEd25519KeyPair,
  isInsideAiTerminal,
  parseEd25519SpkiPublicKey,
  signCanonicalManifestWithEncryptedKey,
} from "./crypto-helpers.ts";
import { findHighestPublishedReleaseSeq } from "./github-release.ts";
import {
  formatOfficialNodeArchiveName,
  parseNodeShasumsText,
} from "./node-dist.ts";

function makeSampleManifest(releaseSeq = 1, version = "0.1.0"): ReleaseManifest {
  const nodeVersion = "26.13.1";
  return {
    schemaVersion: 1,
    version,
    releaseSeq,
    tag: `v${version}`,
    commitSha: "a".repeat(40),
    publishedAt: "2026-12-07T08:00:00.000Z",
    nodeVersion,
    artifacts: RELEASE_TARGETS.map((target, idx) => ({
      target,
      filename: formatReleaseArchiveFilename(version, target),
      sha256: String(idx + 1).repeat(64),
      sizeBytes: 4096 + idx,
      nodeVersion,
    })),
  };
}

it("blocks AI terminal environments via HC_TERMINAL_ID, HC_TERMINAL_SOCKET, and HC_SCOPE", () => {
  expect(isInsideAiTerminal({})).toBe(false);
  expect(isInsideAiTerminal({ HC_TERMINAL_ID: "t1" })).toBe(true);
  expect(isInsideAiTerminal({ HC_TERMINAL_SOCKET: "/tmp/hc.sock" })).toBe(true);
  expect(isInsideAiTerminal({ HC_SCOPE: "worker" })).toBe(true);
  expect(() => {
    assertNotInAiTerminal("release:sign", { HC_TERMINAL_ID: "t3w" });
  }).toThrow("AI 终端");
});

it("generates passphrase-encrypted Ed25519 keypairs, rejects plaintext keys, and signs canonical manifests", () => {
  expect(() => generateEncryptedEd25519KeyPair("too-short")).toThrow("12");

  const kp = generateEncryptedEd25519KeyPair("strong-test-passphrase-2026");
  expect(parseEd25519SpkiPublicKey(kp.publicKeyPem).fingerprintHex).toBe(
    kp.fingerprintHex,
  );

  const plaintextKp = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  expect(() => {
    assertEncryptedPrivateKeyPem(plaintextKp.privateKey);
  }).toThrow("加密 PEM");

  const manifestText = serializeReleaseManifest(makeSampleManifest(1, "0.1.0"));
  const signed = signCanonicalManifestWithEncryptedKey({
    manifestText,
    encryptedPrivateKeyPem: kp.encryptedPrivateKeyPem,
    passphrase: "strong-test-passphrase-2026",
    expectedPublicKeyPem: kp.publicKeyPem,
  });
  expect(signed.signature.algorithm).toBe("ed25519");
  expect(signed.signature.keyFingerprint).toBe(kp.fingerprintHex);

  expect(() =>
    signCanonicalManifestWithEncryptedKey({
      manifestText,
      encryptedPrivateKeyPem: kp.encryptedPrivateKeyPem,
      passphrase: "wrong-passphrase-value",
      expectedPublicKeyPem: kp.publicKeyPem,
    }),
  ).toThrow();

  const otherKp = generateEncryptedEd25519KeyPair("another-strong-passphrase-99");
  expect(() =>
    signCanonicalManifestWithEncryptedKey({
      manifestText,
      encryptedPrivateKeyPem: kp.encryptedPrivateKeyPem,
      passphrase: "strong-test-passphrase-2026",
      expectedPublicKeyPem: otherKp.publicKeyPem,
    }),
  ).toThrow("指纹");
});

it("parses Node.js official SHASUMS256.txt and filters release copy paths cleanly", () => {
  const sample = [
    `${"a".repeat(64)}  node-v26.13.1-linux-x64.tar.xz`,
    `${"b".repeat(64)}  node-v26.13.1-darwin-arm64.tar.xz`,
    "not-a-valid-line",
    "",
  ].join("\n");
  const parsed = parseNodeShasumsText(sample);
  expect(parsed.get(formatOfficialNodeArchiveName("26.13.1", "linux-x64"))).toBe(
    "a".repeat(64),
  );
  expect(parsed.get(formatOfficialNodeArchiveName("26.13.1", "darwin-arm64"))).toBe(
    "b".repeat(64),
  );

  expect(isExcludedFromReleaseCopy("src/bin.ts")).toBe(false);
  expect(isExcludedFromReleaseCopy("src/defaults.toml")).toBe(false);
  expect(isExcludedFromReleaseCopy("src/release/release-signing.pub.pem")).toBe(false);
  expect(isExcludedFromReleaseCopy("src/bin.test.ts")).toBe(true);
  expect(isExcludedFromReleaseCopy("src/foo.integration.test.ts")).toBe(true);
  expect(isExcludedFromReleaseCopy("src/board-test-fixture.ts")).toBe(true);
  expect(isExcludedFromReleaseCopy("node_modules/hono/index.js")).toBe(true);

  const launcher = renderOrcaLauncherScript();
  expect(launcher.startsWith("#!/bin/sh\n")).toBe(true);
  expect(launcher).toContain('exec "$SCRIPT_DIR/node"');
});

interface Ed25519Pair {
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
}

function signManifestWithKey(
  manifestText: string,
  kp: Ed25519Pair,
): string {
  const manifestSha256 = createHash("sha256").update(manifestText, "utf8").digest("hex");
  const fp = createHash("sha256")
    .update(kp.publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  return serializeReleaseSignatureFile({
    schemaVersion: 1,
    algorithm: "ed25519",
    keyFingerprint: fp,
    manifestSha256,
    signatureBase64: sign(
      null,
      Buffer.from(buildReleaseSigningPayload(manifestText), "utf8"),
      kp.privateKey,
    ).toString("base64"),
    signedAt: "2026-12-07T08:05:00.000Z",
  });
}

function createSignedReleasesFetch(kp: Ed25519Pair): typeof fetch {
  const m1 = serializeReleaseManifest(makeSampleManifest(2, "0.2.0"));
  const s1 = signManifestWithKey(m1, kp);
  const m2 = serializeReleaseManifest(makeSampleManifest(5, "0.5.0"));
  const s2 = signManifestWithKey(m2, kp);
  const assetsByUrl = new Map<string, string>([
    ["https://example.test/m1.json", m1],
    ["https://example.test/s1.json", s1],
    ["https://example.test/m2.json", m2],
    ["https://example.test/s2.json", s2],
  ]);
  const listJson = JSON.stringify([
    {
      tag_name: "v0.9.0",
      draft: true,
      prerelease: false,
      assets: [{ name: RELEASE_MANIFEST_FILENAME, browser_download_url: "https://example.test/draft.json" }],
    },
    {
      tag_name: "v0.2.0",
      draft: false,
      prerelease: false,
      assets: [
        { name: RELEASE_MANIFEST_FILENAME, browser_download_url: "https://example.test/m1.json" },
        { name: RELEASE_SIGNATURE_FILENAME, browser_download_url: "https://example.test/s1.json" },
      ],
    },
    {
      tag_name: "v0.5.0",
      draft: false,
      prerelease: false,
      assets: [
        { name: RELEASE_MANIFEST_FILENAME, browser_download_url: "https://example.test/m2.json" },
        { name: RELEASE_SIGNATURE_FILENAME, browser_download_url: "https://example.test/s2.json" },
      ],
    },
  ]);
  return (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/releases?")) {
      return Promise.resolve(new Response(listJson, { status: 200 }));
    }
    const body = assetsByUrl.get(url);
    return Promise.resolve(
      body !== undefined
        ? new Response(body, { status: 200 })
        : new Response("not found", { status: 404 }),
    );
  };
}

it("computes highest published release sequence while skipping draft releases and verifying signed manifests", async () => {
  const kp = generateKeyPairSync("ed25519");
  const pinnedPub = parseEd25519SpkiPublicKey(
    kp.publicKey.export({ type: "spki", format: "pem" }),
  );
  const highest = await findHighestPublishedReleaseSeq({
    repo: "ng-technology-llc/orca-board",
    pinnedPublicKey: pinnedPub,
    fetchImpl: createSignedReleasesFetch(kp),
  });
  expect(highest).toBe(5);
});
