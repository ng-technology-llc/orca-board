import type {
  InferContractRouterInputs,
  InferContractRouterOutputs,
} from "@orpc/contract";
import { HubAlertSchema } from "./hub-alerts.ts";
import {
  AnswerRoleQuestionInputSchema,
  AnswerRoleQuestionOutputSchema,
  AskRoleQuestionInputSchema,
  AskRoleQuestionOutputSchema,
  ListRoleQuestionsInputSchema,
  ListRoleQuestionsOutputSchema,
  RoleQuestionSchema,
  SubmitRoleReportInputSchema,
} from "../work-groups/role-communications.ts";
import {
  ListRoleReportsInputSchema,
  ListRoleReportsOutputSchema,
  RoleReportRecordSchema,
  SubmitRoleReportOutputSchema,
} from "../work-groups/role-report-records.ts";
import { Segment7BoardEventSchema } from "./hub-events.ts";
import { WakeRuleSchema, WakeRuleTableSchema } from "./hub-rules.ts";
import {
  DeleteLiaisonNoteInputSchema,
  DeleteLiaisonNoteOutputSchema,
  GetLiaisonDossierInputSchema,
  LiaisonNoteSchema,
  ProjectDossierSchema,
  UpsertLiaisonNoteInputSchema,
  UpsertLiaisonNoteOutputSchema,
} from "../work-groups/liaison-dossier.ts";
import {
  DecidePanelDivergencesInputSchema,
  GetPanelReviewInputSchema,
  GetPanelReviewOutputSchema,
  PanelReviewSchema,
} from "../work-groups/panel-reviews.ts";
import {
  DecidePanelDivergencesOutputSchema,
  answerRoleQuestionProcedure,
  askRoleQuestionProcedure,
  decidePanelDivergencesProcedure,
  deleteLiaisonNoteProcedure,
  getLiaisonDossierProcedure,
  getPanelReviewProcedure,
  listQuotaProcedure,
  listRoleQuestionsProcedure,
  listRoleReportsProcedure,
  submitRoleReportProcedure,
  upsertLiaisonNoteProcedure,
} from "./hub-collab-procedures.ts";
import {
  decideMergeProcedure,
  startFastLaneProcedure,
} from "./fast-lane-procedures.ts";
import {
  DecideMergeInputSchema,
  DecideMergeOutputSchema,
  StartFastLaneInputSchema,
  StartFastLaneOutputSchema,
} from "../work-groups/fast-lane-io.ts";
import {
  decidePlanProcedure,
  decideScopeChangeProcedure,
  getWorkGroupProcedure,
  listRolesProcedure,
  listWorkGroupsProcedure,
  requestScopeChangeProcedure,
  spawnRoleProcedure,
  stopRoleProcedure,
} from "./hub-core-procedures.ts";
import {
  ListQuotaInputSchema,
  ListQuotaOutputSchema,
  ProviderQuotaPoolSchema,
} from "../roles/quota.ts";
import {
  ListRolesInputSchema,
  ListRolesOutputSchema,
  RoleInstanceSchema,
  SpawnRoleInputSchema,
  SpawnRoleOutputSchema,
  StopRoleInputSchema,
  StopRoleOutputSchema,
} from "../roles/roles.ts";
import {
  DecidePlanInputSchema,
  DecidePlanOutputSchema,
  DecideScopeChangeInputSchema,
  DecideScopeChangeOutputSchema,
  GetWorkGroupInputSchema,
  ListWorkGroupsInputSchema,
  ListWorkGroupsOutputSchema,
  RequestScopeChangeInputSchema,
  RequestScopeChangeOutputSchema,
  WorkGroupDetailSchema,
} from "../work-groups/work-group-io.ts";
import {
  FrozenScopeSchema,
  WorkGroupSummarySchema,
} from "../work-groups/work-groups.ts";
import { computeContractVersion } from "../api-definition/version.ts";

/**
 * Segment 7 orchestration, work-group state machine, role lifecycle,
 * role-owner collaboration, liaison dossier, quota pool, and panel-review
 * sub-contract (ADR 0007, 0008, 0009, 0018, 0020 & decisions #50/#52/#54).
 * Merged into `contract` when #110/#111/#112 implement the Segment 7 backend.
 */
export const segment7Contract = {
  workGroups: {
    list: listWorkGroupsProcedure,
    get: getWorkGroupProcedure,
    startFastLane: startFastLaneProcedure,
    decidePlan: decidePlanProcedure,
    decideMerge: decideMergeProcedure,
    requestScopeChange: requestScopeChangeProcedure,
    decideScopeChange: decideScopeChangeProcedure,
  },
  roles: {
    list: listRolesProcedure,
    spawn: spawnRoleProcedure,
    stop: stopRoleProcedure,
  },
  roleQuestions: {
    list: listRoleQuestionsProcedure,
    ask: askRoleQuestionProcedure,
    answer: answerRoleQuestionProcedure,
  },
  roleReports: {
    list: listRoleReportsProcedure,
    submit: submitRoleReportProcedure,
  },
  liaison: {
    getDossier: getLiaisonDossierProcedure,
    upsertNote: upsertLiaisonNoteProcedure,
    deleteNote: deleteLiaisonNoteProcedure,
  },
  quota: {
    list: listQuotaProcedure,
  },
  panelReviews: {
    get: getPanelReviewProcedure,
    decideDivergences: decidePanelDivergencesProcedure,
  },
} as const;

