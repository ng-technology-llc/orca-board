import {
  IsolationStatusOutputSchema,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { useCallback, useEffect, useState } from "react";
import { classifyApiError, type BoardApiClientBundle, type BoardApiErrorCode } from "./api-client.ts";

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
  apiBundle: BoardApiClientBundle,
): Promise<IsolationFetchOutcome> {
  try {
    const raw = await apiBundle.client.isolation.getStatus();
    const parsed = IsolationStatusOutputSchema.safeParse(raw);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

async function runIsolationCheckSafe(
  apiBundle: BoardApiClientBundle,
): Promise<IsolationFetchOutcome> {
  try {
    const raw = await apiBundle.client.isolation.runCheck({});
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
  apiBundle: BoardApiClientBundle,
): IsolationStatusController {
  const [scoped, setScoped] = useState<TokenScopedStatus | null>(null);
  const [isRechecking, setIsRechecking] = useState<boolean>(false);
  const [lastErrorCode, setLastErrorCode] = useState<BoardApiErrorCode | null>(null);

  useEffect(() => {
    if (token === null) return;
    let active = true;
    fetchIsolationStatusSafe(apiBundle)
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
  }, [token, apiBundle]);

  const recheck = useCallback(() => {
    if (token === null || isRechecking) return;
    setIsRechecking(true);
    runIsolationCheckSafe(apiBundle)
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
  }, [token, apiBundle, isRechecking]);

  const effectiveStatus =
    token !== null && scoped !== null && scoped.token === token
      ? scoped.status
      : null;

  return { status: effectiveStatus, isRechecking, lastErrorCode, recheck };
}
