import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import {
  ALT_SCREEN_ENTER,
  ALT_SCREEN_EXIT,
  CURSOR_HIDE,
  CURSOR_SHOW,
  SCREEN_CLEAR_HOME,
  createDefaultPairingScreenSession,
  type PairingScreenInputStream,
  type PairingScreenIo,
  type PairingScreenOutputStream,
  type PairingScreenSignalTarget,
} from "./qr.ts";

afterEach(() => {
  vi.useRealTimers();
});

function createFakeTtyIo(options: {
  readonly stdinTty?: boolean;
  readonly stdoutTty?: boolean;
  readonly initialRaw?: boolean;
} = {}): {
  readonly io: PairingScreenIo;
  readonly stdinEmitter: EventEmitter;
  readonly signalEmitter: EventEmitter;
  readonly writes: string[];
  readonly rawModes: boolean[];
  readonly state: { resumed: number; paused: number };
} {
  const stdinEmitter = new EventEmitter();
  const signalEmitter = new EventEmitter();
  const writes: string[] = [];
  const rawModes: boolean[] = [];
  const state = { resumed: 0, paused: 0 };

  const stdin: PairingScreenInputStream = {
    ...(options.stdinTty !== undefined ? { isTTY: options.stdinTty } : {}),
    ...(options.initialRaw !== undefined ? { isRaw: options.initialRaw } : {}),
    setRawMode: (mode: boolean) => {
      rawModes.push(mode);
    },
    resume: () => {
      state.resumed += 1;
    },
    pause: () => {
      state.paused += 1;
    },
    on: (event, listener) => {
      stdinEmitter.on(event, listener);
    },
    off: (event, listener) => {
      stdinEmitter.off(event, listener);
    },
  };
  const stdout: PairingScreenOutputStream = {
    ...(options.stdoutTty !== undefined ? { isTTY: options.stdoutTty } : {}),
    write: (text: string) => {
      writes.push(text);
    },
  };
  const signals: PairingScreenSignalTarget = {
    on: (event, listener) => {
      signalEmitter.on(event, listener);
    },
    off: (event, listener) => {
      signalEmitter.off(event, listener);
    },
  };
  return {
    io: { stdin, stdout, signals },
    stdinEmitter,
    signalEmitter,
    writes,
    rawModes,
    state,
  };
}

it("returns strict boolean from isInteractiveTty even when stream isTTY is undefined", () => {
  const piped = createFakeTtyIo({});
  expect(createDefaultPairingScreenSession(piped.io).isInteractiveTty()).toBe(false);

  const halfTty = createFakeTtyIo({ stdinTty: true });
  expect(createDefaultPairingScreenSession(halfTty.io).isInteractiveTty()).toBe(false);

  const fullTty = createFakeTtyIo({ stdinTty: true, stdoutTty: true });
  expect(createDefaultPairingScreenSession(fullTty.io).isInteractiveTty()).toBe(true);
});

it("enters alternate screen, ignores non-exit keys, wipes and restores terminal cleanly on exit key", async () => {
  const fake = createFakeTtyIo({
    stdinTty: true,
    stdoutTty: true,
    initialRaw: false,
  });
  const session = createDefaultPairingScreenSession(fake.io);

  const pending = session.show({ content: "PAIRING_CONTENT", timeoutMs: 60_000 });
  expect(fake.writes).toEqual([
    `${ALT_SCREEN_ENTER}${CURSOR_HIDE}${SCREEN_CLEAR_HOME}PAIRING_CONTENT\n`,
  ]);
  expect(fake.rawModes).toEqual([true]);

  fake.stdinEmitter.emit("data", Buffer.from("x", "utf8"));
  expect(fake.writes).toHaveLength(1);

  fake.stdinEmitter.emit("data", Buffer.from("q", "utf8"));
  const result = await pending;
  expect(result).toEqual({ reason: "user_exit" });
  expect(fake.writes).toEqual([
    `${ALT_SCREEN_ENTER}${CURSOR_HIDE}${SCREEN_CLEAR_HOME}PAIRING_CONTENT\n`,
    `${SCREEN_CLEAR_HOME}${CURSOR_SHOW}${ALT_SCREEN_EXIT}`,
  ]);
  expect(fake.rawModes).toEqual([true, false]);
  expect(fake.state).toEqual({ resumed: 1, paused: 1 });
  expect(fake.stdinEmitter.listenerCount("data")).toBe(0);
  expect(fake.signalEmitter.listenerCount("SIGINT")).toBe(0);
  expect(fake.signalEmitter.listenerCount("SIGTERM")).toBe(0);
});

it("clears alternate screen and restores raw mode on SIGINT and on TTL expiration", async () => {
  const sigFake = createFakeTtyIo({
    stdinTty: true,
    stdoutTty: true,
    initialRaw: true,
  });
  const sigPending = createDefaultPairingScreenSession(sigFake.io).show({
    content: "SIG_CONTENT",
    timeoutMs: 60_000,
  });
  sigFake.signalEmitter.emit("SIGINT");
  expect(await sigPending).toEqual({ reason: "signal" });
  expect(sigFake.writes[1]).toBe(
    `${SCREEN_CLEAR_HOME}${CURSOR_SHOW}${ALT_SCREEN_EXIT}`,
  );
  expect(sigFake.rawModes).toEqual([true, true]);

  vi.useFakeTimers();
  const ttlFake = createFakeTtyIo({
    stdinTty: true,
    stdoutTty: true,
    initialRaw: false,
  });
  const ttlPending = createDefaultPairingScreenSession(ttlFake.io).show({
    content: "TTL_CONTENT",
    timeoutMs: 2000,
  });
  await vi.advanceTimersByTimeAsync(2000);
  expect(await ttlPending).toEqual({ reason: "expired" });
  expect(ttlFake.writes[1]).toBe(
    `${SCREEN_CLEAR_HOME}${CURSOR_SHOW}${ALT_SCREEN_EXIT}`,
  );
  expect(ttlFake.state.paused).toBe(1);
});
