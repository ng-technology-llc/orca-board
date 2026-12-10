import { expect, it } from "vitest";
import {
  SharedMergedConfigSchema,
  SharedOverrideConfigSchema,
} from "./shared-config-schema.ts";

const VALID_BASE = {
  server: {
    host: "127.0.0.1",
    port: 0,
    one_time_code_ttl_seconds: 60,
    activity_throttle_ms: 400,
    sse_heartbeat_seconds: 20,
    sse_retention_max_events: 5000,
    sse_retention_max_hours: 24,
    crashed_agent_retention_hours: 24,
    shutdown_grace_ms: 5000,
  },
  herdr: {
    bin: "hc",
    reconnect_initial_ms: 500,
    reconnect_max_ms: 10000,
    heartbeat_timeout_ms: 45000,
    machine_poll_interval_ms: 5000,
    remote_exec_timeout_seconds: 5,
    project_cache_ttl_ms: 300000,
  },
  logging: {
    max_diagnostic_file_bytes: 2097152,
    max_diagnostic_files: 5,
    max_operation_file_bytes: 5242880,
    max_operation_files: 10,
    max_usage_file_bytes: 5242880,
    max_usage_files: 10,
    ring_buffer_size: 200,
  },
};

it("allows unknown backend-only top-level sections while rejecting removed [hub] section", () => {
  const withExtras = {
    ...VALID_BASE,
    isolation: { ai_account_machine: "m1" },
    front_gate: { extra: true },
  };
  expect(SharedMergedConfigSchema.safeParse(withExtras).success).toBe(true);
  expect(
    SharedOverrideConfigSchema.safeParse({ front_gate: { a: 1 }, server: { port: 0 } }).success,
  ).toBe(true);
  const mergedHub = SharedMergedConfigSchema.safeParse({ ...VALID_BASE, hub: {} });
  const mergedHubIssue = mergedHub.success ? undefined : mergedHub.error.issues[0];
  expect(mergedHub.success).toBe(false);
  expect(mergedHubIssue?.path).toEqual(["hub"]);
  expect(mergedHubIssue?.message).toContain("[hub]");
  expect(mergedHubIssue?.message).toMatch(/\bremove\b/iu);

  const overrideHub = SharedOverrideConfigSchema.safeParse({ hub: { stuck_alarm_minutes: 45 } });
  const overrideHubIssue = overrideHub.success ? undefined : overrideHub.error.issues[0];
  expect(overrideHub.success).toBe(false);
  expect(overrideHubIssue?.path).toEqual(["hub"]);
  expect(overrideHubIssue?.message).toContain("[hub]");
});

it("rejects invalid shared sections and reconnect_max_ms < reconnect_initial_ms", () => {
  expect(
    SharedMergedConfigSchema.safeParse({
      ...VALID_BASE,
      herdr: { ...VALID_BASE.herdr, reconnect_max_ms: 100 },
    }).success,
  ).toBe(false);

  expect(
    SharedOverrideConfigSchema.safeParse({
      server: { host: "0.0.0.0" },
    }).success,
  ).toBe(false);

  expect(
    SharedOverrideConfigSchema.safeParse({
      logging: { ring_buffer_size: 1 },
    }).success,
  ).toBe(false);

  expect(
    SharedOverrideConfigSchema.safeParse({
      models: [{ role: "invalid-role", provider: "agy", model: "m" }],
    }).success,
  ).toBe(false);
});
