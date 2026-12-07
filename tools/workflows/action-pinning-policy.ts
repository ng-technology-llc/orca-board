import { z } from "zod";
import type { WorkflowViolation } from "./types.ts";

const PlainRecordSchema = z.record(z.string(), z.unknown());
const PINNED_SHA_REF_RE = /^[0-9a-f]{40}$/u;

function checkSingleUsesReference(
  filePath: string,
  usesValue: unknown,
  location: string,
  violations: WorkflowViolation[],
): void {
  if (typeof usesValue !== "string") return;
  const trimmed = usesValue.trim();
  if (trimmed.length === 0 || trimmed.startsWith("./")) {
    return;
  }
  const atIndex = trimmed.lastIndexOf("@");
  const ref = atIndex === -1 ? "" : trimmed.slice(atIndex + 1);
  if (!PINNED_SHA_REF_RE.test(ref)) {
    violations.push({
      path: filePath,
      rule: "action-must-pin-commit-sha",
      message: `${location} 引用外部动作 "${trimmed}" 未钉死到完整 40 位提交哈希（例如 @<40位小写十六进制SHA> # vX.Y.Z），请固定提交哈希以防上游标签被篡改（见 ADR 0019）。`,
    });
  }
}

function checkJobSteps(
  filePath: string,
  jobId: string,
  jobRecord: Readonly<Record<string, unknown>>,
  violations: WorkflowViolation[],
): void {
  checkSingleUsesReference(
    filePath,
    jobRecord["uses"],
    `jobs.${jobId}.uses`,
    violations,
  );
  const steps = jobRecord["steps"];
  if (!Array.isArray(steps)) return;
  for (const [idx, step] of steps.entries()) {
    const parsedStep = PlainRecordSchema.safeParse(step);
    if (!parsedStep.success) continue;
    checkSingleUsesReference(
      filePath,
      parsedStep.data["uses"],
      `jobs.${jobId}.steps[${String(idx)}].uses`,
      violations,
    );
  }
}

export function checkWorkflowActionPinning(
  filePath: string,
  root: Readonly<Record<string, unknown>>,
): readonly WorkflowViolation[] {
  const jobsParsed = PlainRecordSchema.safeParse(root["jobs"]);
  if (!jobsParsed.success) return [];
  const violations: WorkflowViolation[] = [];
  for (const [jobId, jobVal] of Object.entries(jobsParsed.data)) {
    const jobParsed = PlainRecordSchema.safeParse(jobVal);
    if (!jobParsed.success) continue;
    checkJobSteps(filePath, jobId, jobParsed.data, violations);
  }
  return violations;
}
