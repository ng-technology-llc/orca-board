import {
  MAX_OBSERVED_SCREEN_CHARS,
  hasUnscrubbedHomePath,
  type AgentId,
  type AgentSummary,
  type ConversationBlock,
  type ConversationSessionId,
  type PendingQuestion,
  type ProjectKind,
  type QuestionId,
} from "@orca-board/contract";
import { extractObservedQuestionFromBlocks } from "../adapters/observed-question-extractor.ts";
import { scrubHomePaths } from "../adapters/path-scrubber.ts";
import type { BoardService } from "./board-service.ts";
import type { ConversationService } from "./conversation-service.ts";
import { makeObservedQuestionId } from "./question-helpers.ts";

export type ObservedReadOnlyReason =
  | "observed_terminal_only"
  | "login_on_machine";

export interface CollectObservedQuestionsParams {
  readonly boardService: BoardService;
  readonly conversationService?: ConversationService;
  readonly homeDir?: string;
  readonly agentsWithActiveHook: ReadonlySet<AgentId>;
  readonly startingQuestionNumber: number;
  readonly nowIso: string;
}

export interface CollectedObservedQuestions {
  readonly items: readonly PendingQuestion[];
  readonly readOnlyIds: ReadonlyMap<QuestionId, ObservedReadOnlyReason>;
}

const URL_OR_TOKEN_PATTERN = /\b[a-z][a-z0-9+.-]{1,15}:\/\/|\b(?:token|code|secret|state|nonce)=[^\s&]+/iu;
const MAX_FULL_TOOL_INPUT_BYTES = 128 * 1024;
const MAX_FULL_TOOL_INPUT_PAGES = 4;

function sanitizeLoginReason(raw: string | null, homeDir?: string): string | null {
  if (raw === null) return null;
  if (URL_OR_TOKEN_PATTERN.test(raw)) return null;
  const cleaned = scrubHomePaths(raw, homeDir).replace(/\s+/gu, " ").trim();
  if (cleaned.length === 0 || hasUnscrubbedHomePath(cleaned)) return null;
  return cleaned.slice(0, 200);
}

async function readFullToolInput(
  conversationService: ConversationService,
  agentId: AgentId,
  sessionId: ConversationSessionId | null,
  outputId: string,
): Promise<string | null> {
  let cursor: string | undefined;
  let combined = "";
  for (let page = 0; page < MAX_FULL_TOOL_INPUT_PAGES; page += 1) {
    const res = await conversationService.getOutput(
      { kind: "owner" },
      {
        agentId,
        outputId,
        ...(sessionId !== null ? { sessionId } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
        maxBytes: MAX_FULL_TOOL_INPUT_BYTES,
      },
    );
    if (!res.ok) return null;
    combined += res.output.content;
    if (!res.output.hasMore || res.output.nextCursor === null || combined.length >= MAX_FULL_TOOL_INPUT_BYTES) {
      break;
    }
    cursor = res.output.nextCursor;
  }
  return combined.length > 0 ? combined : null;
}

async function resolveTruncatedRunningInput(
  conversationService: ConversationService,
  agentId: AgentId,
  sessionId: ConversationSessionId | null,
  blocks: readonly ConversationBlock[],
): Promise<ReadonlyMap<string, string>> {
  const resolved = new Map<string, string>();
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (block === undefined || block.kind !== "tool_call" || block.status !== "running") continue;
    if (block.inputTruncated && block.inputOutputId !== null) {
      const full = await readFullToolInput(conversationService, agentId, sessionId, block.inputOutputId);
      if (full !== null) resolved.set(block.inputOutputId, full);
    }
    break;
  }
  return resolved;
}

function buildObservedLoginQuestion(
  agent: AgentSummary,
  projectKind: ProjectKind | null,
  projectName: string | null,
  questionNumber: number,
  homeDir: string | undefined,
  readOnlyIds: Map<QuestionId, ObservedReadOnlyReason>,
): PendingQuestion {
  const id = makeObservedQuestionId("login", agent.id);
  readOnlyIds.set(id, "login_on_machine");
  return {
    id, questionNumber, source: "observed", answerableOnBoard: false, kind: "login",
    agentId: agent.id, agentName: agent.name, provider: agent.provider,
    machineCode: agent.machineCode, machineLabel: agent.machineLabel,
    projectId: agent.projectId, projectKind, projectName, isWorkerRole: false,
    askedAt: agent.statusSince,
    login: { scope: "agent", reason: sanitizeLoginReason(agent.activity, homeDir) },
  };
}

