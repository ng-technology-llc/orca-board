import { describe, expect, it } from "vitest";
import {
  ORIGIN_REMOTE_NAME,
  deriveLocalProjectId,
  deriveRemoteProjectId,
  normalizeGitRemoteUrl,
} from "../index.ts";

const EQUIVALENT_GITHUB_URLS = [
  "https://github.com/ng-technology-llc/orca-board",
  "https://github.com/ng-technology-llc/orca-board.git",
  "https://github.com/NG-Technology-LLC/Orca-Board.git/",
  "https://github.com:443/ng-technology-llc/orca-board///",
  "https://x-access-token:secret_tok@github.com/ng-technology-llc/orca-board.git",
  "https://user@github.com/ng-technology-llc/orca-board",
  "git@github.com:ng-technology-llc/orca-board.git",
  "git@github.com:NG-Technology-LLC/Orca-Board",
  "ssh://git@github.com/ng-technology-llc/orca-board.git",
  "ssh://git@github.com:22/ng-technology-llc/orca-board.git",
  "ssh://git@ssh.github.com:443/ng-technology-llc/orca-board.git",
  "git://github.com/ng-technology-llc/orca-board.git",
] as const;

const INVALID_REMOTE_URLS = [
  "",
  "   ",
  "/home/dev/orca-board",
  "./orca-board",
  "../orca-board",
  "~/projects/orca-board",
  "C:\\projects\\orca-board",
  "file:///home/dev/orca-board",
  "https://github.com/org/..",
  "https://github.com/org/.",
  "https://github.com/org/.git",
  "https://github.com/org/repo?tab=readme",
  "https://github.com/org/repo#readme",
  "https://github.com/",
  "ftp://github.com/org/repo",
  "local:m1:0123456789abcdef",
  "not a url at all",
] as const;

describe("normalizeGitRemoteUrl and deriveRemoteProjectId (ADR 0014)", () => {
  it("normalizes all equivalent GitHub remote formats to the exact same canonical string and projectId", () => {
    expect(ORIGIN_REMOTE_NAME).toBe("origin");
    const expectedNormalized = "github.com/ng-technology-llc/orca-board";
    const expectedId = deriveRemoteProjectId(EQUIVALENT_GITHUB_URLS[0]);
    expect(expectedId).toMatch(/^repo:[0-9a-f]{24}$/u);

    for (const url of EQUIVALENT_GITHUB_URLS) {
      expect(normalizeGitRemoteUrl(url)).toBe(expectedNormalized);
      expect(deriveRemoteProjectId(url)).toBe(expectedId);
    }
  });

  it("supports any git host, nested groups, custom ports, and special valid repo names", () => {
    expect(normalizeGitRemoteUrl("git@gitlab.com:Group/SubGroup/My-Repo.git")).toBe(
      "gitlab.com/group/subgroup/my-repo",
    );
    expect(normalizeGitRemoteUrl("https://gitlab.com/group/subgroup/my-repo/")).toBe(
      "gitlab.com/group/subgroup/my-repo",
    );
    expect(normalizeGitRemoteUrl("ssh://git@git.example.com:2222/Team/App.git")).toBe(
      "git.example.com:2222/team/app",
    );
    expect(normalizeGitRemoteUrl("https://codeberg.org/Org/.github.git")).toBe(
      "codeberg.org/org/.github",
    );
    expect(normalizeGitRemoteUrl("git@github.com:someone/.dotfiles.git")).toBe(
      "github.com/someone/.dotfiles",
    );
    expect(normalizeGitRemoteUrl("git@github.com:someone/_site.git")).toBe(
      "github.com/someone/_site",
    );
    expect(normalizeGitRemoteUrl("https://github.com/org/a..b.git")).toBe(
      "github.com/org/a..b",
    );
    expect(deriveRemoteProjectId("ssh://git@git.example.com:2222/team/app.git")).not.toBe(
      deriveRemoteProjectId("https://git.example.com/team/app.git"),
    );
  });

  it("rejects local filesystem paths, file URLs, traversal segments, and malformed remotes", () => {
    for (const invalid of INVALID_REMOTE_URLS) {
      expect(normalizeGitRemoteUrl(invalid)).toBeNull();
      expect(deriveRemoteProjectId(invalid)).toBeNull();
    }
  });
});

describe("deriveLocalProjectId", () => {
  it("produces opaque machine-scoped ids without leaking paths and separates machines", () => {
    const idM1 = deriveLocalProjectId("m1", "/tmp/work/scratch");
    const idM1Slash = deriveLocalProjectId("m1", "/tmp/work/scratch/");
    const idM2 = deriveLocalProjectId("m2", "/tmp/work/scratch");

    expect(idM1).toMatch(/^local:m1:[0-9a-f]{24}$/u);
    expect(idM1).toBe(idM1Slash);
    expect(idM2).toMatch(/^local:m2:[0-9a-f]{24}$/u);
    expect(idM1).not.toBe(idM2);
    expect(idM1).not.toContain("scratch");
    expect(() => deriveLocalProjectId("m1", "   ")).toThrow(/canonicalPath/u);
    expect(() => deriveLocalProjectId("box", "/tmp/work")).toThrow();
  });
});
