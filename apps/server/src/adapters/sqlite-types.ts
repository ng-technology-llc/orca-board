import {
  AgentIdSchema,
  AgentProviderSchema,
  AgentRemovedEventSchema,
  AgentUpsertedEventSchema,
  MachineCodeSchema,
  ProjectIdSchema,
  ProjectKindSchema,
  TerminalIdSchema,
  type AgentId,
  type AgentProvider,
  type AgentRemovedEvent,
  type AgentUpsertedEvent,
  type Identity,
  type MachineCode,
  type ProjectId,
  type ProjectKind,
  type TerminalId,
} from "@orca-board/contract";
import { z } from "zod";
import type { MigrationRunResult } from "./sqlite-migrations.ts";

export interface StoredMachine {
  readonly machineCode: MachineCode;
  readonly hcMachineId: string;
  readonly hcSession: string;
  readonly lastHcName: string;
}

export interface StoredAgentRecord {
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly machineCode: MachineCode;
  readonly provider: AgentProvider;
  readonly readUpToTurn: number;
  readonly crashedAt: string | null;
  readonly crashExpiresAt: string | null;
  readonly lastProjectId: ProjectId | null;
  readonly lastProjectKind: ProjectKind | null;
  readonly lastProjectName: string | null;
  readonly lastName: string | null;
  readonly updatedAt: string;
}

export interface UpsertAgentRecordInput {
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly machineCode: MachineCode;
  readonly provider: AgentProvider;
  readonly readUpToTurn?: number;
  readonly crashedAt?: string | null;
  readonly crashExpiresAt?: string | null;
  readonly lastProjectId?: ProjectId | null;
  readonly lastProjectKind?: ProjectKind | null;
  readonly lastProjectName?: string | null;
  readonly lastName?: string | null;
  readonly updatedAt: string;
}

export type DurableBoardEvent = AgentUpsertedEvent | AgentRemovedEvent;

export type DurableBoardEventDraft =
  | Omit<AgentUpsertedEvent, "seq">
  | Omit<AgentRemovedEvent, "seq">;

export interface EventRetentionBounds {
  readonly oldestRetainedSeq: number | null;
  readonly latestSeq: number;
}

export interface StoragePort {
  getMigrationResult(): MigrationRunResult;
  listMachines(): readonly StoredMachine[];
  ensureMachineCode(params: {
    readonly hcMachineId: string;
    readonly hcSession: string;
    readonly hcName: string;
    readonly nowIso: string;
  }): MachineCode;
  getAgentRecord(agentId: AgentId): StoredAgentRecord | null;
  listAgentRecords(): readonly StoredAgentRecord[];
  upsertAgentRecord(input: UpsertAgentRecordInput): StoredAgentRecord;
  updateAgentReadUpToTurn(
    agentId: AgentId,
    readUpToTurn: number,
    updatedAt: string,
  ): void;
  deleteAgentRecord(agentId: AgentId): void;
  saveCredential(params: {
    readonly tokenHash: string;
    readonly identity: Identity;
    readonly createdAt: string;
    readonly expiresAt: string | null;
  }): void;
  findValidCredential(tokenHash: string, nowIso: string): Identity | null;
  saveOneTimeCode(params: {
    readonly codeHash: string;
    readonly createdAt: string;
    readonly expiresAt: string;
  }): void;
  consumeOneTimeCode(codeHash: string, nowIso: string): boolean;
  pruneExpiredOneTimeCodes(nowIso: string): number;
  appendBoardEvent(draft: DurableBoardEventDraft): DurableBoardEvent;
  getEventRetentionBounds(): EventRetentionBounds;
  listBoardEventsAfter(
    afterSeq: number,
    upToSeq?: number,
  ): readonly DurableBoardEvent[];
  pruneBoardEvents(params: {
    readonly maxEvents: number;
    readonly minServerTimeIso: string;
  }): number;
  close(): void;
}

export const MachineRowSchema = z.object({
  machine_code: MachineCodeSchema,
  hc_machine_id: z.string(),
  hc_session: z.string(),
  last_hc_name: z.string(),
});

export const AgentRecordRowSchema = z.object({
  agent_id: AgentIdSchema,
  terminal_id: TerminalIdSchema,
  machine_code: MachineCodeSchema,
  provider: AgentProviderSchema,
  read_up_to_turn: z.number().int().nonnegative(),
  crashed_at: z.string().nullable(),
  crash_expires_at: z.string().nullable(),
  last_project_id: ProjectIdSchema.nullable(),
  last_project_kind: ProjectKindSchema.nullable(),
  last_project_name: z.string().nullable(),
  last_name: z.string().nullable(),
  updated_at: z.string(),
});

export const CredentialRowSchema = z.object({
  identity_json: z.string(),
});

export const BoardEventRowSchema = z.object({
  seq: z.number().int().min(1),
  kind: z.enum(["agent_upserted", "agent_removed"]),
  payload_json: z.string(),
});

export const SeqBoundsRowSchema = z.object({
  oldest_seq: z.number().int().min(1).nullable(),
  max_seq: z.number().int().min(1).nullable(),
});

export const SqliteSequenceRowSchema = z.object({
  seq: z.number().int().nonnegative(),
});

export const DurableBoardEventSchema = z.discriminatedUnion("kind", [
  AgentUpsertedEventSchema,
  AgentRemovedEventSchema,
]);

export function mapAgentRow(
  row: z.infer<typeof AgentRecordRowSchema>,
): StoredAgentRecord {
  return {
    agentId: row.agent_id,
    terminalId: row.terminal_id,
    machineCode: row.machine_code,
    provider: row.provider,
    readUpToTurn: row.read_up_to_turn,
    crashedAt: row.crashed_at,
    crashExpiresAt: row.crash_expires_at,
    lastProjectId: row.last_project_id,
    lastProjectKind: row.last_project_kind,
    lastProjectName: row.last_project_name,
    lastName: row.last_name,
    updatedAt: row.updated_at,
  };
}
