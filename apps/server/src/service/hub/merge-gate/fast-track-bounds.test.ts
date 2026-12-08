import { expect, it } from "vitest";
import {
  arePathsWithinScope,
  detectCriticalPathCategory,
  doScopesOverlap,
  evaluateFastTrackBounds,
  pathMatchesScopePattern,
} from "./fast-track-bounds.ts";

it("accepts small non-critical fast-track changes within allowedPaths", () => {
  const res = evaluateFastTrackBounds({
    paths: ["apps/board/src/row.tsx", "apps/board/src/row.test.tsx"],
    maxFiles: 3,
    allowedPaths: ["apps/board/src/row.tsx", "apps/board/src/row.test.tsx"],
  });
  expect(res.eligible).toBe(true);
  expect(res.violations).toEqual([]);
});

it("rejects fast-track changes exceeding 3 files or touching critical/protected paths", () => {
  const tooMany = evaluateFastTrackBounds({
    paths: ["apps/board/src/a.ts", "apps/board/src/b.ts", "apps/board/src/c.ts", "apps/board/src/d.ts"],
    maxFiles: 3,
  });
  expect(tooMany.eligible).toBe(false);
  expect(tooMany.violations.some((v) => v.includes("fast_track_file_count_exceeded"))).toBe(true);

  for (const critical of [
    "docs/adr/0023-new.md",
    "packages/contract/src/schemas.ts",
    "apps/server/src/adapters/sqlite-migrations.ts",
    ".github/workflows/ci.yml",
    "apps/server/src/service/front-gate/front-gate-push.ts",
    "packages/leak-scan/src/scanner.ts",
    "tools/check-layout.ts",
    "eslint.config.ts",
  ]) {
    expect(detectCriticalPathCategory(critical)).not.toBeNull();
    expect(evaluateFastTrackBounds({ paths: [critical], maxFiles: 3 }).eligible).toBe(false);
  }
});

it("enforces scope containment and blocks path traversal", () => {
  expect(pathMatchesScopePattern("apps/board/src/sub/view.tsx", "apps/board/src/**")).toBe(true);
  expect(pathMatchesScopePattern("../etc/passwd", "apps/board/src/**")).toBe(false);
  const check = arePathsWithinScope(
    ["apps/board/src/a.tsx", "apps/server/src/index.ts"],
    ["apps/board/src/**"],
  );
  expect(check.withinScope).toBe(false);
  expect(check.outOfScopePaths).toEqual(["apps/server/src/index.ts"]);
});

it("detects overlapping scopes conservatively for work-group queueing", () => {
  expect(doScopesOverlap(["apps/board/src/row.tsx"], ["apps/board/src/**"])).toBe(true);
  expect(doScopesOverlap(["apps/board/src/**"], ["apps/board/src/panel/**"])).toBe(true);
  expect(doScopesOverlap(["apps/board/src/a.tsx"], ["apps/board/src/b.tsx"])).toBe(false);
  expect(doScopesOverlap(["apps/board/src/**"], ["apps/cli/src/**"])).toBe(false);
});
