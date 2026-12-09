// #259 验收用：只读查询——验收标准里的计数都从这里数（终端、库表、告警、事件）。
import { countValidCredentials, listRetiringRows, type RetiringRowView } from "../../../../adapters/sqlite/sqlite-role-slot-test-fixture.ts";
import type { HubAlert } from "@orca-board/contract";
import type { HubEventStatus, HubStoragePort, StoredHubEvent } from "../../../../adapters/sqlite-hub-types.ts";
import type { StoragePort } from "../../../../adapters/sqlite-store.ts";
import type { HubService } from "../../hub-service.ts";
import { INSTANCE_LABEL, SLOT_LABEL, type FakeHerdr, type FakeTerm } from "./fake-herdr-test-fixture.ts";

/** 查询只需要模拟环境的这几样（按形状声明，不直接引用环境类）。 */
export interface WorldView {
  readonly herdr: FakeHerdr;
  readonly rawHubStore: HubStoragePort;
  readonly store: StoragePort;
  readonly hub: HubService;
  readonly dbFile: string;
}

export type { RetiringRowView };
const EVENT_STATUSES: readonly HubEventStatus[] = ["pending", "processed", "halted", "archived"];

export function aliveSlotTerminals(world: WorldView): FakeTerm[] {
  return world.herdr.alive().filter((t) => t.labels[SLOT_LABEL] !== undefined);
}

export function aliveSlotTerminalCounts(world: WorldView): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const term of aliveSlotTerminals(world)) {
    const key = term.labels[SLOT_LABEL] ?? "";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** 中枢并发占用数：槽位表里「有实例且确认在跑」的行数。 */
export function hubConcurrencyOccupancy(world: WorldView): number {
  return world.rawHubStore.listRoles().filter((r) => r.agentId !== null && r.confirmedState === "running").length;
}

/** 实例表里 running 且属于中枢槽位（槽位表里有这行）的条数。 */
export function runningInstancesOfHubSlots(world: WorldView): number {
  const slotKeys = new Set(world.rawHubStore.listRoles().map((r) => r.roleSlotKey));
  return world.store.roleRuntime.listRoleInstances(false).filter((rec) => slotKeys.has(rec.roleSlotKey)).length;
}

function validCredentialCount(world: WorldView, agentId: string): number {
  return countValidCredentials(world.dbFile, agentId);
}

/** 存活的带槽位标签终端里，缺 running 实例记录或缺有效凭证的条数。 */
export function slotTerminalsMissingBacking(world: WorldView): number {
  let missing = 0;
  for (const term of aliveSlotTerminals(world)) {
    const instanceId = term.labels[INSTANCE_LABEL] ?? "";
    const rec = world.store.roleRuntime.listRoleInstances(false).find((r) => r.roleInstance.roleInstanceId === instanceId);
    const hasCredential = validCredentialCount(world, world.herdr.agentIdOf(term)) > 0;
    if (rec === undefined || !hasCredential) missing += 1;
  }
  return missing;
}

export function armedAlarmCount(world: WorldView, roleSlotKey: string): number {
  return world.rawHubStore.listAlarmsForSlot(roleSlotKey).filter((a) => a.state === "armed").length;
}

export function eventsOf(world: WorldView, triggerEvent: string): StoredHubEvent[] {
  return EVENT_STATUSES.flatMap((status) => world.rawHubStore.listEventsByStatus(status))
    .filter((e) => e.triggerEvent === triggerEvent);
}

export function alertsOfKind(world: WorldView, kind: string): HubAlert[] {
  return world.hub.listAlerts().filter((a) => a.kind === kind);
}

export function activeInstanceIdOf(world: WorldView, roleSlotKey: string): string | null {
  const agentId = world.rawHubStore.getRole(roleSlotKey)?.agentId ?? null;
  if (agentId === null) return null;
  return world.store.roleRuntime.getRoleInstanceByAgentId(agentId)?.roleInstance.roleInstanceId ?? null;
}

export function retiringRows(world: WorldView, roleSlotKey: string): readonly RetiringRowView[] {
  return listRetiringRows(world.dbFile, roleSlotKey);
}
