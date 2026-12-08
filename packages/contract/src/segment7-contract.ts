import type {
  InferContractRouterInputs,
  InferContractRouterOutputs,
} from "@orpc/contract";
import {
  createFastTrackWorkGroupProcedure,
  decideMergeProcedure,
  getMergePolicyProcedure,
  getTaskAccountingProcedure,
  listTaskAccountingProcedure,
  recordPostMergeIssueProcedure,
  setMergePolicyProcedure,
} from "./fast-lane-procedures.ts";
import {
  CreateFastTrackWorkGroupInputSchema,
  CreateFastTrackWorkGroupOutputSchema,
  DecideMergeInputSchema,
  DecideMergeOutputSchema,
  GetTaskAccountingInputSchema,
  ListTaskAccountingInputSchema,
  ListTaskAccountingOutputSchema,
  MergePolicySchema,
  RecordPostMergeIssueInputSchema,
  RecordPostMergeIssueOutputSchema,
  SetMergePolicyInputSchema,
  TaskAccountingRecordSchema,
} from "./fast-lane-schemas.ts";
import { HubAlertSchema } from "./segment7-alerts.ts";
import {
  AnswerRoleQuestionInputSchema,
  AnswerRoleQuestionOutputSchema,
  AskRoleQuestionInputSchema,
  AskRoleQuestionOutputSchema,
  ListRoleQuestionsInputSchema,
  ListRoleQuestionsOutputSchema,
  RoleQuestionSchema,
  SubmitRoleReportInputSchema,
} from "./segment7-communications.ts";
import {
  ListRoleReportsInputSchema,
  ListRoleReportsOutputSchema,
  RoleReportRecordSchema,
  SubmitRoleReportOutputSchema,
} from "./segment7-report-records.ts";
import { Segment7BoardEventSchema } from "./segment7-events.ts";
import { WakeRuleSchema, WakeRuleTableSchema } from "./segment7-hub-rules.ts";
import {
  DeleteLiaisonNoteInputSchema,
  DeleteLiaisonNoteOutputSchema,
  GetLiaisonDossierInputSchema,
  LiaisonNoteSchema,
  ProjectDossierSchema,
  UpsertLiaisonNoteInputSchema,
  UpsertLiaisonNoteOutputSchema,
} from "./segment7-liaison.ts";
import {
  DecidePanelDivergencesInputSchema,
  GetPanelReviewInputSchema,
  GetPanelReviewOutputSchema,
  PanelReviewSchema,
} from "./segment7-panel.ts";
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
} from "./segment7-procedures-collab.ts";
import {
  decidePlanProcedure,
  decideScopeChangeProcedure,
  getWorkGroupProcedure,
  listRolesProcedure,
  listWorkGroupsProcedure,
  requestScopeChangeProcedure,
  spawnRoleProcedure,
  stopRoleProcedure,
} from "./segment7-procedures-core.ts";
import {
  ListQuotaInputSchema,
  ListQuotaOutputSchema,
  ProviderQuotaPoolSchema,
} from "./segment7-quota.ts";
import {
  ListRolesInputSchema,
  ListRolesOutputSchema,
  RoleInstanceSchema,
  SpawnRoleInputSchema,
  SpawnRoleOutputSchema,
  StopRoleInputSchema,
  StopRoleOutputSchema,
} from "./segment7-roles.ts";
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
} from "./segment7-workgroup-io.ts";
import {
  FrozenScopeSchema,
  WorkGroupSummarySchema,
} from "./segment7-workgroups.ts";
import { computeContractVersion } from "./version.ts";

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
    createFastTrack: createFastTrackWorkGroupProcedure,
    decidePlan: decidePlanProcedure,
    requestScopeChange: requestScopeChangeProcedure,
    decideScopeChange: decideScopeChangeProcedure,
    decideMerge: decideMergeProcedure,
    getMergePolicy: getMergePolicyProcedure,
    setMergePolicy: setMergePolicyProcedure,
    getAccounting: getTaskAccountingProcedure,
    listAccounting: listTaskAccountingProcedure,
    recordPostMergeIssue: recordPostMergeIssueProcedure,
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
  CreateFastTrackWorkGroupInput: { schema: CreateFastTrackWorkGroupInputSchema },
  CreateFastTrackWorkGroupOutput: { schema: CreateFastTrackWorkGroupOutputSchema },
  DecideMergeInput: { schema: DecideMergeInputSchema },
  DecideMergeOutput: { schema: DecideMergeOutputSchema },
  MergePolicy: { schema: MergePolicySchema },
  SetMergePolicyInput: { schema: SetMergePolicyInputSchema },
  TaskAccountingRecord: { schema: TaskAccountingRecordSchema },
  GetTaskAccountingInput: { schema: GetTaskAccountingInputSchema },
  ListTaskAccountingInput: { schema: ListTaskAccountingInputSchema },
  ListTaskAccountingOutput: { schema: ListTaskAccountingOutputSchema },
  RecordPostMergeIssueInput: { schema: RecordPostMergeIssueInputSchema },
  RecordPostMergeIssueOutput: { schema: RecordPostMergeIssueOutputSchema },
} as const;
