import {
  MAX_OBSERVED_SCREEN_CHARS,
  type AgentId,
  type AgentSummary,
  type PendingQuestion,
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

function buildObservedLoginQuestion(
  agent: AgentSummary,
  projectName: string,
  questionNumber: number,
  readOnlyIds: Map<QuestionId, ObservedReadOnlyReason>,
): PendingQuestion {
  const id = makeObservedQuestionId("login", agent.id);
  readOnlyIds.set(id, "login_on_machine");
  return {
    id, questionNumber, source: "observed", answerableOnBoard: false, kind: "login",
    agentId: agent.id, agentName: agent.name, provider: agent.provider,
    machineCode: agent.machineCode, machineLabel: agent.machineLabel,
    projectId: agent.projectId, projectName, isWorkerRole: false,
    askedAt: agent.statusSince, login: { scope: "agent", reason: agent.activity },
  };
}

async function buildObservedAgentQuestion(params: {
  readonly agent: AgentSummary;
  readonly projectName: string;
  readonly questionNumber: number;
  readonly boardService: BoardService;
  readonly conversationService?: ConversationService;
  readonly homeDir?: string;
  readonly readOnlyIds: Map<QuestionId, ObservedReadOnlyReason>;
}): Promise<PendingQuestion> {
  const { agent, projectName, questionNumber } = params;
  if (agent.waitingKind === "login") {
    return buildObservedLoginQuestion(agent, projectName, questionNumber, params.readOnlyIds);
  }
  const id = makeObservedQuestionId("obs", agent.id);
  params.readOnlyIds.set(id, "observed_terminal_only");
  let extracted = null;
  if (params.conversationService !== undefined) {
    const conv = await params.conversationService.getConversation({ kind: "owner" }, { agentId: agent.id, limit: 20 });
    if (conv.ok && conv.output.mode === "conversation") extracted = extractObservedQuestionFromBlocks(conv.output.blocks);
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
    projectId: agent.projectId, projectName, isWorkerRole: false, askedAt: agent.statusSince,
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

export async function collectObservedQuestions(
  params: CollectObservedQuestionsParams,
): Promise<CollectedObservedQuestions> {
  const items: PendingQuestion[] = [];
  const readOnlyIds = new Map<QuestionId, ObservedReadOnlyReason>();
  let nextSeq = params.startingQuestionNumber;

  const agentsSnapshot = params.boardService.listAgents({ kind: "owner" });
  for (const project of agentsSnapshot.projects) {
    for (const agent of project.agents) {
      if (agent.status !== "waiting" || params.agentsWithActiveHook.has(agent.id)) {
        continue;
      }
      items.push(
        await buildObservedAgentQuestion({
          agent,
          projectName: project.name,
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
      projectName: null,
      isWorkerRole: false,
      askedAt: params.nowIso,
      login: { scope: "machine", reason: null },
    });
    nextSeq += 1;
  }

  return { items, readOnlyIds };
}
