import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { API_PREFIX, type RunningServer } from "../index.ts";
import { ownerHeaders, type SeenGroup } from "./project-other-group-test-fixture.ts";

// Upgrade helpers for the #434 tests: make a database look like one written before #434 (agent records and
// board events that put a terminal outside any repo into a folder project "machine + path"), and read the
// board's event stream (`/api/events`) the way the board does after a restart.

/** The project the backend before #434 gave a folder outside any repo: kind local, id from machine + path. */
export interface OldFolderProject {
  readonly kind: "local";
  readonly id: string;
  readonly machineCode: string;
  readonly name: string;
}

export function oldFolderProject(machineCode: string, folder: string, name: string): OldFolderProject {
  const hash = createHash("sha256").update(`local:${machineCode}:${folder}`).digest("hex").slice(0, 24);
  return { kind: "local", id: `local:${machineCode}:${hash}`, machineCode, name };
}

const PayloadSchema = z.record(z.string(), z.unknown());
const AgentRefSchema = z.object({ id: z.string() });
const RowSchema = z.object({ seq: z.number(), payload_json: z.string() });

function agentIdOf(payload: Readonly<Record<string, unknown>>): string | null {
  const parsed = AgentRefSchema.safeParse(payload["agent"]);
  return parsed.success ? parsed.data.id : null;
}

function withOldProject(payload: Readonly<Record<string, unknown>>, project: OldFolderProject): Record<string, unknown> {
  const agent = PayloadSchema.parse(payload["agent"]);
  return { ...payload, project, agent: { ...agent, projectId: project.id } };
}

/**
 * With the backend stopped: points the stored AI records of `agentIds` at `project`, and rewrites every stored
 * `agent_upserted` event of them the same way. Returns the lowest rewritten event seq.
 */
export function rewriteToOldFormat(dbFile: string, agentIds: readonly string[], project: OldFolderProject): number {
  const db = new DatabaseSync(dbFile);
  try {
    const update = db.prepare("UPDATE agent_records SET last_project_id = ?, last_project_kind = ?, last_project_name = ? WHERE agent_id = ?");
    for (const agentId of agentIds) update.run(project.id, project.kind, project.name, agentId);
    const rows = z.array(RowSchema).parse(db.prepare("SELECT seq, payload_json FROM board_events WHERE kind = 'agent_upserted' ORDER BY seq").all());
    const rewrite = db.prepare("UPDATE board_events SET payload_json = ? WHERE seq = ?");
    let lowest = Number.POSITIVE_INFINITY;
    for (const row of rows) {
      const payload = parseJson(row.payload_json, PayloadSchema);
      const agentId = agentIdOf(payload);
      if (agentId === null || !agentIds.includes(agentId)) continue;
      rewrite.run(JSON.stringify(withOldProject(payload, project)), row.seq);
      lowest = Math.min(lowest, row.seq);
    }
    if (!Number.isFinite(lowest)) throw new Error(`no stored agent_upserted event for ${agentIds.join(", ")}`);
    return lowest;
  } finally {
    db.close();
  }
}

/**
 * With the backend stopped: appends, after the last stored event, a copy of the latest `agent_upserted` of
 * `agentId` that puts it into `project` (an event the old backend wrote that a board did not get before the
 * restart). Returns its seq.
 */
export function appendOldFormatUpsert(dbFile: string, agentId: string, project: OldFolderProject): number {
  const db = new DatabaseSync(dbFile);
  try {
    const columns = z.array(z.object({ name: z.string() })).parse(db.prepare("PRAGMA table_info(board_events)").all()).map((c) => c.name);
    const rows = z.array(RowSchema).parse(db.prepare("SELECT seq, payload_json FROM board_events WHERE kind = 'agent_upserted' ORDER BY seq DESC").all());
    const source = rows.find((row) => agentIdOf(parseJson(row.payload_json, PayloadSchema)) === agentId);
    if (source === undefined) throw new Error(`no stored agent_upserted event for ${agentId}`);
    const maxSeq = z.object({ seq: z.number() }).parse(db.prepare("SELECT MAX(seq) AS seq FROM board_events").get()).seq;
    const copied = columns.filter((c) => c !== "seq" && c !== "payload_json");
    const list = copied.map((c) => `"${c}"`).join(", ");
    db.prepare(`INSERT INTO board_events (seq, payload_json, ${list}) SELECT ?, ?, ${list} FROM board_events WHERE seq = ?`)
      .run(maxSeq + 1, JSON.stringify(withOldProject(parseJson(source.payload_json, PayloadSchema), project)), source.seq);
    return maxSeq + 1;
  } finally {
    db.close();
  }
}

/** One frame of the board's event stream: its SSE event name and its JSON data (null when not JSON). */
interface SseFrame {
  readonly event: string | null;
  readonly data: Readonly<Record<string, unknown>> | null;
}

