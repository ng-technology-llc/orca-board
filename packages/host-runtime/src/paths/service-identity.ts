import { resolve } from "node:path";
import { sha256Hex } from "@orca-board/contract";
import { DEFAULT_SERVICE_NAME } from "./owner-copy.ts";

export const REAL_VERIFY_HC_SESSION_PREFIX = "orca-verify-";

export interface IsolatedServiceIdentity {
  readonly serviceName: string;
  readonly systemdUnit: string;
  readonly darwinLabel: string;
}

export function deriveIsolatedServiceIdentity(
  orcaHome: string,
): IsolatedServiceIdentity {
  const canonical = resolve(orcaHome.trim());
  const suffix = sha256Hex(`orca-home-service:${canonical}`).slice(0, 8);
  const serviceName = `${DEFAULT_SERVICE_NAME}-${suffix}`;
  return {
    serviceName,
    systemdUnit: `${serviceName}.service`,
    darwinLabel: `io.orca-board.s-${suffix}`,
  };
}

export function deriveRealVerifyHcSession(orcaHome: string): string {
  const trimmed = orcaHome.trim();
  if (trimmed.length === 0) {
    throw new Error("orcaHome must be a non-empty directory path");
  }
  const canonical = resolve(trimmed);
  const suffix = sha256Hex(`orca-verify-hc-session:${canonical}`).slice(0, 8);
  return `${REAL_VERIFY_HC_SESSION_PREFIX}${suffix}`;
}
