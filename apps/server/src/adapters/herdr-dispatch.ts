import { callOnDedicatedConnection } from "./herdr-actions.ts";
import {
  HerdrDispatchDeniedError,
  openHerdrDispatchConnection,
  type HerdrConnection,
  type HerdrConnectionOptions,
} from "./herdr-connection.ts";
import {
  HerdrSendResultSchema,
  HerdrTerminalSchema,
  type HerdrRunParams,
  type HerdrSendParams,
  type HerdrSendResult,
  type HerdrTerminal,
} from "./herdr-types.ts";
import type { ServerLogger } from "./logger.ts";

const SEND_CALL_TIMEOUT_MS = 70_000;
const RUN_CALL_TIMEOUT_MS = 30_000;

export interface HerdrDispatchPort {
  sendToTerminal(params: HerdrSendParams): Promise<HerdrSendResult>;
  runTerminal(params: HerdrRunParams): Promise<HerdrTerminal>;
}

export interface HerdrDispatchOptions {
  readonly bin: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly logger: ServerLogger;
  readonly openConnection?: (opts: HerdrConnectionOptions) => HerdrConnection;
}

class HerdrDispatchImpl implements HerdrDispatchPort {
  private readonly options: HerdrDispatchOptions;
  private readonly openConn: (opts: HerdrConnectionOptions) => HerdrConnection;

  constructor(options: HerdrDispatchOptions) {
    this.options = options;
    this.openConn = options.openConnection ?? openHerdrDispatchConnection;
  }

  private openLabeledConnection(label: string): HerdrConnection {
    return this.openConn({
      bin: this.options.bin,
      label,
      ...(this.options.env !== undefined ? { env: this.options.env } : {}),
      logger: this.options.logger,
    });
  }

  sendToTerminal(params: HerdrSendParams): Promise<HerdrSendResult> {
    return callOnDedicatedConnection(
      (label) => this.openLabeledConnection(label),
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

  runTerminal(params: HerdrRunParams): Promise<HerdrTerminal> {
    return callOnDedicatedConnection(
      (label) => this.openLabeledConnection(label),
      "run",
      "terminal.run",
      {
        argv: [...params.argv],
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.on !== undefined ? { on: params.on } : {}),
        ...(params.name !== undefined ? { name: params.name } : {}),
        ...(params.labels !== undefined ? { labels: { ...params.labels } } : {}),
        ...(params.env !== undefined ? { env: { ...params.env } } : {}),
        ...(params.noParent !== undefined ? { no_parent: params.noParent } : {}),
        ...(params.outliveParent !== undefined
          ? { outlive_parent: params.outliveParent }
          : {}),
        ...(params.noNotify !== undefined ? { no_notify: params.noNotify } : {}),
      },
      HerdrTerminalSchema,
      RUN_CALL_TIMEOUT_MS,
    );
  }
}

export function createHerdrDispatch(
  options: HerdrDispatchOptions,
): HerdrDispatchPort {
  return new HerdrDispatchImpl(options);
}

export function createDeniedHerdrDispatch(
  reason = "herdr dispatch port is disabled",
): HerdrDispatchPort {
  return {
    sendToTerminal(): Promise<HerdrSendResult> {
      return Promise.reject(new HerdrDispatchDeniedError("terminal.send", reason));
    },
    runTerminal(): Promise<HerdrTerminal> {
      return Promise.reject(new HerdrDispatchDeniedError("terminal.run", reason));
    },
  };
}