function parseFrame(block: string): SseFrame {
  const lines = block.split("\n");
  const event = lines.find((l) => l.startsWith("event:"))?.slice(6).trim() ?? null;
  const data = lines.filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
  return { event, data: data.startsWith("{") ? parseJson(data, PayloadSchema) : null };
}

/** The board's event stream as the owner, from `lastEventId` on (or from a fresh snapshot when absent). */
export class BoardStream {
  readonly frames: SseFrame[] = [];
  private readonly abort = new AbortController();

  private constructor() { /* use BoardStream.open */ }

  static async open(server: RunningServer, lastEventId: number | null): Promise<BoardStream> {
    const stream = new BoardStream();
    const headers = { ...ownerHeaders(server), ...(lastEventId !== null ? { "last-event-id": String(lastEventId) } : {}) };
    const res = await fetch(`${server.baseUrl}${API_PREFIX}/events`, { headers, signal: stream.abort.signal });
    const reader = res.body?.getReader();
    if (res.status !== 200 || reader === undefined) throw new Error(`board events answered HTTP ${String(res.status)}`);
    stream.pump(reader).catch((err: unknown) => {
      if (!stream.abort.signal.aborted) stream.frames.push({ event: "stream-broken", data: { message: err instanceof Error ? err.message : String(err) } });
    });
    return stream;
  }

  close(): void { this.abort.abort(); }

  private async pump(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        if (!this.abort.signal.aborted) this.frames.push({ event: "stream-ended", data: null });
        return;
      }
      buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
      for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
        this.frames.push(parseFrame(buffer.slice(0, end)));
        buffer = buffer.slice(end + 2);
      }
    }
  }
}

const MemberSchema = z.object({ id: z.string() });
// Loose on purpose: a project is known by its id (or, without one, by its kind).
const ProjectSchema = z.object({ kind: z.string(), id: z.string().nullable().optional(), name: z.string().nullable().optional() })
  .transform((p) => ({ kind: p.kind, id: p.id ?? `(${p.kind})`, name: p.name ?? null }));
const SnapshotGroupSchema = z.object({
  kind: z.string(), id: z.string().nullable().optional(), name: z.string().nullable().optional(),
  agents: z.array(MemberSchema).optional(), terminals: z.array(MemberSchema).optional(),
});
const SnapshotSchema = z.object({ kind: z.literal("snapshot"), projects: z.array(SnapshotGroupSchema) });
const UpsertSchema = z.object({ kind: z.enum(["agent_upserted", "terminal_upserted"]), project: ProjectSchema, agent: MemberSchema.optional(), terminal: MemberSchema.optional() });
const RemovedSchema = z.object({ kind: z.enum(["agent_removed", "terminal_removed"]), agentId: z.string().optional(), terminalId: z.string().optional() });

interface Folded {
  readonly projects: Map<string, z.infer<typeof ProjectSchema>>;
  readonly placeOf: Map<string, string>;
}

function applyData(state: Folded, data: Readonly<Record<string, unknown>>): void {
  const snapshot = SnapshotSchema.safeParse(data);
  if (snapshot.success) {
    state.projects.clear();
    state.placeOf.clear();
    for (const g of snapshot.data.projects) {
      const p = ProjectSchema.parse(g);
      state.projects.set(p.id, p);
      for (const m of [...(g.agents ?? []), ...(g.terminals ?? [])]) state.placeOf.set(m.id, p.id);
    }
    return;
  }
  const upsert = UpsertSchema.safeParse(data);
  const memberId = upsert.success ? (upsert.data.agent ?? upsert.data.terminal)?.id : undefined;
  if (upsert.success && memberId !== undefined) {
    state.projects.set(upsert.data.project.id, upsert.data.project);
    state.placeOf.set(memberId, upsert.data.project.id);
    return;
  }
  const removed = RemovedSchema.safeParse(data);
  const removedId = removed.success ? (removed.data.agentId ?? removed.data.terminalId) : undefined;
  if (removedId !== undefined) state.placeOf.delete(removedId);
}

/** What a board that applied `frames` in order would show: its groups (kind, id, name, members). */
export function foldFrames(frames: readonly SseFrame[]): readonly SeenGroup[] {
  const state: Folded = { projects: new Map(), placeOf: new Map() };
  for (const frame of frames) if (frame.data !== null) applyData(state, frame.data);
  const members = new Map<string, string[]>();
  for (const [memberId, projectId] of state.placeOf) members.set(projectId, [...(members.get(projectId) ?? []), memberId]);
  return [...members.entries()].map(([projectId, ids]) => {
    const p = state.projects.get(projectId);
    return { kind: p?.kind ?? "unknown", id: projectId, name: p?.name ?? null, members: ids.sort() };
  });
}
