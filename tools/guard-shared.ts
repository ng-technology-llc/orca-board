import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runCliIfMain } from "./check-shared.ts";
import { SCAN_GIT_USAGE, runScanGitCli } from "./guard/scan-git-cli.ts";

export { parseDiffAddedLines, parseDiffEntries } from "./guard/diff-parser.ts";
export {
  checkPrivateConfigReadable,
  findRealBinary,
  hasExecutableCommand,
  isExecutableFile,
  verifyGitBinary,
} from "./guard/fs-binary.ts";
export {
  extractGitCommitFiles,
  extractGitStagedFiles,
  extractPrePushFiles,
} from "./guard/git-extract.ts";
export { runGitleaksStdin } from "./guard/gitleaks-runner.ts";
export { buildScanPayload, normalizeLineForScan } from "./guard/payload.ts";
export {
  ArgvSchema,
  DEFAULT_GIT_GITLEAKS_TIMEOUT_MS,
  MAX_WRAPPER_DEPTH,
  PrePushUpdateSchema,
  formatUnknownError,
  isIgnorableFsProbeError,
  isZeroSha,
  parsePrePushUpdates,
  readStreamToBuffer,
  redactHomePrefix,
  resolvePrivateConfigPath,
  type GitleaksFinding,
  type GitleaksScanOutcome,
  type PrePushUpdate,
  type ScanSourceLine,
} from "./guard/types.ts";
export { scanLinesWithGitleaks, scanVirtualFilesWithGitleaks } from "./guard/virtual-scan.ts";

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url));

async function runCli(): Promise<void> {
  const [subcmd, ...rest] = process.argv.slice(2);
  if (subcmd !== "scan-git") {
    process.stderr.write(SCAN_GIT_USAGE);
    process.exitCode = 1;
    return;
  }
  process.exitCode = await runScanGitCli(rest, TOOLS_DIR);
}

runCliIfMain(import.meta.url, "防泄露扫描", runCli);
