import type { z } from "zod";
import { HerdrRpcError, type HerdrConnection } from "./herdr-connection.ts";
import {
  HerdrInterruptResultSchema,
  HerdrPutResultSchema,
  HerdrReadResultSchema,
  HerdrSendResultSchema,
  type HerdrInterruptParams,
  type HerdrInterruptResult,
  type HerdrPutParams,
  type HerdrPutResult,
  type HerdrReadParams,
  type HerdrReadResult,
  type HerdrSendParams,
  type HerdrSendResult,
} from "./herdr-types.ts";
import { z as zod } from "zod";

const RPC_CALL_TIMEOUT_MS = 10_000;
const SEND_CALL_TIMEOUT_MS = 70_000;
const PUT_CALL_TIMEOUT_MS = 30_000;
const INTERRUPT_CALL_TIMEOUT_MS = 20_000;

const HerdrRpcErrorDataSchema = zod.object({
  kind: zod.string().min(1),
});

export function extractHerdrRpcErrorKind(err: unknown): string | null {
  if (!(err instanceof HerdrRpcError)) {
    return null;
  }
  const parsed = HerdrRpcErrorDataSchema.safeParse(err.data);
  return parsed.success ? parsed.data.kind : null;
}

async function callOnDedicatedConnection<T>(
  openDedicated: (label: string) => HerdrConnection,
  label: string,
  method: string,
  params: Record<string, unknown>,
  schema: z.ZodType<T>,
  timeoutMs: number,
): Promise<T> {
  const conn = openDedicated(label);
  try {
    return await conn.call(method, params, schema, timeoutMs);
  } finally {
    await conn.close();
  }
}

export function callReadTerminalScreen(
  rpcConn: HerdrConnection,
  params: HerdrReadParams,
): Promise<HerdrReadResult> {
  return rpcConn.call(
    "terminal.read",
    {
      terminal: params.terminal,
      ...(params.lines !== undefined ? { lines: params.lines } : {}),
    },
    HerdrReadResultSchema,
    RPC_CALL_TIMEOUT_MS,
  );
}

export function callSendToTerminal(
  openDedicated: (label: string) => HerdrConnection,
  params: HerdrSendParams,
): Promise<HerdrSendResult> {
  return callOnDedicatedConnection(
    openDedicated,
    "send",
    "terminal.send",
    {
      terminal: params.terminal,
      text: params.text,
      ...(params.ifStatus !== undefined ? { if: params.ifStatus } : {}),
    },
    HerdrSendResultSchema,
    SEND_CALL_TIMEOUT_MS,
  );
}

export function callPutTerminalFile(
  openDedicated: (label: string) => HerdrConnection,
  params: HerdrPutParams,
): Promise<HerdrPutResult> {
  return callOnDedicatedConnection(
    openDedicated,
    "put",
    "terminal.put",
    { terminal: params.terminal, name: params.name, data: params.dataBase64 },
    HerdrPutResultSchema,
    PUT_CALL_TIMEOUT_MS,
  );
}

export function callInterruptTerminal(
  openDedicated: (label: string) => HerdrConnection,
  params: HerdrInterruptParams,
): Promise<HerdrInterruptResult> {
  const timeoutMs =
    params.timeoutSeconds !== undefined
      ? (params.timeoutSeconds + 5) * 1000
      : INTERRUPT_CALL_TIMEOUT_MS;
  return callOnDedicatedConnection(
    openDedicated,
    "interrupt",
    "terminal.interrupt",
    {
      terminal: params.terminal,
      ...(params.timeoutSeconds !== undefined ? { timeout: params.timeoutSeconds } : {}),
    },
    HerdrInterruptResultSchema,
    timeoutMs,
  );
}
