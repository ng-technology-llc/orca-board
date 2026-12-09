import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runReleaseKeygen } from "./sign-ops.ts";

// Acceptance for issue #182, success criterion 1 (release:keygen path):
// keygen must behave the same with or without herdr-core terminal variables.

const FAKE_PASS = "acceptance-pass-182-keygen";

const TERMINAL_VAR_NAMES = [
  "HC_TERMINAL_ID",
  "HC_TERMINAL_SOCKET",
  "HC_SCOPE",
] as const;

type TerminalVarName = (typeof TERMINAL_VAR_NAMES)[number];

const FAKE_TERMINAL_VALUES: Readonly<Record<TerminalVarName, string>> = {
  HC_TERMINAL_ID: "acceptance-terminal-182",
  HC_TERMINAL_SOCKET: "/nonexistent/acceptance-182/hc.sock",
  HC_SCOPE: "acceptance-scope-182",
};

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  // Start every case from "no terminal variable", whatever terminal runs the suite.
  for (const name of TERMINAL_VAR_NAMES) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function runKeygenInTempDirs() {
  const repoDir = await makeTempDir("orca-182-keygen-repo-");
  const keyHome = await makeTempDir("orca-182-keygen-home-");
  const privPath = join(keyHome, "release-keys", "release-signing.key.pem");
  const pubPath = join(repoDir, "apps", "cli", "src", "release", "release-signing.pub.pem");
  const outcome = await runReleaseKeygen({
    repoRoot: repoDir,
    privateKeyPath: privPath,
    publicKeyPath: pubPath,
    promptPassphrase: () => Promise.resolve(FAKE_PASS),
  }).then(
    () => ({ ok: true as const, message: "" }),
    (err: unknown) => ({ ok: false as const, message: String(err) }),
  );
  return { privPath, pubPath, outcome };
}

async function generatedKeyPairSignsAndVerifies(
  privPath: string,
  pubPath: string,
): Promise<boolean> {
  const privateKey = createPrivateKey({
    key: await readFile(privPath, "utf8"),
    passphrase: FAKE_PASS,
  });
  const publicKey = createPublicKey(await readFile(pubPath, "utf8"));
  const probe = Buffer.from("issue-182 keygen acceptance probe", "utf8");
  return verify(null, probe, publicKey, sign(null, probe, privateKey));
}

describe("#182 criterion 1 / release:keygen (generate signing key)", () => {
  it("baseline without terminal variables: key pair is generated and signs/verifies with the public key", async () => {
    const { privPath, pubPath, outcome } = await runKeygenInTempDirs();
    expect(outcome).toEqual({ ok: true, message: "" });
    expect(await generatedKeyPairSignsAndVerifies(privPath, pubPath)).toBe(true);
  });

  it.each(TERMINAL_VAR_NAMES)(
    "with only %s set: still generates the key pair (no AI-terminal refusal) and it signs/verifies with the public key",
    async (name) => {
      vi.stubEnv(name, FAKE_TERMINAL_VALUES[name]);
      const { privPath, pubPath, outcome } = await runKeygenInTempDirs();
      expect(outcome.message).not.toContain("拒绝在 AI 终端里执行");
      expect(outcome).toEqual({ ok: true, message: "" });
      expect(await generatedKeyPairSignsAndVerifies(privPath, pubPath)).toBe(true);
    },
  );
});
