import { createHubBoundaryRuleFixture } from "./hub-boundary-rule-fixtures.ts";
import { noNonHubAiDispatchRule } from "./no-non-hub-ai-dispatch.ts";

const fx = createHubBoundaryRuleFixture("orca-ai-dispatch-rule-");

const IMP_HERDR = 'import type { HerdrClientPort } from "../adapters/herdr-types.ts";\n';
const IMP_CONN = 'import type { HerdrConnection } from "../adapters/herdr-connection.ts";\n';
const IMP_ACTION = 'import type { AgentActionService } from "./agent-action-service.ts";\n';
const IMP_LAUNCH = 'import type { AgentLaunchService } from "./agent-launch-service.ts";\n';
const IMP_RUNTIME = 'import type { HubRoleRuntimePort } from "./hub-types.ts";\n';

fx.ruleTester.run("no-non-hub-ai-dispatch", noNonHubAiDispatchRule, {
  valid: [
    // 字符串里带括号、注释、只读查询不误报
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export async function safeRead(c: HerdrClientPort): Promise<unknown> { const note = "call sendToTerminal() and runTerminal()"; void note; return c.listTerminals(); }`,
    },
    // 中枢执行器合法发话与重起角色
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor-wake.ts"),
      code: `${IMP_RUNTIME}export async function executeWakeSlot(r: HubRoleRuntimePort): Promise<unknown> { return r.dispatchWake({ wakeId: "w1" }); }`,
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor-actions.ts"),
      code: `${IMP_RUNTIME}export async function executeRespawnRoleAction(r: HubRoleRuntimePort): Promise<unknown> { return r.respawnLostRole?.({ roleSlotKey: "k1" }); }`,
    },
    // 交办人看板发话合法出口：AgentActionServiceImpl.sendMessage 调 herdrClient.sendToTerminal
    {
      filename: fx.file("apps/server/src/service/agent-action-service.ts"),
      code: `${IMP_HERDR}export interface AgentActionService { sendMessage(input: { readonly text: string }): Promise<unknown>; } export class AgentActionServiceImpl implements AgentActionService { constructor(private readonly c: HerdrClientPort) {} sendMessage(): Promise<unknown> { return this.c.sendToTerminal ? this.c.sendToTerminal({ terminal: "t1", text: "hi" }) : Promise.resolve(); } }`,
    },
    // 交办人手动起 AI 合法出口：AgentLaunchServiceImpl.launchAgent 调 herdrClient.runTerminal
    {
      filename: fx.file("apps/server/src/service/agent-launch-service.ts"),
      code: `${IMP_HERDR}export interface AgentLaunchService { launchAgent(input: { readonly provider: string }): Promise<unknown>; } export class AgentLaunchServiceImpl implements AgentLaunchService { constructor(private readonly c: HerdrClientPort) {} launchAgent(): Promise<unknown> { return this.c.runTerminal ? this.c.runTerminal({ argv: ["claude"] }) : Promise.resolve(); } }`,
    },
    // oRPC 路由按调用方核对放行：仅 guarded.agents.sendMessage.handler / guarded.agents.launch.handler
    {
      filename: fx.file("apps/server/src/api/orpc-router.ts"),
      code: [
        'import type { AgentActionService } from "../service/agent-action-service.ts";',
        'import type { AgentLaunchService } from "../service/agent-launch-service.ts";',
        "interface H { handler(fn: () => Promise<unknown>): unknown }",
        "export function wire(g: { agents: { sendMessage: H; launch: H } }, a: AgentActionService, l: AgentLaunchService): unknown {",
        "  return [g.agents.sendMessage.handler(() => a.sendMessage({ text: 'ok' })), g.agents.launch.handler(() => l.launchAgent({ provider: 'claude_code' }))];",
        "}",
      ].join("\n"),
    },
    // 契约严格限定 owner-only
    {
      filename: fx.file("packages/contract/src/segment3-contract.ts"),
      code: [
        'import { defineProcedure } from "./procedure.ts";',
        'const OWNER_ONLY = { auth: "bearer", allowedIdentities: ["owner"] } as const;',
        'export const sendAgentMessageProcedure = defineProcedure({ access: OWNER_ONLY });',
      ].join("\n"),
    },
    // 看板输入框合法发送出口与数组索引不误报
    {
      filename: fx.file("apps/board/src/use-composer.ts"),
      code: "export function useSendMessageMutation(api: { client: { agents: { sendMessage(x: string): void } } }): void { api.client.agents.sendMessage('hi'); }",
    },
    {
      filename: fx.file("apps/board/src/board-view.ts"),
      code: "export function pick(group: { readonly agents: readonly string[] }, idx: number): string | undefined { return group.agents[idx]; }",
    },
    // 非 AI 进程启动合法放行（git / ps）
    {
      filename: fx.file("apps/server/src/adapters/project-resolver.ts"),
      code: 'import { execFile } from "node:child_process"; export function checkGit(): unknown { return execFile("git", ["status"]); }',
    },
  ],
  invalid: [
    // 绕法 1：非授权业务服务直接调 sendToTerminal / runTerminal
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { return c.sendToTerminal?.({ terminal: "t", text: "x" }); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "sendToTerminal" } }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { return c.runTerminal?.({ argv: ["claude"] }); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "runTerminal" } }],
    },
    // 绕法 2：合法文件内的非法方法调用（证明不是文件名白名单）
    {
      filename: fx.file("apps/server/src/service/agent-action-service.ts"),
      code: `${IMP_HERDR}export interface AgentActionService { sendMessage(input: { readonly text: string }): Promise<unknown>; } export class AgentActionServiceImpl { constructor(private readonly c: HerdrClientPort) {} uploadImage(): unknown { return this.c.sendToTerminal?.({ terminal: "t", text: "x" }); } }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "sendToTerminal" } }],
    },
    // 绕法 3：非授权调用方调 AgentActionService.sendMessage / AgentLaunchService.launchAgent
    {
      filename: fx.file("apps/server/src/service/question-service.ts"),
      code: `${IMP_ACTION}export function bad(s: AgentActionService): unknown { return s.sendMessage({ text: "bypass" }); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "agentAction.sendMessage" } }],
    },
    {
      filename: fx.file("apps/server/src/service/question-service.ts"),
      code: `${IMP_LAUNCH}export function bad(s: AgentLaunchService): unknown { return s.launchAgent({ provider: "agy" }); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "agentLaunch.launchAgent" } }],
    },
    // 绕法 4：orpc-router.ts 内挂错到非 owner 路由 handler
    {
      filename: fx.file("apps/server/src/api/orpc-router.ts"),
      code: [
        'import type { AgentActionService } from "../service/agent-action-service.ts";',
        "interface H { handler(fn: () => Promise<unknown>): unknown }",
        "export function wire(g: { questions: { register: H } }, a: AgentActionService): unknown {",
        "  return g.questions.register.handler(() => a.sendMessage({ text: 'escalate' }));",
        "}",
      ].join("\n"),
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "agentAction.sendMessage" } }],
    },
    // 绕法 5：把 owner-only 契约放开给 AI 角色
    {
      filename: fx.file("packages/contract/src/segment3-contract.ts"),
      code: [
        'import { defineProcedure } from "./procedure.ts";',
        'const BAD = { auth: "bearer", allowedIdentities: ["owner", "role"] } as const;',
        'export const sendAgentMessageProcedure = defineProcedure({ access: BAD });',
      ].join("\n"),
      errors: [{ messageId: "nonOwnerProcedureAccess" }],
    },
    // 绕法 6：别名导入与命名空间导入 herdr-actions
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_CONN}import { callSendToTerminal as sneak } from "../adapters/herdr-actions.ts"; export function bad(c: HerdrConnection): unknown { return sneak(c, "hi"); }`,
      errors: [
        { messageId: "unauthorizedAiDispatch", data: { action: "callSendToTerminal" } },
        { messageId: "unauthorizedAiDispatch", data: { action: "callSendToTerminal" } },
      ],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_CONN}import * as actions from "../adapters/herdr-actions.ts"; export function bad(c: HerdrConnection, k: string): unknown { return actions[k as never]; }`,
      errors: [{ messageId: "dynamicRestrictedAccess", data: { target: "herdr-actions" } }],
    },
    // 绕法 7：解构重命名、变量别名、对象展开复制
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { const { sendToTerminal: f } = c; return f?.({ terminal: "t", text: "x" }); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "sendToTerminal" } }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { const copy = { ...c }; return copy.runTerminal?.({ argv: ["claude"] }); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "runTerminal" } }],
    },
    // 绕法 8：字符串拼接计算属性、动态属性名、Reflect.get、Object.values
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { return c["send" + "ToTerminal"]?.({ terminal: "t", text: "x" }); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "sendToTerminal" } }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort, key: string): unknown { return (c as Record<string, unknown>)[key]; }`,
      errors: [{ messageId: "dynamicRestrictedAccess", data: { target: "HerdrClientPort" } }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { return Reflect.get(c, "sendToTerminal"); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "sendToTerminal" } }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { return Object.values(c); }`,
      errors: [{ messageId: "dynamicRestrictedAccess", data: { target: "HerdrClientPort" } }],
    },
    // 绕法 9：HerdrConnection.call 传拼接 terminal.send 或非常量变量动态 RPC 方法名
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_CONN}export function bad(c: HerdrConnection): unknown { return c.call("terminal." + "send", {}); }`,
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "terminal.send" } }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_CONN}export function bad(c: HerdrConnection): unknown { const m = "terminal." + "send"; return c.call(m, {}); }`,
      errors: [{ messageId: "dynamicHerdrRpc" }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_CONN}export function bad(c: HerdrConnection, m: string): unknown { return c.call(m, {}); }`,
      errors: [{ messageId: "dynamicHerdrRpc" }],
    },
    // 绕法 10：定时回调（直接、合法文件内、间接调用、别名定时器）
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor-wake.ts"),
      code: `${IMP_RUNTIME}export function executeWakeSlot(r: HubRoleRuntimePort): void { setTimeout(() => { void r.dispatchWake({ wakeId: "w1" }); }, 100); }`,
      errors: [{ messageId: "timerAiDispatch", data: { action: "dispatchWake" } }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor-wake.ts"),
      code: [
        IMP_RUNTIME,
        'function inner(r: HubRoleRuntimePort): void { void r.dispatchWake({ wakeId: "w1" }); }',
        "export function startLoop(r: HubRoleRuntimePort): void { const t = globalThis.setInterval; t(() => { inner(r); }, 5000); }",
      ].join("\n"),
      errors: [{ messageId: "timerAiDispatch", data: { action: "dispatchWake" } }],
    },
    // 绕法 11：child_process 别名/promisify/shell 与 execOnMachine 直接起 AI 或 hc send
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: 'import { spawn as run } from "node:child_process"; export function bad(): unknown { return run("/usr/local/bin/claude", ["-p", "hi"]); }',
      errors: [{ messageId: "directProcessAiLaunch" }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: 'import { execFile } from "node:child_process"; import { promisify } from "node:util"; const ef = promisify(execFile); export function bad(): unknown { return ef("hc", ["send", "t1", "hi"]); }',
      errors: [{ messageId: "directProcessAiLaunch" }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: 'import { spawn } from "node:child_process"; export function bad(): unknown { return spawn("bash", ["-c", "hc run -- agy"]); }',
      errors: [{ messageId: "directProcessAiLaunch" }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_HERDR}export function bad(c: HerdrClientPort): unknown { return c.execOnMachine({ machineName: "m1", argv: ["hc", "send", "t1", "hi"], timeoutSeconds: 5 }); }`,
      errors: [{ messageId: "directProcessAiLaunch" }],
    },
    // 绕法 12：看板非输入框组件私自发话
    {
      filename: fx.file("apps/board/src/use-board-effects.ts"),
      code: "export function autoPing(api: { client: { agents: { sendMessage(x: string): void } } }): void { api.client.agents.sendMessage('ping'); }",
      errors: [{ messageId: "unauthorizedAiDispatch", data: { action: "board.sendMessage" } }],
    },
  ],
});
