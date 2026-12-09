import { Server, Socket } from "node:net";
import { DEFAULT_SERVER_PORT, ORCA_PORT_ENV } from "@orca-board/host-runtime";

const INSTALLED_KEY = Symbol.for("orca-board.test-runner-isolation.port-guard");

function parsePortCandidate(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/u.test(trimmed)) {
      return Number.parseInt(trimmed, 10);
    }
  }
  return null;
}

function extractTargetPort(args: readonly unknown[]): number | null {
  let first: unknown = args[0];
  if (Array.isArray(first)) {
    first = first[0];
  }
  if (typeof first === "object" && first !== null && "port" in first) {
    const portValue: unknown = Reflect.get(first, "port");
    return parsePortCandidate(portValue);
  }
  return parsePortCandidate(first);
}

function createBlockedPortError(operation: "listen" | "connect"): Error {
  const message =
    `Refused ${operation} on port ${String(DEFAULT_SERVER_PORT)} in test runner: ` +
    `port ${String(DEFAULT_SERVER_PORT)} is reserved for the owner's copy. ` +
    `Use port 0 instead (listen(0), --port 0, or ${ORCA_PORT_ENV}=0).`;
  return Object.assign(new Error(message), {
    code: "ERR_ORCA_OWNER_PORT_BLOCKED",
  });
}

function patchPrototypeMethod(
  proto: object,
  methodName: "listen" | "connect",
  onBlocked: (instance: unknown, err: Error) => unknown,
): void {
  const original: unknown = Reflect.get(proto, methodName);
  if (typeof original !== "function") {
    throw new Error(`Expected net.${methodName} to be a function.`);
  }
  Object.defineProperty(proto, methodName, {
    configurable: true,
    writable: true,
    value: function patchedNetMethod(this: unknown, ...args: unknown[]): unknown {
      if (extractTargetPort(args) === DEFAULT_SERVER_PORT) {
        return onBlocked(this, createBlockedPortError(methodName));
      }
      const result: unknown = Reflect.apply(original, this, args);
      return result;
    },
  });
}

export function installOwnerPortGuard(): void {
  if (Reflect.get(globalThis, INSTALLED_KEY) === true) {
    return;
  }
  patchPrototypeMethod(Server.prototype, "listen", (self, err) => {
    if (self instanceof Server) {
      process.nextTick(() => {
        self.emit("error", err);
      });
    }
    return self;
  });
  patchPrototypeMethod(Socket.prototype, "connect", (self, err) => {
    if (self instanceof Socket) {
      process.nextTick(() => {
        self.destroy(err);
      });
    }
    return self;
  });
  Reflect.set(globalThis, INSTALLED_KEY, true);
}
