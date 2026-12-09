import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import type { SubmitRoleReportInput } from "@orca-board/contract";
import type { SealedAcceptanceTestEntry } from "../../../adapters/sqlite-hub-types.ts";
import {
  normalizeRepoPath,
  preflightSealedTests,
} from "../../front-gate/merge-gate/seal-preflight.ts";
import type { FastLaneCommandContext } from "./fast-lane-commands.ts";
import { FastLaneCommandError } from "./fast-lane-types.ts";

function computeGitBlobOid(content: string): string {
  const buf = Buffer.from(content, "utf8");
  const header = Buffer.from(`blob ${String(buf.byteLength)}\0`, "utf8");
  return createHash("sha1").update(header).update(buf).digest("hex");
}

function computeSha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function writeReadOnlyTestFiles(
  workdir: string,
  files: readonly { readonly path: string; readonly content: string }[],
): void {
  const rootAbs = resolve(workdir);
  for (const file of files) {
    const targetAbs = resolve(rootAbs, file.path);
    const rel = relative(rootAbs, targetAbs);
    if (rel.startsWith("..") || rel.includes("..\\") || targetAbs === rootAbs) {
      throw new FastLaneCommandError("BAD_REQUEST", `Invalid sealed test target path "${file.path}"`);
    }
    mkdirSync(dirname(targetAbs), { recursive: true });
    if (existsSync(targetAbs)) chmodSync(targetAbs, 0o644);
    writeFileSync(targetAbs, file.content, { encoding: "utf8", mode: 0o644 });
    chmodSync(targetAbs, 0o444);
  }
}

function extractContentFiles(
  input: Extract<SubmitRoleReportInput, { readonly kind: "acceptance_tests_staged" }>,
): readonly { readonly path: string; readonly content: string }[] {
  if (input.commitSha !== undefined) {
    throw new FastLaneCommandError("BAD_REQUEST", "Fast-lane acceptance_tests_staged must submit file content, not commitSha");
  }
  const files: { readonly path: string; readonly content: string }[] = [];
  for (const item of input.testFiles) {
    if (!("content" in item)) {
      throw new FastLaneCommandError("BAD_REQUEST", "Fast-lane acceptance_tests_staged requires full file content");
    }
    const normalized = normalizeRepoPath(item.path);
    if (normalized === null) throw new FastLaneCommandError("BAD_REQUEST", `Invalid path "${item.path}"`);
    files.push({ path: normalized, content: item.content });
  }
  return files;
}

export function handleAcceptanceTestsStaged(
  ctx: FastLaneCommandContext,
  input: Extract<SubmitRoleReportInput, { readonly kind: "acceptance_tests_staged" }>,
  nowIso: string,
): void {
  const st = ctx.hubStore.getSubTask(input.workGroupId, input.issueNumber);
  const task = ctx.hubStore.getFastLaneTask(input.workGroupId, input.issueNumber);
  if (st === null || task === null) throw new FastLaneCommandError("NOT_FOUND", "Fast-lane sub-task not found");
  if (st.state !== "awaiting_acceptance_tests") {
    throw new FastLaneCommandError("CONFLICT", `Sub-task is in "${st.state}", expected "awaiting_acceptance_tests"`);
  }
  const contentFiles = extractContentFiles(input);
  const preflight = preflightSealedTests({
    testPaths: contentFiles.map((f) => f.path),
    allowedPaths: task.allowedPaths,
    maxFiles: ctx.config.fast_track_max_files,
  });
  if (!preflight.ok) {
    throw new FastLaneCommandError("BAD_REQUEST", `${preflight.code}: ${preflight.detail}`);
  }
  const workdir = ctx.options.resolveWorkerWorkdir({
    projectId: st.projectId,
    workGroupId: input.workGroupId,
    issueNumber: input.issueNumber,
  });
  if (workdir === null) {
    throw new FastLaneCommandError("CONFLICT", "Worker workdir is not available for sealed acceptance tests");
  }
  const entries: SealedAcceptanceTestEntry[] = contentFiles.map((file) => ({
    path: file.path,
    mode: "100644",
    blobOid: computeGitBlobOid(file.content),
    sha256: computeSha256Hex(file.content),
  }));
  writeReadOnlyTestFiles(workdir, contentFiles);
  const eventId = `sealed:${input.workGroupId}:${String(input.issueNumber)}:${String(st.stateEpoch)}:${randomBytes(4).toString("hex")}`;
  ctx.hubStore.runSyncTx(() => {
    ctx.hubStore.replaceSealedAcceptanceTests({
      workGroupId: input.workGroupId,
      issueNumber: input.issueNumber,
      entries,
      sealedAt: nowIso,
    });
    ctx.hubStore.appendEvent({
      eventId,
      sourceKey: null,
      queueKey: `wg:${input.workGroupId}`,
      layer: "sub_task",
      triggerEvent: "acceptance_tests_staged",
      projectId: st.projectId,
      workGroupId: input.workGroupId,
      issueNumber: input.issueNumber,
      subjectKey: `sealed:${input.workGroupId}:${String(input.issueNumber)}:${String(entries.length)}`,
      payload: { sealedCount: entries.length },
      createdAt: nowIso,
    });
  });
}
