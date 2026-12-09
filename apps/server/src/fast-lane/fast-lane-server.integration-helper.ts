// #283 5a④ / 5a⑫ / 5a⑬ 用：进程内起一个真后台（真鉴权中间件、真 SQLite、真角色运行时），外部边界全换成可记录的假实现：
// herdr（起终端 / 打断）、对话文件定位（sessionLocator）、对话文件读取（localFileReader）、合入口（FrontGateMergePort）、合入门 GitHub 读取。
// 数据和配置全在 mkdtemp 的临时 ORCA_HOME，端口用 0，不碰本机常驻服务。
// 假定：StartServerOptions 新增 fastLanePorts: { mergePort, githubRunApi }；RunningServer 新增 hubService（见提交说明）。
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentIdSchema, CONTRACT_VERSION, CONTRACT_VERSION_HEADER, ConversationSessionIdSchema, GitBranchNameSchema, GithubRepoSlugSchema,
  IdentitySchema, RemoteRepoProjectIdSchema, listContractProcedures, parseJson, type AgentId, type Identity, type RoleKind, type WorkGroupId,
} from "@orca-board/contract";
import * as contractExports from "@orca-board/contract";
import { z } from "zod";
import type { RebaseMergeInput, RebaseMergeOutcome } from "../adapters/front-gate/outbound-types.ts";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import {
  startServer, type FileSliceReaderPort, type HerdrClientPort, type HerdrDispatchPort, type RunningServer, type SessionLocatorPort,
} from "../index.ts";
import { createFakeGithub } from "../service/front-gate/merge-gate/merge-gate-fake-github-test-fixture.ts";
import { FAKE_REPO, jsonResponse, type FakeApiRequest, type FakeApiResponse } from "../service/front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import { baselineScenario, type GateScenario } from "../service/front-gate/merge-gate/merge-gate-scenario-test-fixture.ts";

export const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
export const ISSUE = 2830;
const AnyRecord = z.record(z.string(), z.unknown());
type Router = Parameters<typeof listContractProcedures>[0];

/** 测试里可观察、可调的记录与开关（起后台前就建好，假实现直接引用它）。 */
interface ServerRecorder {
  readonly orcaHome: string;
  readonly projectDir: string;
  readonly scenario: GateScenario;
  readonly pull: { merged?: boolean };
  readonly mergeCalls: RebaseMergeInput[];
  /** 外部调用发生先后；每条带调用那一刻被盯凭证的状态（live / revoked / none）。 */
  readonly trace: string[];
  readonly runTerminalCalls: Parameters<HerdrDispatchPort["runTerminal"]>[0][];
  readonly transcriptPath: string;
  /** 对话文件前几次读取返回「读不到」，模拟停机后的读取重试。 */
  failReadsRemaining: number;
  /** 每次读不到时调一下（测试用它在重试窗口里拿角色凭证去调 orca）。 */
  onReadRetry: (() => Promise<void>) | null;
  watchedToken: string | null;
  tokenIsLive: ((token: string) => boolean) | null;
}

export interface ServerEnv extends ServerRecorder {
  readonly server: RunningServer;
  close(): Promise<void>;
}

const openEnvs: ServerEnv[] = [];

/** afterAll 用：关掉本文件起过的所有后台并删临时目录（起失败的已在起的时候删掉）。 */
export async function closeAllServers(): Promise<void> {
  while (openEnvs.length > 0) await openEnvs.pop()?.close();
}

function tokenState(rec: ServerRecorder): string {
  if (rec.watchedToken === null || rec.tokenIsLive === null) return "none";
  return rec.tokenIsLive(rec.watchedToken) ? "live" : "revoked";
}

function writeConfig(orcaHome: string, hubLines: readonly string[]): void {
  const swapBin = join(orcaHome, "agy-swap");
  const payload = { schemaVersion: 1, activeAccountNumber: 1, accounts: [{ number: 1, email: "a@example.invalid", active: true, disabled: false, quarantined: false, usageStatus: "ok", usage: {} }] };
  writeFileSync(swapBin, `#!/usr/bin/env bash\ncat << 'JSON'\n${JSON.stringify(payload)}\nJSON\n`, { encoding: "utf8", mode: 0o700 });
  chmodSync(swapBin, 0o700);
  const models = (["worker", "verifier", "diagnostician"] as const).map((role) =>
    `[[models]]\nrole = "${role}"\nprovider = "agy"\nmodel = "${role === "worker" ? "Gemini 4 Neon (High)" : "Gemini 4 Carbon (High)"}"`);
  mkdirSync(join(orcaHome, "config"), { recursive: true });
  writeFileSync(join(orcaHome, "config", "config.toml"), [
    "[hub]", ...hubLines, "[providers.agy]",
    `launch_command = [${JSON.stringify(swapBin)}, "run", "{slot}", "--no-failover", "--"]`,
    `quota_command = [${JSON.stringify(swapBin)}, "list", "--json"]`, ...models,
  ].join("\n"), { encoding: "utf8", mode: 0o600 });
}

