import type { HerdrExecResult } from "./herdr-types.ts";

export interface FakeHcExecOutput {
  /** What the program wrote to stdout, as plain text; it is base64-encoded on the way out like real herdr-core does. */
  readonly stdout?: string;
  /** What the program wrote to stderr, as plain text; base64-encoded on the way out. */
  readonly stderr?: string;
  readonly code?: number | null;
  readonly timedOut?: boolean;
  readonly ms?: number;
}

/**
 * Builds a `machine.exec` result in the shape real herdr-core returns it: `stdout` and `stderr` are base64.
 * hc 0.1.23 `hc exec --json -- sh -c 'echo hi; echo err >&2'` prints `"stdout":"aGkK"` and `"stderr":"ZXJyCg=="`,
 * and the fake hc server in `herdr-client.integration.test.ts` pins that `execOnMachine` hands those bytes through
 * unchanged. Fake `execOnMachine` implementations that return program output must build it here, so a caller that
 * forgets to decode fails in tests exactly as it fails against a real machine.
 */
export function fakeHcExecResult(output: FakeHcExecOutput = {}): HerdrExecResult {
  return {
    code: output.code === undefined ? 0 : output.code,
    signal: null,
    stdout: Buffer.from(output.stdout ?? "", "utf8").toString("base64"),
    stderr: Buffer.from(output.stderr ?? "", "utf8").toString("base64"),
    truncated: false,
    timed_out: output.timedOut === true,
    ms: output.ms ?? 1,
  };
}
