import { expectFilesError } from "./agent-files-errors-test-fixture.ts";
import { withFilesEnv } from "./agent-files-test-fixture.ts";

/** The reason the backend gives when the AI's working folder is not inside any git repository. */
export async function notInRepoReason(): Promise<string> {
  let reason = "";
  await withFilesEnv({ repos: {}, terminals: [{ name: "claude-plain", provider: "claude", cwd: "plain/folder" }] }, async (env) => {
    reason = (await expectFilesError(await env.listFiles(env.agentId("claude-plain")))).reason;
  });
  return reason;
}