function buildFakeHerdr(rec: ServerRecorder): { readonly herdrClient: HerdrClientPort; readonly herdrDispatch: HerdrDispatchPort } {
  const live = new Map<string, HerdrTerminal>();
  let emit: ((ev: { readonly seq: number; readonly type: string; readonly terminal: string | null; readonly data: unknown }) => Promise<void>) | null = null;
  let seq = 0;
  const herdrClient: HerdrClientPort = {
    start: (handlers) => { emit = async (ev) => { await handlers.onEvent(ev); }; return Promise.resolve(handlers.onSnapshot({ source: "initial", seq: 0, terminals: [], machines: [] })); },
    close: () => Promise.resolve(), isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [...live.values()], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    readTerminalScreen: () => Promise.resolve({ text: "", complete: true, how: "pty" }),
    putTerminalFile: () => Promise.resolve({ path: "", bytes: 0 }),
    execOnMachine: () => Promise.resolve(fakeHcExecResult()),
    interruptTerminal: (params) => {
      rec.trace.push(`interrupt:${tokenState(rec)}`);
      const cur = live.get(params.terminal);
      if (cur !== undefined) live.set(params.terminal, { ...cur, state: "finished", exit_code: 0 });
      return Promise.resolve({ outcome: "exited", key: "ctrl_c" });
    },
  };
  const herdrDispatch: HerdrDispatchPort = {
    runTerminal: async (params) => {
      rec.runTerminalCalls.push(params);
      seq += 1;
      const term: HerdrTerminal = { address: `t-${String(seq)}`, labels: params.labels ?? {}, argv: [...params.argv], cwd: params.cwd ?? rec.projectDir, state: "live", created_ms: Date.now(), title: params.name ?? "role", turn: 0, reported: true };
      live.set(term.address, term);
      if (emit !== null) await emit({ seq, type: "created", terminal: term.address, data: term });
      return term;
    },
    sendToTerminal: () => Promise.resolve({ turn: 1 }),
  };
  return { herdrClient, herdrDispatch };
}

function buildTranscriptFakes(rec: ServerRecorder): { readonly sessionLocator: SessionLocatorPort; readonly localFileReader: FileSliceReaderPort } {
  const gate = async (label: string): Promise<boolean> => {
    if (rec.failReadsRemaining > 0) {
      rec.failReadsRemaining -= 1;
      rec.trace.push(`read_fail:${tokenState(rec)}`);
      await rec.onReadRetry?.();
      return false;
    }
    rec.trace.push(`${label}:${tokenState(rec)}`);
    return true;
  };
  const missing = { exists: false, inode: "", sizeBytes: 0 } as const;
  return {
    sessionLocator: {
      locate: () => {
        rec.trace.push(`locate:${tokenState(rec)}`);
        return Promise.resolve({ kind: "located", session: { provider: "agy", sessionId: ConversationSessionIdSchema.parse("fl283-session"), filePath: rec.transcriptPath, fullFilePath: null, fileExists: true } });
      },
    },
    localFileReader: {
      statFile: async (filePath) => {
        if (filePath !== rec.transcriptPath || !(await gate("stat"))) return { ...missing, mtimeMs: 0 };
        const st = statSync(filePath);
        return { exists: true, inode: String(st.ino), sizeBytes: st.size, mtimeMs: st.mtimeMs };
      },
      readRange: async (filePath, offsetBytes, maxBytes) => {
        if (filePath !== rec.transcriptPath || !(await gate("read"))) return { ...missing, offsetBytes, bytes: Buffer.alloc(0) };
        const all = readFileSync(filePath);
        return { exists: true, inode: String(statSync(filePath).ino), sizeBytes: all.length, offsetBytes, bytes: all.subarray(offsetBytes, offsetBytes + maxBytes) };
      },
      readTail: () => Promise.resolve({ ...missing, offsetBytes: 0, bytes: Buffer.alloc(0) }),
    },
  };
}

function buildFastLanePorts(rec: ServerRecorder) {
  return {
    mergePort: {
      rebaseMerge: (input: RebaseMergeInput): Promise<RebaseMergeOutcome> => {
        rec.mergeCalls.push(input);
        rec.pull.merged = true;
        return Promise.resolve({ kind: "merged", mergedSha: input.expectedHeadSha });
      },
    },
    githubRunApi: async (req: FakeApiRequest): Promise<FakeApiResponse> => {
      const res = await createFakeGithub(rec.scenario.state).runApi(req);
      if (rec.pull.merged !== true || !/\/pulls\/\d+$/u.test(req.path) || res.kind !== "response") return res;
      return jsonResponse(200, { ...AnyRecord.parse(res.body), merged: true, state: "closed" });
    },
  };
}

