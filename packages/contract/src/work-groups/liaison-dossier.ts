import { z } from "zod";
import {
  IsoTimestampSchema,
  ProjectIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import {
  IssueNumberSchema,
  LiaisonNoteIdSchema,
  SafeShortTextSchema,
  createSanitizedTextSchema,
} from "../shared/collaboration-identifiers.ts";
import { RoleQuestionIdSchema } from "../shared/collaboration-identifiers.ts";
import { WorkGroupStateSchema } from "./work-groups.ts";

/**
 * Hard limit on liaison stance/guideline notes stored per project (ADR 0020).
 */
export const MAX_LIAISON_NOTES_PER_PROJECT = 10;

export const LiaisonNoteTextSchema = createSanitizedTextSchema(500);

export const LiaisonNoteSchema = z.strictObject({
  noteId: LiaisonNoteIdSchema,
  projectId: ProjectIdSchema,
  text: LiaisonNoteTextSchema,
  sourceIssueNumber: IssueNumberSchema.nullable(),
  updatedAt: IsoTimestampSchema,
});
export type LiaisonNote = z.infer<typeof LiaisonNoteSchema>;

export const DossierWorkGroupBriefSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  issueNumber: IssueNumberSchema,
  title: SafeShortTextSchema,
  state: WorkGroupStateSchema,
});
export type DossierWorkGroupBrief = z.infer<typeof DossierWorkGroupBriefSchema>;

export const DossierPendingQuestionBriefSchema = z.strictObject({
  questionId: RoleQuestionIdSchema,
  questionNumber: z.number().int().min(1),
  issueNumber: IssueNumberSchema.nullable(),
  summary: SafeShortTextSchema,
});
export type DossierPendingQuestionBrief = z.infer<
  typeof DossierPendingQuestionBriefSchema
>;

/**
 * Two-layer project dossier handed to a freshly rotated liaison (ADR 0020):
 * 1) `liveState` synthesized by backend code from active work groups, pending
 *    questions, and open issues;
 * 2) `notes` recorded by previous liaison turns via `orca` (max 10 items).
 */
export const ProjectDossierSchema = z.strictObject({
  projectId: ProjectIdSchema,
  generatedAt: IsoTimestampSchema,
  liveState: z.strictObject({
    activeWorkGroups: z.array(DossierWorkGroupBriefSchema).max(100),
    pendingQuestions: z.array(DossierPendingQuestionBriefSchema).max(100),
    openIssueNumbers: z.array(IssueNumberSchema).max(200),
  }),
  notes: z.array(LiaisonNoteSchema).max(MAX_LIAISON_NOTES_PER_PROJECT),
});
export type ProjectDossier = z.infer<typeof ProjectDossierSchema>;

export const GetLiaisonDossierInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
});
export type GetLiaisonDossierInput = z.infer<
  typeof GetLiaisonDossierInputSchema
>;

export const UpsertLiaisonNoteInputSchema = z
  .strictObject({
    projectId: ProjectIdSchema,
    noteId: LiaisonNoteIdSchema.optional(),
    replaceNoteId: LiaisonNoteIdSchema.optional(),
    text: LiaisonNoteTextSchema,
    sourceIssueNumber: IssueNumberSchema.nullable().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.noteId !== undefined && input.replaceNoteId !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["replaceNoteId"],
        message: "cannot pass both noteId (in-place update) and replaceNoteId",
      });
    }
  });
export type UpsertLiaisonNoteInput = z.infer<
  typeof UpsertLiaisonNoteInputSchema
>;

export const UpsertLiaisonNoteOutputSchema = z.strictObject({
  note: LiaisonNoteSchema,
  totalNotes: z.number().int().min(1).max(MAX_LIAISON_NOTES_PER_PROJECT),
});
export type UpsertLiaisonNoteOutput = z.infer<
  typeof UpsertLiaisonNoteOutputSchema
>;

export const DeleteLiaisonNoteInputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  noteId: LiaisonNoteIdSchema,
});
export type DeleteLiaisonNoteInput = z.infer<
  typeof DeleteLiaisonNoteInputSchema
>;

export const DeleteLiaisonNoteOutputSchema = z.strictObject({
  projectId: ProjectIdSchema,
  noteId: LiaisonNoteIdSchema,
  deleted: z.literal(true),
  remainingNotes: z.number().int().nonnegative().max(MAX_LIAISON_NOTES_PER_PROJECT),
});
export type DeleteLiaisonNoteOutput = z.infer<
  typeof DeleteLiaisonNoteOutputSchema
>;
