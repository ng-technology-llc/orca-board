import { expect, it } from "vitest";
import { runSabotageExpectingFailure } from "./hub-sim-runner.ts";

it("Sabotage self-test M1a (dropAllWakes): disabling wake dispatch MUST turn simulation RED on INV-3", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 30, seed: 20261207, testSabotage: { dropAllWakes: true } });
  expect(detail).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test M1b (dropAllProbes): disabling alarm fact probes MUST turn simulation RED on INV-6", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 40, seed: 20261207, testSabotage: { dropAllProbes: true } });
  expect(detail).toMatch(/INV6_STUCK_AI_UNDETECTED/u);
});

it("Sabotage self-test M2 (uncoalescedWakes): splitting busy inbox into per-msg wakes MUST turn simulation RED on INV-1", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { uncoalescedWakes: true } });
  expect(detail).toMatch(/INV1_MULTI_WAKE_ON_IDLE/u);
});

it("Sabotage self-test M3 (splitProcessingTx): splitting single sync tx into 2 txs MUST turn simulation RED on INV-4 via mid-tx SIGKILL", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 40, seed: 20261207, testSabotage: { splitProcessingTx: true } });
  expect(detail).toMatch(/INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test M4 (skipCircuitBreaker): bypassing breaker/cap checks MUST turn simulation RED on INV-3 or INV-5", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 80, seed: 20261207, testSabotage: { skipCircuitBreaker: true } });
  expect(detail).toMatch(/INV3_WAKE_TRIPPED_ROLE|INV5_COUNTER_EXCEEDED_CAP/u);
});

it("Sabotage self-test N1 (splitAlarmFireTx): splitting alarm-fired + stuck-rule tx MUST turn simulation RED on INV-6 via mid-tx SIGKILL", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { splitAlarmFireTx: true } });
  expect(detail).toMatch(/INV6_STUCK_AI_UNDETECTED/u);
});

it("Sabotage self-test N2 (splitBreakerResetTx): splitting breaker-reset + unpark/restore tx MUST turn simulation RED on INV-3 via mid-tx SIGKILL", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { splitBreakerResetTx: true } });
  expect(detail).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test N3 (skipConfirmWakeRead): skipping conversation wakeId verification MUST turn simulation RED on INV-4 external read check", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 100, seed: 20261207, testSabotage: { skipConfirmWakeRead: true } });
  expect(detail).toMatch(/INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test N4a (splitStateWriteTx): splitting stateWriter mutation outside runSyncTx MUST turn simulation RED via crash-wrapped stateWriter", async () => {
  const detail = await runSabotageExpectingFailure({ numRuns: 80, seed: 20261207, testSabotage: { splitStateWriteTx: true } });
  expect(detail).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);
});

it("Sabotage self-test N4b (omitStateWriterWrap): intentionally omitting stateWriter from crash wrapper blinds N4a so splitStateWriteTx slips through GREEN", async () => {
  const detail = await runSabotageExpectingFailure({
    numRuns: 40,
    seed: 20261207,
    testSabotage: { splitStateWriteTx: true },
    omitStateWriterWrap: true,
  });
  expect(detail).toBe("");
});
