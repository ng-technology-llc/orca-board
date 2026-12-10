import { GithubRepoSlugSchema, RemoteRepoProjectIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "./sqlite-store-bundle.ts";

it("createSqliteStoreBundle wires store and frontGateStore onto one migrated SQLite database", () => {
  const { store, frontGateStore } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  try {
    const projectId = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
    frontGateStore.registerProjectRepo({
      projectId,
      githubRepo: GithubRepoSlugSchema.parse("acme/alpha"),
      remoteUrl: "https://github.com/acme/alpha.git",
      updatedAt: "2026-12-09T00:00:00.000Z",
    });
    expect(frontGateStore.getProjectRepo(projectId)?.githubRepo).toBe("acme/alpha");
    expect(store.getMigrationResult().toVersion).toBeGreaterThanOrEqual(15);
  } finally {
    store.close();
  }
});
