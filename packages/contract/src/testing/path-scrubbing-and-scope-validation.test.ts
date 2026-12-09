import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  SanitizedFilePathSchema,
  SanitizedTerminalTitleSchema,
  defineProcedure,
  validateContractMetadata,
  type AnyContractRouter,
} from "../index.ts";

describe("PR #103 re-review regression: home-path scrubbing bypasses", () => {
  it("blocks file:// URIs, double slashes, and bracketed/comma home paths while allowing relative paths", () => {
    const bypassPaths = [
      "file:///home/alice/repo/a.ts",
      "file:///Users/bob/project/a.ts",
      "file:///root/.ssh/id_rsa",
      "file://localhost/Users/bob/a.ts",
      "file://myhost/home/alice/a.ts",
      "FILE://LOCALHOST/HOME/alice/a.ts",
      "file:///C:/Users/alice/a.ts",
      "//home/alice/repo/a.ts",
      "/home//alice/repo/a.ts",
      "</home/alice/a.ts>",
      "{/home/alice/a.ts}",
      "a.ts,/home/alice/b.ts",
      "</Users/bob>",
      "{C:\\\\Users\\\\alice\\\\a.ts}",
    ];
    for (const bad of bypassPaths) {
      expect(SanitizedFilePathSchema.safeParse(bad).success, `path should reject: ${bad}`).toBe(false);
      expect(SanitizedTerminalTitleSchema.safeParse(bad).success, `title should reject: ${bad}`).toBe(false);
    }

    const safePaths = [
      "packages/home/index.ts",
      "src/Users/profile.ts",
      "~/home/notes.md",
      "docs/root/guide.md",
      "./home/alice/file.ts",
      "/tmp/home/alice/file.ts",
      "file:///tmp/demo.txt",
    ];
    for (const safe of safePaths) {
      expect(SanitizedFilePathSchema.safeParse(safe).success, `path should accept: ${safe}`).toBe(true);
      expect(SanitizedTerminalTitleSchema.safeParse(safe).success, `title should accept: ${safe}`).toBe(true);
    }
  });
});

describe("PR #103 re-review regression: scope vs access.allowedIdentities consistency", () => {
  it("rejects partial scope, extraneous scope fields, and owner-less scope declarations", () => {
    const missingScopeFields: AnyContractRouter = {
      partialScope: defineProcedure({
        method: "GET",
        path: "/partial-scope",
        summary: "Partial scope",
        description: "Missing role and standaloneAgent in scope",
        tags: ["conversations"],
        access: { auth: "bearer", allowedIdentities: ["owner", "role", "standalone_agent"] },
        scope: { owner: "all" },
        cli: { exposeToAiCli: true },
      }).output(z.strictObject({})),
    };
    const missingViolations = validateContractMetadata(missingScopeFields);
    expect(missingViolations.some((v) => v.message.includes("scope.role"))).toBe(true);
    expect(missingViolations.some((v) => v.message.includes("scope.standaloneAgent"))).toBe(true);

    const extraScopeRole: AnyContractRouter = {
      extraScope: defineProcedure({
        method: "GET",
        path: "/extra-scope",
        summary: "Extra scope",
        description: "Declares scope.role when role is not allowed",
        tags: ["conversations"],
        access: { auth: "bearer", allowedIdentities: ["owner"] },
        scope: { owner: "all", role: "bound_project" },
        cli: { exposeToAiCli: false },
      }).output(z.strictObject({})),
    };
    expect(
      validateContractMetadata(extraScopeRole).some((v) => v.message.includes("scope.role")),
    ).toBe(true);

    const roleOnlyWithOwnerScope: AnyContractRouter = {
      roleOnly: defineProcedure({
        method: "GET",
        path: "/role-only",
        summary: "Role only",
        description: "Omits owner from allowedIdentities",
        tags: ["conversations"],
        access: { auth: "bearer", allowedIdentities: ["role"] },
        scope: { owner: "all", role: "self_only" },
        cli: { exposeToAiCli: true },
      }).output(z.strictObject({})),
    };
    expect(
      validateContractMetadata(roleOnlyWithOwnerScope).some((v) => v.message.includes("scope.owner")),
    ).toBe(true);
  });
});
