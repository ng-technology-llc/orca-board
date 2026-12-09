import { DatabaseSync } from "node:sqlite";
import { ProjectIdSchema, WorkGroupIdSchema } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { runSqliteMigrations } from "../sqlite-migrations.ts";
import { SqliteHubScopeLocksRepo } from "./sqlite-hub-scope-locks-repo.ts";

const P1 = ProjectIdSchema.parse("repo:0123456789abcdef01234567");
const P2 = ProjectIdSchema.parse("repo:fedcba9876543210fedcba98");
const WG1 = WorkGroupIdSchema.parse("m1:wgsl0001");
const WG2 = WorkGroupIdSchema.parse("m1:wgsl0002");
const WG3 = WorkGroupIdSchema.parse("m1:wgsl0003");
const WG4 = WorkGroupIdSchema.parse("m1:wgsl0004");
const T0 = "2026-12-09T00:00:00.000Z";
const T1 = "2026-12-09T00:01:00.000Z";

function openScopeLocksRepo(): { readonly repo: SqliteHubScopeLocksRepo; readonly close: () => void } {
  const db = new DatabaseSync(":memory:");
  runSqliteMigrations({ db, dbFile: ":memory:", backupsDir: "" });
  return { repo: new SqliteHubScopeLocksRepo(db), close: () => { db.close(); } };
}

describe("SqliteHubScopeLocksRepo edge cases", () => {
  it("promotes multiple non-overlapping queued groups in FIFO order while keeping overlapping later waiter queued", () => {
    const { repo, close } = openScopeLocksRepo();
    try {
      expect(repo.requestScopeLock({ projectId: P1, workGroupId: WG1, allowedPaths: ["src/a.ts", "src/b.ts"], nowIso: T0 }).status).toBe("held");
      expect(repo.requestScopeLock({ projectId: P1, workGroupId: WG2, allowedPaths: ["src/a.ts", "src/c.ts"], nowIso: T0 }).status).toBe("queued");
      expect(repo.requestScopeLock({ projectId: P1, workGroupId: WG3, allowedPaths: ["src/a.ts", "src/c.ts"], nowIso: T0 }).status).toBe("queued");
      expect(repo.requestScopeLock({ projectId: P1, workGroupId: WG4, allowedPaths: ["src/b.ts"], nowIso: T0 }).status).toBe("queued");

      const promoted = repo.releaseAndPromoteScopeLocks({ projectId: P1, workGroupId: WG1, nowIso: T1 });
      expect(promoted.map((l) => l.workGroupId)).toEqual([WG2, WG4]);
      expect(repo.listScopeLocks(P1).map((l) => [l.workGroupId, l.status])).toEqual([
        [WG2, "held"],
        [WG3, "queued"],
        [WG4, "held"],
      ]);
    } finally {
      close();
    }
  });

  it("isolates locks across projects, is idempotent on repeat request, and rejects glob or traversal paths", () => {
    const { repo, close } = openScopeLocksRepo();
    try {
      const first = repo.requestScopeLock({ projectId: P1, workGroupId: WG1, allowedPaths: ["src/shared.ts"], nowIso: T0 });
      expect(first.newlyAcquired).toBe(true);
      const repeat = repo.requestScopeLock({ projectId: P1, workGroupId: WG1, allowedPaths: ["src/shared.ts"], nowIso: T1 });
      expect(repeat.newlyAcquired).toBe(false);
      expect(repeat.status).toBe("held");

      const otherProject = repo.requestScopeLock({ projectId: P2, workGroupId: WG2, allowedPaths: ["src/shared.ts"], nowIso: T0 });
      expect(otherProject.status).toBe("held");
      expect(otherProject.newlyAcquired).toBe(true);
      expect(repo.listScopeLocks().length).toBe(2);

      expect(() =>
        repo.requestScopeLock({ projectId: P1, workGroupId: WG3, allowedPaths: ["src/*.ts"], nowIso: T0 }),
      ).toThrow();
      expect(() =>
        repo.requestScopeLock({ projectId: P1, workGroupId: WG4, allowedPaths: ["../secret.ts"], nowIso: T0 }),
      ).toThrow();
    } finally {
      close();
    }
  });
});
