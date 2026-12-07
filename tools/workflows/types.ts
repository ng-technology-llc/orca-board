export interface WorkflowFileInput {
  readonly path: string;
  readonly content: string;
}

export interface WorkflowViolation {
  readonly path: string;
  readonly rule: string;
  readonly message: string;
  readonly line?: number;
  readonly column?: number;
}