export type Segment7Contract = typeof segment7Contract;
export type Segment7ContractInputs = InferContractRouterInputs<Segment7Contract>;
export type Segment7ContractOutputs =
  InferContractRouterOutputs<Segment7Contract>;

export const SEGMENT7_CONTRACT_VERSION =
  computeContractVersion(segment7Contract);

export const SEGMENT7_COMMON_SCHEMAS = {
  HubAlert: { schema: HubAlertSchema },
  FrozenScope: { schema: FrozenScopeSchema },
  WorkGroupSummary: { schema: WorkGroupSummarySchema },
  WorkGroupDetail: { schema: WorkGroupDetailSchema },
  ListWorkGroupsInput: { schema: ListWorkGroupsInputSchema },
  ListWorkGroupsOutput: { schema: ListWorkGroupsOutputSchema },
  GetWorkGroupInput: { schema: GetWorkGroupInputSchema },
  StartFastLaneInput: { schema: StartFastLaneInputSchema },
  StartFastLaneOutput: { schema: StartFastLaneOutputSchema },
  DecideMergeInput: { schema: DecideMergeInputSchema },
  DecideMergeOutput: { schema: DecideMergeOutputSchema },
  DecidePlanInput: { schema: DecidePlanInputSchema },
  DecidePlanOutput: { schema: DecidePlanOutputSchema },
  RequestScopeChangeInput: { schema: RequestScopeChangeInputSchema },
  RequestScopeChangeOutput: { schema: RequestScopeChangeOutputSchema },
  DecideScopeChangeInput: { schema: DecideScopeChangeInputSchema },
  DecideScopeChangeOutput: { schema: DecideScopeChangeOutputSchema },
  RoleInstance: { schema: RoleInstanceSchema },
  ListRolesInput: { schema: ListRolesInputSchema },
  ListRolesOutput: { schema: ListRolesOutputSchema },
  SpawnRoleInput: { schema: SpawnRoleInputSchema },
  SpawnRoleOutput: { schema: SpawnRoleOutputSchema },
  StopRoleInput: { schema: StopRoleInputSchema },
  StopRoleOutput: { schema: StopRoleOutputSchema },
  RoleQuestion: { schema: RoleQuestionSchema },
  ListRoleQuestionsInput: { schema: ListRoleQuestionsInputSchema },
  ListRoleQuestionsOutput: { schema: ListRoleQuestionsOutputSchema },
  AskRoleQuestionInput: { schema: AskRoleQuestionInputSchema },
  AskRoleQuestionOutput: { schema: AskRoleQuestionOutputSchema },
  AnswerRoleQuestionInput: { schema: AnswerRoleQuestionInputSchema },
  AnswerRoleQuestionOutput: { schema: AnswerRoleQuestionOutputSchema },
  RoleReportRecord: { schema: RoleReportRecordSchema },
  SubmitRoleReportInput: { schema: SubmitRoleReportInputSchema },
  SubmitRoleReportOutput: { schema: SubmitRoleReportOutputSchema },
  ListRoleReportsInput: { schema: ListRoleReportsInputSchema },
  ListRoleReportsOutput: { schema: ListRoleReportsOutputSchema },
  LiaisonNote: { schema: LiaisonNoteSchema },
  ProjectDossier: { schema: ProjectDossierSchema },
  GetLiaisonDossierInput: { schema: GetLiaisonDossierInputSchema },
  UpsertLiaisonNoteInput: { schema: UpsertLiaisonNoteInputSchema },
  UpsertLiaisonNoteOutput: { schema: UpsertLiaisonNoteOutputSchema },
  DeleteLiaisonNoteInput: { schema: DeleteLiaisonNoteInputSchema },
  DeleteLiaisonNoteOutput: { schema: DeleteLiaisonNoteOutputSchema },
  ProviderQuotaPool: { schema: ProviderQuotaPoolSchema },
  ListQuotaInput: { schema: ListQuotaInputSchema },
  ListQuotaOutput: { schema: ListQuotaOutputSchema },
  PanelReview: { schema: PanelReviewSchema },
  GetPanelReviewInput: { schema: GetPanelReviewInputSchema },
  GetPanelReviewOutput: { schema: GetPanelReviewOutputSchema },
  DecidePanelDivergencesInput: { schema: DecidePanelDivergencesInputSchema },
  DecidePanelDivergencesOutput: { schema: DecidePanelDivergencesOutputSchema },
  Segment7BoardEvent: { schema: Segment7BoardEventSchema },
  WakeRule: { schema: WakeRuleSchema },
  WakeRuleTable: { schema: WakeRuleTableSchema },
} as const;
