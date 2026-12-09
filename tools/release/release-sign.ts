import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { formatUnknownError, runCliIfMain } from "../quality/check-shared.ts";
import { readAndValidatePinnedPublicKey } from "./signing/crypto.ts";
import { runReleaseSignGitHubTag } from "./signing/sign-github.ts";
import { runReleaseKeygen, runReleaseSignDirectory } from "./signing/sign-ops.ts";

const DEFAULT_REPO_ROOT = resolve(import.meta.dirname, "../..");

async function handleKeygen(args: readonly string[], repoRoot: string): Promise<void> {
  const parsed = parseArgs({
    args: [...args],
    options: {
      "private-key": { type: "string" },
      "public-key": { type: "string" },
      force: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const res = await runReleaseKeygen({
    repoRoot,
    ...(parsed.values["private-key"] !== undefined
      ? { privateKeyPath: parsed.values["private-key"] }
      : {}),
    ...(parsed.values["public-key"] !== undefined
      ? { publicKeyPath: parsed.values["public-key"] }
      : {}),
    force: parsed.values.force,
  });
  process.stdout.write(
    [
      "已生成交办人发版盖章钥匙（Ed25519，密码保护）：",
      `  私钥（仅留本机，权限 0600，绝不提交）：${res.privateKeyPath}`,
      `  公钥（提交到仓库）：${res.publicKeyPath}`,
      `  公钥 SHA-256 指纹：${res.fingerprintHex}`,
      "",
      "下一步：备份好私钥与密码，然后将公钥文件提交到仓库主干。",
      "",
    ].join("\n"),
  );
}

function parseSignArgs(args: readonly string[]) {
  const parsed = parseArgs({
    args: [...args],
    options: {
      dir: { type: "string" },
      tag: { type: "string" },
      repo: { type: "string" },
      "private-key": { type: "string" },
      "public-key": { type: "string" },
      "no-publish": { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const { dir, tag } = parsed.values;
  if ((dir === undefined && tag === undefined) || (dir !== undefined && tag !== undefined)) {
    throw new Error("sign 子命令必须二选一指定 --dir <目录> 或 --tag <vX.Y.Z>。");
  }
  return {
    dir,
    tag,
    repo: parsed.values.repo,
    privateKeyPath: parsed.values["private-key"],
    publicKeyPath: parsed.values["public-key"],
    publish: !parsed.values["no-publish"],
  };
}

async function handleSign(args: readonly string[], repoRoot: string): Promise<void> {
  const parsed = parseSignArgs(args);
  const common = {
    repoRoot,
    ...(parsed.privateKeyPath !== undefined
      ? { privateKeyPath: parsed.privateKeyPath }
      : {}),
    ...(parsed.publicKeyPath !== undefined
      ? { publicKeyPath: parsed.publicKeyPath }
      : {}),
  };
  const result =
    parsed.dir !== undefined
      ? await runReleaseSignDirectory({ ...common, artifactsDir: resolve(parsed.dir) })
      : await runReleaseSignGitHubTag({
          ...common,
          tag: parsed.tag ?? "",
          ...(parsed.repo !== undefined ? { repo: parsed.repo } : {}),
          publish: parsed.publish,
        });
  process.stdout.write(
    `${JSON.stringify(
      {
        tag: result.manifest.tag,
        releaseSeq: result.manifest.releaseSeq,
        keyFingerprint: result.fingerprintHex,
        manifestSha256: result.signature.manifestSha256,
        published: parsed.dir === undefined ? parsed.publish : false,
      },
      null,
      2,
    )}\n`,
  );
}

async function handleFingerprint(args: readonly string[], repoRoot: string): Promise<void> {
  const parsed = parseArgs({
    args: [...args],
    options: { "public-key": { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const key = await readAndValidatePinnedPublicKey(
    repoRoot,
    parsed.values["public-key"],
  );
  process.stdout.write(`${key.fingerprintHex}\n`);
}

function stripLeadingDoubleDash(args: readonly string[]): readonly string[] {
  return args[0] === "--" ? args.slice(1) : args;
}

async function runCli(): Promise<void> {
  const [subcommand, ...rawRest] = process.argv.slice(2);
  const rest = stripLeadingDoubleDash(rawRest);
  if (subcommand === "keygen") {
    await handleKeygen(rest, DEFAULT_REPO_ROOT);
    return;
  }
  if (subcommand === "sign") {
    await handleSign(rest, DEFAULT_REPO_ROOT);
    return;
  }
  if (subcommand === "fingerprint") {
    await handleFingerprint(rest, DEFAULT_REPO_ROOT);
    return;
  }
  throw new Error("用法：node tools/release/release-sign.ts <keygen|sign|fingerprint> [选项]");
}

runCliIfMain(import.meta.url, "交办人发版盖章", () =>
  runCli().catch((err: unknown) => {
    process.stderr.write(`交办人发版盖章失败：${formatUnknownError(err)}\n`);
    process.exitCode = 1;
  }),
);
