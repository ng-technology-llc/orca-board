import { describe, expect, it } from "vitest";
import { scanSourceTextForOutboundViolations } from "./outbound-boundary-guard.ts";

describe("outbound-boundary-guard deliberate-violation checks", () => {
  it.each([
    {
      name: "git push command outside front-gate",
      file: "apps/server/src/service/board-service.ts",
      code: 'spawn("git", ["push", "origin", "main"]);',
      expectedRule: "no-git-push-outside-front-gate",
    },
    {
      name: "gh CLI invocation outside front-gate",
      file: "apps/cli/src/runner.ts",
      code: 'execFile("gh", ["pr", "create"]);',
      expectedRule: "no-gh-cli-outside-front-gate",
    },
    {
      name: "direct GitHub API URL outside front-gate",
      file: "apps/server/src/service/question-service.ts",
      code: 'const url = "https://api.github.com/repos/org/repo/issues";',
      expectedRule: "no-github-api-outside-front-gate",
    },
    {
      name: "direct Memos API path outside front-gate",
      file: "apps/server/src/service/conversation-service.ts",
      code: 'await fetch(`${baseUrl}/api/memos`);',
      expectedRule: "no-memos-api-outside-front-gate",
    },
    {
      name: "web-push import outside front-gate",
      file: "apps/server/src/service/board-service.ts",
      code: 'import webpush from "web-push";',
      expectedRule: "no-web-push-outside-front-gate",
    },
    {
      name: "importing front-gate outbound adapter outside composition root",
      file: "apps/server/src/service/board-service.ts",
      code: 'import { createGithubCliAdapter } from "../adapters/front-gate/github-cli-adapter.ts";',
      expectedRule: "no-front-gate-outbound-adapter-import",
    },
  ])("flags $name", ({ file, code, expectedRule }) => {
    const violations = scanSourceTextForOutboundViolations(file, code);
    expect(violations.map((v) => v.rule)).toContain(expectedRule);
  });

  it("permits outbound code inside apps/server/src/adapters/front-gate/ and composition root wiring", () => {
    expect(
      scanSourceTextForOutboundViolations(
        "apps/server/src/adapters/front-gate/github-cli-adapter.ts",
        'spawn("gh", ["api", "repos/a/b"]);',
      ),
    ).toEqual([]);
    expect(
      scanSourceTextForOutboundViolations(
        "apps/server/src/front-gate-assembly.ts",
        'import { createDefaultFrontGatePorts } from "./adapters/front-gate/create-front-gate-ports.ts";',
      ),
    ).toEqual([]);
  });
});
