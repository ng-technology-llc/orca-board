import {
  LOCAL_MACHINE_CODE,
  type MachineAccountKind,
  type MachineCode,
} from "@orca-board/contract";
import type { MachineRuntimeInfo } from "../board-machine-registry.ts";

const AI_ACCOUNT_HINT_PATTERN = /(?:^|[-_.@])orca[-_]?ai(?:$|[-_.])/iu;

export interface MachineKindDescriptor {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
  readonly host: string | null;
}

/**
 * Classifies whether a herdr-core machine represents an isolated AI account or
 * the owner account. Matches the PR #159 `role-isolation.ts` classification so
 * `orca run` and hub role runtime always agree.
 */
export function classifyMachineAccountKind(
  machine: MachineKindDescriptor,
  configuredAiMachine?: string,
): MachineAccountKind {
  if (machine.machineCode === LOCAL_MACHINE_CODE) return "owner_account";
  if (configuredAiMachine !== undefined && configuredAiMachine.trim().length > 0) {
    const trimmed = configuredAiMachine.trim();
    return machine.machineCode === trimmed || machine.hcMachineName === trimmed
      ? "ai_account"
      : "owner_account";
  }
  if (machine.hcMachineName !== null && AI_ACCOUNT_HINT_PATTERN.test(machine.hcMachineName)) {
    return "ai_account";
  }
  if (machine.host !== null && AI_ACCOUNT_HINT_PATTERN.test(machine.host)) {
    return "ai_account";
  }
  return "owner_account";
}

/**
 * Returns true when an AI account machine runs on the same physical host as the
 * backend (connected via local `sudo -n -u ...` rather than `ssh ...`), so its
 * hooks and CLI shims can reach `127.0.0.1:<port>` directly.
 */
export function isLocalAiAccountMachine(
  info: Pick<MachineRuntimeInfo, "target" | "host">,
  localHostname?: string,
): boolean {
  const target = info.target.trim().toLowerCase();
  const hasSshVia = /(?:^|[\s:])ssh(?:\s|$)/u.test(target);
  if (target.includes("sudo") && !hasSshVia) {
    return true;
  }
  const host = info.host.trim().toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return true;
  }
  if (localHostname !== undefined && localHostname.trim().length > 0) {
    return host === localHostname.trim().toLowerCase();
  }
  return false;
}
