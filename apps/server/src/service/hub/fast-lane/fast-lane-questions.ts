import { randomBytes } from "node:crypto";
import {
  RoleQuestionIdSchema,
  canIdentityAccessWorkGroupResource,
  canRoleIdentityAskQuestion,
  type AnswerRoleQuestionInput,
  type AnswerRoleQuestionOutput,
  type AskRoleQuestionInput,
  type AskRoleQuestionOutput,
  type Identity,
  type ListRoleQuestionsInput,
  type ListRoleQuestionsOutput,
} from "@orca-board/contract";
import type { FastLaneRelayServiceOptions, FastLaneResult } from "./fast-lane-types.ts";

export function askFastLaneRoleQuestion(
  options: FastLaneRelayServiceOptions,
  identity: Identity,
  input: AskRoleQuestionInput,
  nowIso: string,
): FastLaneResult<AskRoleQuestionOutput> {
  if (identity.kind !== "role") return { ok: false, code: "FORBIDDEN", reason: "role_identity_required" };
  if (!canRoleIdentityAskQuestion(identity, { projectId: input.projectId, workGroupId: input.workGroupId, issueNumber: input.issueNumber })) {
    return { ok: false, code: "FORBIDDEN", reason: "role_question_scope_forbidden" };
  }
  if (input.workGroupId !== null && options.hub.getWorkGroup(input.workGroupId) === null) {
    return { ok: false, code: "WORK_GROUP_NOT_FOUND", workGroupId: input.workGroupId };
  }
  const question = {
    questionId: RoleQuestionIdSchema.parse(`rq:${randomBytes(8).toString("hex")}`),
    questionNumber: options.store.fastLane.nextQuestionNumber(input.projectId),
    projectId: input.projectId,
    workGroupId: input.workGroupId,
    issueNumber: input.issueNumber,
    askedByRole: identity.role,
    routedByLiaison: identity.role === "liaison",
    summary: input.summary,
    details: input.details,
    options: input.options ?? [],
    status: "pending" as const,
    answer: null,
    askedAt: nowIso,
  };
  options.store.fastLane.saveRoleQuestion(question);
  return { ok: true, output: { question } };
}

export function listFastLaneRoleQuestions(
  options: FastLaneRelayServiceOptions,
  identity: Identity,
  input: ListRoleQuestionsInput,
  nowIso: string,
): ListRoleQuestionsOutput {
  const all = options.store.fastLane.listRoleQuestions({
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.workGroupId !== undefined ? { workGroupId: input.workGroupId } : {}),
  });
  const filtered = all.filter((q) => {
    if (input.status !== undefined && q.status !== input.status) return false;
    return canIdentityAccessWorkGroupResource(identity, { projectId: q.projectId, workGroupId: q.workGroupId, issueNumber: q.issueNumber }, "bound_work_group");
  });
  return { serverTime: nowIso, questions: filtered };
}

export async function answerFastLaneRoleQuestion(
  options: FastLaneRelayServiceOptions,
  input: AnswerRoleQuestionInput,
  nowIso: string,
): Promise<FastLaneResult<AnswerRoleQuestionOutput>> {
  const existing = options.store.fastLane.getRoleQuestion(input.questionId);
  if (existing === null) return { ok: false, code: "ROLE_QUESTION_NOT_FOUND", questionId: input.questionId };
  if (existing.status !== "pending") return { ok: false, code: "ROLE_QUESTION_ALREADY_ANSWERED", questionId: input.questionId };
  const updated = options.store.fastLane.answerRoleQuestion({
    questionId: input.questionId,
    answer: { selectedOptionId: input.selectedOptionId ?? null, text: input.text, answeredAt: nowIso },
  });
  if (updated === null) return { ok: false, code: "ROLE_QUESTION_ALREADY_ANSWERED", questionId: input.questionId };
  if (updated.workGroupId !== null) {
    options.accounting.recordOwnerIntervention({
      workGroupId: updated.workGroupId,
      interventionKey: `answer:${updated.questionId}`,
      kind: "role_question_answered",
      detail: updated.questionId,
    });
    await options.hub.handleEvent({
      eventId: `fl:q_answered:${updated.questionId}`,
      layer: "work_group",
      triggerEvent: "owner_question_answered",
      projectId: updated.projectId,
      workGroupId: updated.workGroupId,
      issueNumber: updated.issueNumber,
      subjectKey: updated.questionId,
    });
  }
  return { ok: true, output: { question: updated } };
}
