import type {
  AgentId,
  AgentProvider,
  AnswerRoleQuestionInput,
  AnswerRoleQuestionOutput,
  AskRoleQuestionInput,
  AskRoleQuestionOutput,
  CreateFastTrackWorkGroupInput,
  CreateFastTrackWorkGroupOutput,
  DecideMergeInput,
  DecideMergeOutput,
  Identity,
  ListRoleQuestionsInput,
  ListRoleQuestionsOutput,
  ListRoleReportsInput,
  ListRoleReportsOutput,
  ListTaskAccountingInput,
  ListTaskAccountingOutput,
  ListWorkGroupsInput,
  ListWorkGroupsOutput,
  MachineCode,
  MergePolicy,
  ProjectId,
  RecordPostMergeIssueInput,
  RecordPostMergeIssueOutput,
  RoleInstanceId,
  RoleKind,
  RoleQuestionId,
  RoleReportKind,
  SetMergePolicyInput,
  SpawnRoleInput,
  StopRoleInput,
  SubmitRoleReportInput,
  SubmitRoleReportOutput,
  TaskAccountingRecord,
  TerminalId,
  WorkGroupDetail,
  WorkGroupId,
} from "@orca-board/contract";
import type { ServerConfig } from "../../../adapters/config.ts";
import type { FrontGateStoragePort } from "../../../adapters/front-gate/outbound-types.ts";
import type { GithubMergeGatePort } from "../../../adapters/github-merge-adapter.ts";
import type { ServerLogger } from "../../../adapters/logger.ts";
import type { StoragePort } from "../../../adapters/sqlite-types.ts";
import type { TaskAccountingService } from "../accounting/task-accounting-service.ts";
import type { HubService } from "../hub-service-types.ts";
import type { MergeGateSabotage } from "../merge-gate/commit-merge-gate.ts";
import type { Step7EscalationAction, Step7TriggerReason } from "./step7-escalation.ts";

type FastLaneRoleSpawnOutcome =
  | {
      readonly ok: true;
      readonly output: {
        readonly roleInstance: {
          readonly roleInstanceId: RoleInstanceId;
          readonly agentId: AgentId;
          readonly terminalId: TerminalId;
          readonly provider: AgentProvider;
          readonly singleProviderFallback: boolean;
        };
      };
    }
  | { readonly ok: false; readonly code: string; readonly limit?: number; readonly role?: RoleKind };

export interface FastLaneRoleControlPort {
  spawnRole(
    input: SpawnRoleInput,
    extra?: { readonly handoffSummary?: string },
  ): Promise<FastLaneRoleSpawnOutcome>;
  stopRole(input: StopRoleInput): Promise<{ readonly ok: boolean }>;
  readRoleConversationText?(params: {
    readonly agentId: AgentId;
    readonly provider: AgentProvider;
    readonly machineCode: MachineCode;
    readonly hcMachineName: string | null;
  }): Promise<string | null>;
}

export type FastLaneError =
  | { readonly ok: false; readonly code: "WORK_GROUP_NOT_FOUND"; readonly workGroupId: WorkGroupId }
  | { readonly ok: false; readonly code: "INVALID_WORK_GROUP_STATE"; readonly currentState: string; readonly reason: string }
  | { readonly ok: false; readonly code: "PLAN_REVISION_CONFLICT"; readonly expected: string; readonly actual: string }
  | { readonly ok: false; readonly code: "ROLE_REPORT_FORBIDDEN_FOR_ROLE"; readonly role: RoleKind; readonly kind: RoleReportKind }
  | { readonly ok: false; readonly code: "REPORT_ALREADY_SEALED"; readonly workGroupId: WorkGroupId; readonly kind: RoleReportKind }
  | { readonly ok: false; readonly code: "ROLE_CONCURRENCY_LIMIT_REACHED"; readonly role: RoleKind; readonly limit: number }
  | { readonly ok: false; readonly code: "ROLE_QUESTION_NOT_FOUND"; readonly questionId: RoleQuestionId }
  | { readonly ok: false; readonly code: "ROLE_QUESTION_ALREADY_ANSWERED"; readonly questionId: RoleQuestionId }
  | { readonly ok: false; readonly code: "FORBIDDEN"; readonly reason: string }
  | { readonly ok: false; readonly code: "INVALID_INPUT"; readonly field: string; readonly reason: string };

export type FastLaneResult<T> = { readonly ok: true; readonly output: T } | FastLaneError;

export interface FastLaneRelayServiceOptions {
  readonly hub: HubService;
  readonly store: StoragePort;
  readonly frontGateStore: FrontGateStoragePort;
  readonly githubMergeGate: GithubMergeGatePort;
  readonly roleControl: FastLaneRoleControlPort;
  readonly accounting: TaskAccountingService;
  readonly loadLiveConfig: () => ServerConfig;
  readonly logger: ServerLogger;
  readonly now?: () => Date;
  readonly mergeGateSabotage?: MergeGateSabotage;
}

export interface FastLaneRelayService {
  createFastTrackWorkGroup(
    input: CreateFastTrackWorkGroupInput,
  ): Promise<FastLaneResult<CreateFastTrackWorkGroupOutput>>;
  listWorkGroups(identity: Identity, input: ListWorkGroupsInput): ListWorkGroupsOutput;
  getWorkGroup(identity: Identity, workGroupId: WorkGroupId): FastLaneResult<WorkGroupDetail>;
  submitRoleReport(
    identity: Identity,
    input: SubmitRoleReportInput,
  ): Promise<FastLaneResult<SubmitRoleReportOutput>>;
  listRoleReports(
    identity: Identity,
    input: ListRoleReportsInput,
  ): FastLaneResult<ListRoleReportsOutput>;
  askRoleQuestion(
    identity: Identity,
    input: AskRoleQuestionInput,
  ): FastLaneResult<AskRoleQuestionOutput>;
  listRoleQuestions(identity: Identity, input: ListRoleQuestionsInput): ListRoleQuestionsOutput;
  answerRoleQuestion(
    input: AnswerRoleQuestionInput,
  ): Promise<FastLaneResult<AnswerRoleQuestionOutput>>;
  handleGitHubCiUpdate(params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly prNumber: number;
    readonly commitSha: string;
    readonly passed: boolean;
  }): Promise<FastLaneResult<{ readonly subTaskState: string }>>;
  evaluateMergeGateForSubTask(
    workGroupId: WorkGroupId,
    issueNumber: number,
  ): Promise<FastLaneResult<{ readonly subTaskState: string; readonly merged: boolean; readonly blockingReasons: readonly string[] }>>;
  decideMerge(input: DecideMergeInput): Promise<FastLaneResult<DecideMergeOutput>>;
  getMergePolicy(): MergePolicy;
  setMergePolicy(input: SetMergePolicyInput): MergePolicy;
  handleStep7Trigger(params: {
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
    readonly reason: Step7TriggerReason;
  }): Promise<FastLaneResult<{ readonly action: Step7EscalationAction }>>;
  getTaskAccounting(workGroupId: WorkGroupId): FastLaneResult<TaskAccountingRecord>;
  listTaskAccounting(input: ListTaskAccountingInput): ListTaskAccountingOutput;
  recordPostMergeIssue(
    input: RecordPostMergeIssueInput,
  ): FastLaneResult<RecordPostMergeIssueOutput>;
}
