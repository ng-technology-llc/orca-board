// #283 5a⑭：auto_merge_enabled 只从 [hub] 配置读（三层配置，决定第 40 条；不另做写接口、不落库）；
// 配置里没写时为 false；改成 true 时走 merge_gate_auto_approved 那条路（交办人不点头也进 merging 并合入）。
import * as contractExports from "@orca-board/contract";
import { listContractProcedures } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { z } from "zod";
import { loadServerConfig } from "../../../adapters/config.ts";
import { FastLaneSim, driveThroughVerification } from "../sim/hub-sim-fast-lane.ts";

type Router = Parameters<typeof listContractProcedures>[0];

function isRouter(value: unknown): value is Router {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hubSection(toml: string | null): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(loadServerConfig({ env: { ORCA_HOME: "/virtual/orca-home-283-config" }, readFileText: () => toml }).hub);
}

describe("#283 5a⑭ [hub] auto_merge_enabled 配置项", () => {
  it("#283 5a⑭ 自带默认里有这一项且为 false（交办人配置里没写时）", () => {
    expect(hubSection(null)["auto_merge_enabled"]).toBe(false);
    expect(hubSection("[hub]\nstuck_alarm_minutes = 45\n")["auto_merge_enabled"]).toBe(false);
  });

  it("#283 5a⑭ 交办人配置 [hub] 里写 true 就读成 true；写成非布尔值报配置错", () => {
    expect(hubSection("[hub]\nauto_merge_enabled = true\n")["auto_merge_enabled"]).toBe(true);
    expect(() => hubSection('[hub]\nauto_merge_enabled = "yes"\n')).toThrow();
  });

  it("#283 5a⑭ 本单同批的 [hub] 新配置项都有默认值（budget_limit_tokens、fast_track_max_files、两个重试上限）", () => {
    const hub = hubSection(null);
    for (const key of ["budget_limit_tokens", "fast_track_max_files", "max_merge_transient_retries", "max_inspect_transient_retries"]) {
      expect(Number.isInteger(hub[key]) && Number(hub[key]) > 0, `${key} 应是正整数`).toBe(true);
    }
    expect(hub["fast_track_max_files"]).toBe(3);
  });

  it("#283 5a⑭ 只从配置读：接口清单里没有任何改自动合入开关的写接口", () => {
    const routers = Object.entries(contractExports)
      .filter(([name]) => name === "contract" || /^segment\d+Contract$/u.test(name))
      .map(([, value]): unknown => value)
      .filter(isRouter);
    expect(routers.length).toBeGreaterThan(0);
    const offenders = routers.flatMap((router) => listContractProcedures(router))
      .filter((p) => p.procedure["~orpc"].route.method !== "GET" && /auto[-_]?merge/iu.test(`${p.keyPath} ${p.procedure["~orpc"].route.path ?? ""}`));
    expect(offenders.map((p) => p.keyPath)).toEqual([]);
  });
});

describe("#283 5a⑭ 开关打开走 merge_gate_auto_approved", () => {
  it("#283 5a⑭ auto_merge_enabled = true：合入门全过后发 merge_gate_auto_approved 进 merging 并合入，不经交办人点头", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, autoMergeEnabled: true });
    try {
      await driveThroughVerification(sim);
      await sim.advance(10, 60_000, () => sim.subTaskState() === "merged");
      expect(sim.events("merge_gate_auto_approved")).toHaveLength(1);
      expect(sim.events("merge_gate_passed_awaiting_owner")).toHaveLength(0);
      expect(sim.events("owner_merge_approved")).toHaveLength(0);
      expect(sim.subTaskState()).toBe("merged");
      expect(sim.mergeCalls.map((c) => c.expectedHeadSha)).toEqual([sim.headSha]);
    } finally {
      sim.close();
    }
  });

  it("#283 5a⑭ 对照：auto_merge_enabled = false 时同一路径停在等交办人点头", async () => {
    const sim = new FastLaneSim({ openStore: createSqliteStoreBundle, autoMergeEnabled: false });
    try {
      await driveThroughVerification(sim);
      await sim.advance(10, 60_000);
      expect(sim.subTaskState()).toBe("awaiting_owner_merge_approval");
      expect(sim.events("merge_gate_auto_approved")).toHaveLength(0);
      expect(sim.mergeCalls).toHaveLength(0);
    } finally {
      sim.close();
    }
  });
});