export async function startFastLaneServer(options: { readonly hubLines?: readonly string[] } = {}): Promise<ServerEnv> {
  const orcaHome = mkdtempSync(join(tmpdir(), "orca-283-srv-"));
  const rec: ServerRecorder = {
    orcaHome, projectDir: join(orcaHome, "project"), scenario: baselineScenario(), pull: {}, mergeCalls: [], trace: [], runTerminalCalls: [],
    transcriptPath: join(orcaHome, "transcript.jsonl"), failReadsRemaining: 0, onReadRetry: null, watchedToken: null, tokenIsLive: null,
  };
  mkdirSync(rec.projectDir, { recursive: true });
  writeConfig(orcaHome, options.hubLines ?? ["auto_merge_enabled = false"]);
  const server = await startServer({
    configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0" } },
    ...buildFakeHerdr(rec), ...buildTranscriptFakes(rec),
    projectResolver: { resolveProject: () => Promise.resolve({ kind: "remote_repo", id: PROJECT_ID, machineCode: null, name: "demo" }), clearCache: () => undefined },
    isolationChecker: { checkAiAccountMachine: () => Promise.resolve({ ok: true }) },
    resolveProjectCwd: () => rec.projectDir,
    fastLanePorts: buildFastLanePorts(rec),
  }).catch((err: unknown) => { rmSync(orcaHome, { recursive: true, force: true }); throw err; });
  rec.tokenIsLive = (token) => server.authService.authenticateBearerHeader(`Bearer ${token}`) !== null;
  const env: ServerEnv = Object.assign(rec, {
    server,
    close: async (): Promise<void> => { await server.stop(); rmSync(orcaHome, { recursive: true, force: true }); },
  });
  openEnvs.push(env);
  server.frontGateStore.registerProjectRepo({ projectId: PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse(FAKE_REPO), remoteUrl: `https://github.com/${FAKE_REPO}.git`, updatedAt: "2026-12-07T10:00:00.000Z" });
  recordScenarioCommits(env);
  return env;
}

/** 把假 GitHub 上 PR 的提交登记成「经前台推送过」（4a 的逐提交登记表）。 */
export function recordScenarioCommits(env: ServerEnv): void {
  env.server.frontGateStore.recordPushedCommits(env.scenario.registered.map((row) => ({
    projectId: PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse(FAKE_REPO), commitSha: row.sha, branch: GitBranchNameSchema.parse("feat/demo"),
    allNoreply: true, actorKind: "role" as const, actorLabel: "worker", approvedBlockId: null, pushedAt: "2026-12-07T10:00:00.000Z",
  })));
}

/** 真后台发角色凭证（绑定 agentId，撤这个 agent 的凭证时一并失效）。 */
export function roleToken(env: ServerEnv, role: RoleKind, workGroupId: WorkGroupId | null, boundAgentId: AgentId = AgentIdSchema.parse(`m1:fl283-${role}`)): string {
  const identity: Identity = IdentitySchema.parse(workGroupId === null
    ? { kind: "role", role, machineCode: "m1", projectId: PROJECT_ID, workGroupId: null, issueNumber: null }
    : { kind: "role", role, machineCode: "m1", projectId: PROJECT_ID, workGroupId, issueNumber: ISSUE });
  return env.server.authService.issueCredential(identity, undefined, { origin: "restricted_role", boundAgentId, isWorkerRole: role === "worker" }).token;
}

function isRouter(value: unknown): value is Router {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findProcedure(keyPath: string): ReturnType<typeof listContractProcedures>[number] | undefined {
  return Object.entries(contractExports)
    .filter(([name]) => name === "contract" || /^segment\d+Contract$/u.test(name))
    .map(([, value]): unknown => value)
    .filter(isRouter)
    .flatMap((router) => listContractProcedures(router))
    .find((p) => p.keyPath === keyPath);
}

/** 按接口清单里的路由调（路径参数从 input 填，其余放请求体），测试里不写死新接口的路径。 */
export async function callProcedure(env: ServerEnv, token: string, keyPath: string, input: Readonly<Record<string, unknown>>): Promise<{ readonly status: number; readonly body: unknown }> {
  const hit = findProcedure(keyPath);
  if (hit === undefined) throw new Error(`procedure not found in any contract router: ${keyPath}`);
  const route = hit.procedure["~orpc"].route;
  const body: Record<string, unknown> = { ...input };
  const path = (route.path ?? "/").replace(/\{(\w+)\}/gu, (...groups: string[]) => {
    const name = groups[1] ?? "";
    const value = String(body[name]);
    Reflect.deleteProperty(body, name);
    return encodeURIComponent(value);
  });
  const res = await fetch(`${env.server.baseUrl}/api${path}`, {
    method: route.method ?? "POST",
    headers: { authorization: `Bearer ${token}`, [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text.startsWith("{") || text.startsWith("[") ? parseJson(text, z.unknown()) : text };
}
