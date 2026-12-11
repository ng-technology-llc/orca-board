import { describe, expect, it } from "vitest";
import {
  buildReadApiArgv,
  buildReadJsonArgv,
  classifyGhFailure,
  parseGhJsonOutput,
  parseGithubRemote,
} from "./github-cli.ts";

describe("parseGithubRemote", () => {
  it("parses valid github.com normalized remotes into lowercase owner/repo slugs", () => {
    expect(parseGithubRemote("github.com/acme/widgets")).toEqual({
      owner: "acme",
      repo: "widgets",
      slug: "acme/widgets",
    });
    expect(parseGithubRemote("GitHub.com/Acme.Org/My_Repo-1")).toEqual({
      owner: "acme.org",
      repo: "my_repo-1",
      slug: "acme.org/my_repo-1",
    });
  });

  it("rejects non-github hosts, custom ports, malformed paths, and flag-like segments", () => {
    for (const remote of [
      "gitlab.com/acme/widgets",
      "git.example.com/acme/widgets",
      "github.com:2222/acme/widgets",
      "github.com/acme",
      "github.com/acme/widgets/extra",
      "github.com/acme/..",
      "github.com/-acme/widgets",
      "github.com/acme/-widgets",
      "",
    ]) {
      expect(parseGithubRemote(remote)).toBeNull();
    }
  });
});

describe("buildReadJsonArgv and buildReadApiArgv", () => {
  it("appends --repo slug or inserts it before -- separator", () => {
    expect(buildReadJsonArgv(["issue", "list", "--json", "number"], "acme/widgets")).toEqual([
      "issue",
      "list",
      "--json",
      "number",
      "--repo",
      "acme/widgets",
    ]);
    expect(buildReadJsonArgv(["issue", "list", "--", "extra"], "acme/widgets")).toEqual([
      "issue",
      "list",
      "--repo",
      "acme/widgets",
      "--",
      "extra",
    ]);
  });

  it("substitutes {owner}/{repo} for readApi with explicit GET and rejects flag-like paths", () => {
    const target = { owner: "acme", repo: "widgets", slug: "acme/widgets" };
    expect(buildReadApiArgv("repos/{owner}/{repo}/actions/runs?per_page=10", target)).toEqual([
      "api",
      "--method",
      "GET",
      "repos/acme/widgets/actions/runs?per_page=10",
    ]);
    expect(buildReadApiArgv("-XPOST", target)).toBeNull();
    expect(buildReadApiArgv("", target)).toBeNull();
    expect(buildReadApiArgv("repos/{owner}/{repo}/issues --method POST", target)).toBeNull();
  });
});

describe("classifyGhFailure", () => {
  it("maps exit code 4 and 401/auth prompts to not_logged_in", () => {
    expect(classifyGhFailure(4, "")).toBe("not_logged_in");
    expect(
      classifyGhFailure(1, "gh: Bad credentials (HTTP 401)\n"),
    ).toBe("not_logged_in");
    expect(
      classifyGhFailure(
        1,
        "HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login -h github.com\n",
      ),
    ).toBe("not_logged_in");
  });

  it("maps HTTP 403/404, missing scope, and GraphQL unresolved repository to no_access", () => {
    expect(classifyGhFailure(1, "gh: Not Found (HTTP 404)\n")).toBe("no_access");
    expect(
      classifyGhFailure(1, "gh: Resource not accessible by integration (HTTP 403)\n"),
    ).toBe("no_access");
    expect(
      classifyGhFailure(
        1,
        "GraphQL: Could not resolve to a Repository with the name 'acme/widgets'. (repository)\n",
      ),
    ).toBe("no_access");
    expect(
      classifyGhFailure(
        1,
        'gh: Not Found (HTTP 404)\ngh: This API operation needs the "user" scope. To request it, run:  gh auth refresh -h github.com -s user\n',
      ),
    ).toBe("no_access");
  });

  it("maps unrecognized non-zero exit codes or null exit codes to failed", () => {
    expect(classifyGhFailure(1, "gh: Internal Server Error (HTTP 500)\n")).toBe("failed");
    expect(classifyGhFailure(null, "")).toBe("failed");
  });
});

describe("parseGhJsonOutput", () => {
  it("parses valid JSON values and maps malformed or empty output to failed", () => {
    expect(parseGhJsonOutput('{"ok":true,"items":[1,2]}')).toEqual({
      ok: true,
      data: { ok: true, items: [1, 2] },
    });
    expect(parseGhJsonOutput("not-json {")).toEqual({ ok: false, reason: "failed" });
    expect(parseGhJsonOutput("")).toEqual({ ok: false, reason: "failed" });
  });
});