async function buildObservedAgentQuestion(params: {
  readonly agent: AgentSummary;
  readonly projectKind: ProjectKind | null;
  readonly projectName: string | null;
  readonly questionNumber: number;
  readonly boardService: BoardService;
  readonly conversationService?: ConversationService;
  readonly homeDir?: string;
  readonly readOnlyIds: Map<QuestionId, ObservedReadOnlyReason>;
}): Promise<PendingQuestion> {
  const { agent, projectKind, projectName, questionNumber } = params;
  if (agent.waitingKind === "login") {
    return buildObservedLoginQuestion(agent, projectKind, projectName, questionNumber, params.homeDir, params.readOnlyIds);
  }
  const id = makeObservedQuestionId("obs", agent.id);
  params.readOnlyIds.set(id, "observed_terminal_only");
  let extracted = null;
  if (params.conversationService !== undefined) {
    const conv = await params.conversationService.getConversation({ kind: "owner" }, { agentId: agent.id, limit: 20 });
    if (conv.ok && conv.output.mode === "conversation") {
      const fullInputs = await resolveTruncatedRunningInput(
        params.conversationService,
        agent.id,
        conv.output.sessionId,
        conv.output.blocks,
      );
      extracted = extractObservedQuestionFromBlocks(
        conv.output.blocks,
        (outputId) => fullInputs.get(outputId) ?? null,
      );
    }
  }
  let fallbackScreen: string | null = null;
  if (extracted === null) {
    const screen = await params.boardService.readTerminalScreen(agent.terminalId, 60);
    if (screen.ok && screen.output.content.trim().length > 0) {
      fallbackScreen = scrubHomePaths(screen.output.content, params.homeDir).slice(0, MAX_OBSERVED_SCREEN_CHARS);
    }
  }
  const base = {
    id, questionNumber, source: "observed" as const, answerableOnBoard: false,
    agentId: agent.id, agentName: agent.name, provider: agent.provider,
    machineCode: agent.machineCode, machineLabel: agent.machineLabel,
    projectId: agent.projectId, projectKind, projectName, isWorkerRole: false, askedAt: agent.statusSince,
    ...(fallbackScreen !== null ? { observedFallbackScreen: fallbackScreen } : {}),
  };
  if (extracted?.kind === "ask_user") return { ...base, kind: "ask_user", askUser: extracted.askUser };
  return {
    ...base,
    kind: "approval",
    approval: extracted?.approval ?? {
      toolName: agent.waitingKind === "answer" ? "question" : "permission",
      summary: agent.activity, command: null, inputPreview: null, suggestions: [],
    },
  };
}

function collectMachineLoginQuestions(
  params: CollectObservedQuestionsParams,
  startingQuestionNumber: number,
  readOnlyIds: Map<QuestionId, ObservedReadOnlyReason>,
): readonly PendingQuestion[] {
  const items: PendingQuestion[] = [];
  let nextSeq = startingQuestionNumber;
  for (const machine of params.boardService.listMachineStates()) {
    if (machine.state !== "needs_login") continue;
    const id = makeObservedQuestionId("login", `machine_${machine.machineCode}`);
    readOnlyIds.set(id, "login_on_machine");
    items.push({
      id,
      questionNumber: nextSeq,
      source: "observed",
      answerableOnBoard: false,
      kind: "login",
      agentId: null,
      agentName: null,
      provider: null,
      machineCode: machine.machineCode,
      machineLabel: machine.hcMachineName,
      projectId: null,
      projectKind: null,
      projectName: null,
      isWorkerRole: false,
      askedAt: params.nowIso,
      login: { scope: "machine", reason: null },
    });
    nextSeq += 1;
  }
  return items;
}

async function collectWaitingAgentQuestions(
  params: CollectObservedQuestionsParams,
  readOnlyIds: Map<QuestionId, ObservedReadOnlyReason>,
): Promise<PendingQuestion[]> {
  const items: PendingQuestion[] = [];
  let nextSeq = params.startingQuestionNumber;
  const agentsSnapshot = params.boardService.listAgents({ kind: "owner" });
  for (const project of agentsSnapshot.projects) {
    for (const agent of project.agents) {
      if (agent.status !== "waiting" || params.agentsWithActiveHook.has(agent.id)) continue;
      items.push(
        await buildObservedAgentQuestion({
          agent,
          projectKind: project.kind,
          projectName: project.kind === "other" ? null : project.name,
          questionNumber: nextSeq,
          boardService: params.boardService,
          ...(params.conversationService !== undefined
            ? { conversationService: params.conversationService }
            : {}),
          ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
          readOnlyIds,
        }),
      );
      nextSeq += 1;
    }
  }
  return items;
}

export async function collectObservedQuestions(
  params: CollectObservedQuestionsParams,
): Promise<CollectedObservedQuestions> {
  const readOnlyIds = new Map<QuestionId, ObservedReadOnlyReason>();
  const agentQuestions = await collectWaitingAgentQuestions(params, readOnlyIds);
  const machineQuestions = collectMachineLoginQuestions(
    params,
    params.startingQuestionNumber + agentQuestions.length,
    readOnlyIds,
  );
  return { items: [...agentQuestions, ...machineQuestions], readOnlyIds };
}
