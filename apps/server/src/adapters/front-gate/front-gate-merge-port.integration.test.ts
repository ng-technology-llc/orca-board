import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GithubRepoSlugSchema, parseJson } from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createFrontGateMergePort } from "./front-gate-merge-port.ts";

const REPO = GithubRepoSlugSchema.parse("acme/demo");
const HEAD_SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop() ?? "", { recursive: true, force: true });
});

function writeFakeGh(scriptBody: string): {
  readonly ghBin: string;
  readonly argsLog: string;
  readonly stdinLog: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "orca-merge-port-gh-"));
  tempDirs.push(dir);
  const ghBin = join(dir, "gh");
  const argsLog = join(dir, "args.log");
  const stdinLog = join(dir, "stdin.log");
  writeFileSync(
    ghBin,
    `#!/bin/sh\nARGS_LOG="${argsLog}"\nSTDIN_LOG="${stdinLog}"\nprintf "%s\\n" "$*" >> "$ARGS_LOG"\n${scriptBody}\n`,
  );
  chmodSync(ghBin, 0o755);
  return { ghBin, argsLog, stdinLog };
}

describe("FrontGateMergePort with gh api --include runner", () => {
  it("passes rebase body via stdin (never in argv) and returns merged on HTTP 200", async () => {
    const fake = writeFakeGh([
      'case " $* " in *" --input "*) cat > "$STDIN_LOG" ;; esac',
      'printf "HTTP/2 200 OK\\r\\ncontent-type: application/json\\r\\n\\r\\n{\\"merged\\":true,\\"sha\\":\\"' + OTHER_SHA + '\\"}\\n"',
    ].join("\n"));
    const port = createFrontGateMergePort({ ghBin: fake.ghBin });
    const outcome = await port.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA });
    expect(outcome).toEqual({ kind: "merged", mergedSha: OTHER_SHA });
    const argvLine = readFileSync(fake.argsLog, "utf8").trim();
    expect(argvLine).toBe("api repos/acme/demo/pulls/7/merge --method PUT --include --input -");
    expect(argvLine).not.toContain(HEAD_SHA);
    expect(parseJson(readFileSync(fake.stdinLog, "utf8"), z.unknown())).toEqual({
      merge_method: "rebase",
      sha: HEAD_SHA,
    });
  });

  it("reads HTTP 405 from non-zero gh exit and classifies follow-up GET dirty vs blocked", async () => {
    const fakeDirty = writeFakeGh([
      'case " $* " in',
      '  *"/merge "*) cat > /dev/null; printf "HTTP/2 405 Method Not Allowed\\n\\n{\\"message\\":\\"not mergeable\\"}\\n"; exit 1 ;;',
      '  *) printf "HTTP/2 200 OK\\n\\n{\\"merged\\":false,\\"state\\":\\"open\\",\\"mergeable\\":false,\\"mergeable_state\\":\\"dirty\\",\\"head\\":{\\"sha\\":\\"' + HEAD_SHA + '\\"}}\\n"; exit 0 ;;',
      "esac",
    ].join("\n"));
    const dirtyPort = createFrontGateMergePort({ ghBin: fakeDirty.ghBin });
    expect(await dirtyPort.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA })).toMatchObject({
      kind: "conflict_rework",
    });

    const fake502 = writeFakeGh([
      'cat > /dev/null',
      'printf "HTTP/2 502 Bad Gateway\\ncontent-type: text/html\\n\\n<html>bad gateway</html>\\n"',
      "exit 1",
    ].join("\n"));
    const badGwPort = createFrontGateMergePort({ ghBin: fake502.ghBin });
    expect(await badGwPort.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA })).toMatchObject({
      kind: "transient",
      status: 502,
    });

    const fakeNetErr = writeFakeGh("cat > /dev/null; exit 1");
    const netErrPort = createFrontGateMergePort({ ghBin: fakeNetErr.ghBin });
    expect(await netErrPort.rebaseMerge({ repo: REPO, prNumber: 7, expectedHeadSha: HEAD_SHA })).toMatchObject({
      kind: "transient",
      status: null,
    });
  });
});
