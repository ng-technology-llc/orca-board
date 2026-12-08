import {
  IsolationStatusOutputSchema,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { useCallback, useEffect, useState } from "react";
import { classifyApiError, type BoardApiErrorCode } from "./api-client.ts";
import type { IsolationClient } from "./isolation-client.ts";

export interface IsolationStatusController {
  readonly status: IsolationStatusOutput | null;
  readonly isRechecking: boolean;
  readonly lastErrorCode: BoardApiErrorCode | null;
  readonly recheck: () => void;
}

type IsolationFetchOutcome =
  | { readonly ok: true; readonly data: IsolationStatusOutput }
  | { readonly ok: false; readonly code: BoardApiErrorCode };

async function fetchIsolationStatusSafe(
  isolationClient: IsolationClient,
): Promise<IsolationFetchOutcome> {
  try {
    const raw = await isolationClient.getStatus();
    const parsed = IsolationStatusOutputSchema.safeParse(raw);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

async function runIsolationCheckSafe(
  isolationClient: IsolationClient,
): Promise<IsolationFetchOutcome> {
  try {
    const raw = await isolationClient.runCheck();
    const parsed = IsolationStatusOutputSchema.safeParse(raw);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

interface TokenScopedStatus {
  readonly token: string;
  readonly status: IsolationStatusOutput;
}

export function useIsolationStatus(
  token: string | null,
  isolationClient: IsolationClient | null,
): IsolationStatusController {
  const [scoped, setScoped] = useState<TokenScopedStatus | null>(null);
  const [isRechecking, setIsRechecking] = useState<boolean>(false);
  const [lastErrorCode, setLastErrorCode] = useState<BoardApiErrorCode | null>(null);

  useEffect(() => {
    if (token === null || isolationClient === null) return;
    let active = true;
    fetchIsolationStatusSafe(isolationClient)
      .then((outcome) => {
        if (!active) return;
        if (outcome.ok) {
          setScoped({ token, status: outcome.data });
          setLastErrorCode(null);
        } else {
          setLastErrorCode(outcome.code);
        }
      })
      .catch((err: unknown) => {
        if (active) setLastErrorCode(classifyApiError(err));
      });
    return () => {
      active = false;
    };
  }, [token, isolationClient]);

  const recheck = useCallback(() => {
    if (token === null || isolationClient === null || isRechecking) return;
    setIsRechecking(true);
    runIsolationCheckSafe(isolationClient)
      .then((outcome) => {
        if (outcome.ok) {
          setScoped({ token, status: outcome.data });
          setLastErrorCode(null);
        } else {
          setLastErrorCode(outcome.code);
        }
        setIsRechecking(false);
      })
      .catch((err: unknown) => {
        setLastErrorCode(classifyApiError(err));
        setIsRechecking(false);
      });
  }, [token, isolationClient, isRechecking]);

  const effectiveStatus =
    token !== null && scoped !== null && scoped.token === token
      ? scoped.status
      : null;

  return { status: effectiveStatus, isRechecking, lastErrorCode, recheck };
}
