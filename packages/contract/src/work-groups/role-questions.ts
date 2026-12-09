import { z } from "zod";
import {
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import {
  IssueNumberSchema,
  RoleQuestionIdSchema,
  SafeBodyTextSchema,
  SafeOptionIdSchema,
  SafeShortTextSchema,
  SafeSummaryTextSchema,
} from "../shared/collaboration-identifiers.ts";
import { RoleKindSchema } from "../shared/vocabulary.ts";

export const ROLE_QUESTION_STATUSES = [
  "pending",
  "answered",
  "withdrawn",
] as const;
export const RoleQuestionStatusSchema = z.enum(ROLE_QUESTION_STATUSES);
export type RoleQuestionStatus = z.infer<typeof RoleQuestionStatusSchema>;

export const RoleQuestionOptionSchema = z.strictObject({
  optionId: SafeOptionIdSchema,
  label: SafeShortTextSchema,
  rationale: SafeSummaryTextSchema,
  recommended: z.boolean(),
});
export type RoleQuestionOption = z.infer<typeof RoleQuestionOptionSchema>;

export const RoleQuestionAnswerSchema = z.strictObject({
  selectedOptionId: SafeOptionIdSchema.nullable(),
  text: SafeBodyTextSchema,
  answeredAt: IsoTimestampSchema,
});
export type RoleQuestionAnswer = z.infer<typeof RoleQuestionAnswerSchema>;

export const RoleQuestionSchema = z.strictObject({
  questionId: RoleQuestionIdSchema,
  questionNumber: z.number().int().min(1),
  projectId: ProjectIdSchema,
  workGroupId: WorkGroupIdSchema.nullable(),
  issueNumber: IssueNumberSchema.nullable(),
  askedByRole: RoleKindSchema,
  routedByLiaison: z.boolean(),
  summary: SafeShortTextSchema,
  details: SafeBodyTextSchema,
  options: z.array(RoleQuestionOptionSchema).max(10),
  status: RoleQuestionStatusSchema,
  answer: RoleQuestionAnswerSchema.nullable(),
  askedAt: IsoTimestampSchema,
});
export type RoleQuestion = z.infer<typeof RoleQuestionSchema>;

export const ListRoleQuestionsInputSchema = z.strictObject({
  projectId: ProjectIdSchema.optional(),
  workGroupId: WorkGroupIdSchema.optional(),
  status: RoleQuestionStatusSchema.optional(),
});
export type ListRoleQuestionsInput = z.infer<
  typeof ListRoleQuestionsInputSchema
>;

export const ListRoleQuestionsOutputSchema = z.strictObject({
  serverTime: IsoTimestampSchema,
  questions: z.array(RoleQuestionSchema),
});
export type ListRoleQuestionsOutput = z.infer<
  typeof ListRoleQuestionsOutputSchema
>;

export const AskRoleQuestionInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  workGroupId: WorkGroupIdSchema.nullable(),
  issueNumber: IssueNumberSchema.nullable(),
  summary: SafeShortTextSchema,
  details: SafeBodyTextSchema,
  options: z.array(RoleQuestionOptionSchema).max(10).optional(),
});
export type AskRoleQuestionInput = z.infer<typeof AskRoleQuestionInputSchema>;

export const AskRoleQuestionOutputSchema = z.strictObject({
  question: RoleQuestionSchema,
});
export type AskRoleQuestionOutput = z.infer<typeof AskRoleQuestionOutputSchema>;

export const AnswerRoleQuestionInputSchema = z.strictObject({
  questionId: RoleQuestionIdSchema,
  selectedOptionId: SafeOptionIdSchema.nullable().optional(),
  text: SafeBodyTextSchema,
});
export type AnswerRoleQuestionInput = z.infer<
  typeof AnswerRoleQuestionInputSchema
>;

export const AnswerRoleQuestionOutputSchema = z.strictObject({
  question: RoleQuestionSchema,
});
export type AnswerRoleQuestionOutput = z.infer<
  typeof AnswerRoleQuestionOutputSchema
>;
