import {
  AgentProviderSchema,
  AgentStatusSchema,
  WaitingKindSchema,
  type WaitingKind,
} from "@orca-board/contract";
import { z } from "zod";

const PracticeWorkspaceKeySchema = z.enum(["repo", "worktree", "outside"]);
export type PracticeWorkspaceKey = z.infer<typeof PracticeWorkspaceKeySchema>;

const PracticeExpectedStatusSchema = z.union([
  AgentStatusSchema,
  z.literal("hidden"),
]);
type PracticeExpectedStatus = z.infer<typeof PracticeExpectedStatusSchema>;

const PracticeExitBehaviorSchema = z.enum([
  "live",
  "normal_exit_hidden",
  "crash_exit_error_24h",
]);
type PracticeExitBehavior = z.infer<typeof PracticeExitBehaviorSchema>;

export const PracticeProviderSchema = z.enum(["claude_code", "agy"]);
export type PracticeProvider = z.infer<typeof PracticeProviderSchema>;

export const PracticeScenarioKindSchema = z.enum([
  "idle",
  "working",
  "waiting_approval",
  "waiting_answer",
  "waiting_login",
  "new_reply",
  "error",
  "unreported",
  "normal_exit",
  "crash_exit",
]);
export type PracticeScenarioKind = z.infer<typeof PracticeScenarioKindSchema>;

const PracticeWorkspacesSchema = z.object({
  runId: z.string().min(1),
  runDir: z.string().min(1),
  repoDir: z.string().min(1),
  worktreeDir: z.string().min(1),
  outsideDir: z.string().min(1),
  repoProjectName: z.string().min(1),
  outsideProjectName: z.string().min(1),
});
export type PracticeWorkspaces = z.infer<typeof PracticeWorkspacesSchema>;

const PracticeIsolationEnvSchema = z.object({
  rootDir: z.string().min(1),
  orcaHome: z.string().min(1),
  orcaPort: z.number().int().min(1).max(65535),
  hcSession: z.string().min(1),
  hcXdgConfigHome: z.string().min(1),
  hcXdgDataHome: z.string().min(1),
  hcXdgStateHome: z.string().min(1),
  hcXdgRuntimeDir: z.string().min(1),
  aiXdgConfigHome: z.string().min(1),
  aiXdgDataHome: z.string().min(1),
  aiXdgStateHome: z.string().min(1),
});
export type PracticeIsolationEnv = z.infer<typeof PracticeIsolationEnvSchema>;

const HerdrTerminalStatusSchema = z.object({
  state: z.enum(["idle", "working", "done", "blocked", "error"]),
  app: z.string().optional(),
  kind: z.string().nullable().optional(),
  msg: z.string().optional(),
  title: z.string().optional(),
});

export const HerdrObservedTerminalSchema = z.object({
  address: z.string().min(1),
  name: z.string().nullable().optional(),
  state: z.enum(["live", "finished"]),
  pid: z.number().int().nullable().optional(),
  exit_code: z.number().int().nullable().optional(),
  signal: z.number().int().nullable().optional(),
  reason: z.string().nullable().optional(),
  reported: z.boolean().default(false),
  turn: z.number().int().nonnegative().default(0),
  status: HerdrTerminalStatusSchema.nullable().optional(),
  cwd: z.string().optional(),
});
export type HerdrObservedTerminal = z.infer<typeof HerdrObservedTerminalSchema>;

const PracticeObservedSummarySchema = z.object({
  hcState: z.enum(["live", "finished", "not_launched", "missing"]),
  reported: z.boolean(),
  statusState: z.string().nullable(),
  statusKind: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  signal: z.number().int().nullable(),
  turn: z.number().int().nonnegative(),
  matchedExpectation: z.boolean(),
  detail: z.string().nullable(),
});
export type PracticeObservedSummary = z.infer<typeof PracticeObservedSummarySchema>;

const PracticeTerminalRecordSchema = z.object({
  scenarioId: z.string().min(1),
  scenarioKind: PracticeScenarioKindSchema,
  terminalName: z.string().min(1),
  provider: AgentProviderSchema,
  workspaceKey: PracticeWorkspaceKeySchema,
  cwd: z.string().min(1),
  expectedProjectName: z.string().min(1),
  expectedStatus: PracticeExpectedStatusSchema,
  expectedWaitingKind: WaitingKindSchema.nullable(),
  expectedExitBehavior: PracticeExitBehaviorSchema,
  notes: z.string().min(1),
  observed: PracticeObservedSummarySchema,
});
export type PracticeTerminalRecord = z.infer<typeof PracticeTerminalRecordSchema>;

const PracticeUnreproducibleNoteSchema = z.object({
  provider: PracticeProviderSchema,
  scenarioKind: PracticeScenarioKindSchema,
  expectedStatus: PracticeExpectedStatusSchema,
  expectedWaitingKind: WaitingKindSchema.nullable(),
  reason: z.string().min(1),
  coveredBy: z.string().min(1),
});
export type PracticeUnreproducibleNote = z.infer<
  typeof PracticeUnreproducibleNoteSchema
>;

export const PracticeManifestSchema = z.object({
  schemaVersion: z.literal(1),
  createdAt: z.string().min(1),
  launched: z.boolean(),
  isolation: PracticeIsolationEnvSchema,
  workspaces: PracticeWorkspacesSchema,
  terminals: z.array(PracticeTerminalRecordSchema),
  unreproducibleNotes: z.array(PracticeUnreproducibleNoteSchema),
});
export type PracticeManifest = z.infer<typeof PracticeManifestSchema>;

export interface PracticeScenarioSpec {
  readonly scenarioId: string;
  readonly scenarioKind: PracticeScenarioKind;
  readonly terminalName: string;
  readonly provider: PracticeProvider;
  readonly workspaceKey: PracticeWorkspaceKey;
  readonly expectedStatus: PracticeExpectedStatus;
  readonly expectedWaitingKind: WaitingKind | null;
  readonly expectedExitBehavior: PracticeExitBehavior;
  readonly needsAuthStub: boolean;
  readonly prompt: string | null;
  readonly notes: string;
}
