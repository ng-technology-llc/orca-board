// #259 验收用：假 herdr。只在内存里记终端、记调用，不碰真的 herdr-core 会话。
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentIdSchema, LOCAL_MACHINE_CODE, type AgentId } from "@orca-board/contract";
import { fakeHcExecResult } from "../../../../adapters/herdr-exec-test-fixture.ts";
import type {
  HerdrClientPort, HerdrRunParams, HerdrSendParams, HerdrSendResult, HerdrTerminal,
} from "../../../../adapters/herdr-types.ts";

/** 与 HerdrDispatchPort 同形（派发口的类型只许受控处引用，这里按形状自己声明）。 */
export interface FakeDispatchPort {
  runTerminal(params: HerdrRunParams): Promise<HerdrTerminal>;
  sendToTerminal(params: HerdrSendParams): Promise<HerdrSendResult>;
}

export const SLOT_LABEL = "orca.role_slot_key";
export const INSTANCE_LABEL = "orca.role_instance_id";
const FAKE_CREATED_MS = Date.parse("2026-12-07T15:00:00.000Z");

export interface FakeTerm {
  readonly address: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly argv: readonly string[];
  readonly cwd: string;
  alive: boolean;
}

export class FakeHerdr {
  readonly terms = new Map<string, FakeTerm>();
  readonly runCalls: HerdrRunParams[] = [];
  readonly sendCalls: { readonly terminal: string; readonly text: string }[] = [];
  readonly interrupted: string[] = [];
  seq = 0;
  failRun = false;
  private readonly defaultCwd: string;

  constructor(defaultCwd: string) {
    this.defaultCwd = defaultCwd;
  }

  clone(): FakeHerdr {
    const copy = new FakeHerdr(this.defaultCwd);
    copy.seq = this.seq;
    for (const [address, term] of this.terms) copy.terms.set(address, { ...term });
    copy.runCalls.push(...this.runCalls);
    copy.sendCalls.push(...this.sendCalls);
    copy.interrupted.push(...this.interrupted);
    return copy;
  }

  addTerminal(labels: Record<string, string>, cwd: string): FakeTerm {
    this.seq += 1;
    const term: FakeTerm = { address: `term-${String(this.seq)}`, labels, argv: ["fake"], cwd, alive: true };
    this.terms.set(term.address, term);
    return term;
  }

  alive(): FakeTerm[] {
    return [...this.terms.values()].filter((t) => t.alive);
  }

  agentIdOf(term: FakeTerm): AgentId {
    return AgentIdSchema.parse(`${LOCAL_MACHINE_CODE}:${term.address}`);
  }

  findByAgentId(agentId: string): FakeTerm | null {
    const address = agentId.slice(LOCAL_MACHINE_CODE.length + 1);
    const term = this.terms.get(address);
    return term !== undefined && term.alive ? term : null;
  }

  toHerdrTerminal(term: FakeTerm): HerdrTerminal {
    return {
      address: term.address, parent: null, labels: { ...term.labels }, argv: [...term.argv], cwd: term.cwd, state: "live",
      created_ms: FAKE_CREATED_MS, title: "role", turn: 0, reported: true,
    };
  }

  dispatchPort(): FakeDispatchPort {
    return {
      runTerminal: (params) => {
        this.runCalls.push(params);
        if (this.failRun) return Promise.reject(new Error("FAKE_HERDR_RUN_TIMEOUT"));
        const term = this.addTerminal({ ...(params.labels ?? {}) }, params.cwd ?? this.defaultCwd);
        return Promise.resolve(this.toHerdrTerminal(term));
      },
      sendToTerminal: (params) => {
        this.sendCalls.push({ terminal: params.terminal, text: params.text });
        return Promise.resolve({ turn: 1 });
      },
    };
  }

  clientPort(stagedRoot: string): HerdrClientPort {
    return {
      start: () => Promise.resolve(),
      close: () => Promise.resolve(),
      isConnected: () => true,
      listTerminals: () =>
        Promise.resolve({ terminals: this.alive().map((t) => this.toHerdrTerminal(t)), hidden_finished: 0, machines: [] }),
      listMachines: () => Promise.resolve([]),
      readTerminalScreen: () => Promise.resolve({ text: "", complete: true, how: "pty" }),
      putTerminalFile: () => Promise.resolve({ path: "", bytes: 0 }),
      execOnMachine: () =>
        Promise.resolve(fakeHcExecResult({ stdout: JSON.stringify({ dir: join(stagedRoot, "remote-staged"), nodeExec: process.execPath }) })),
      interruptTerminal: (params) => {
        this.interrupted.push(params.terminal);
        const term = this.terms.get(params.terminal);
        if (term !== undefined) term.alive = false;
        return Promise.resolve({ outcome: "exited", key: "ctrl_c" });
      },
    };
  }
}

export interface ForeignDir {
  readonly dir: string;
  readonly marker: string;
  readonly content: string;
}

export function makeForeignDir(root: string, name: string): ForeignDir {
  const dir = mkdtempSync(join(root, `${name}-`));
  mkdirSync(join(dir, "work"), { recursive: true });
  const marker = join(dir, "work", "keep.txt");
  const content = `keep-${name}`;
  writeFileSync(marker, content);
  return { dir, marker, content };
}
