import type { ProjectId, WorkGroupId } from "@orca-board/contract";
import { HubSectionSchema, type HubSectionConfig } from "../../../adapters/config-schema.ts";
import type { FrontGateMergePort } from "../../../adapters/front-gate/outbound-types.ts";
import type {
  FrontGatePushedCommitsReader,
  MergeGateRunApi,
} from "../../front-gate/merge-gate/merge-gate-types.ts";

export interface FastLaneHubOptions {
  readonly hubConfig: HubSectionConfig | Readonly<Record<string, unknown>>;
  readonly mergePort: FrontGateMergePort;
  readonly githubRunApi: MergeGateRunApi;
  readonly pushedCommits: FrontGatePushedCommitsReader;
  readonly resolveGithubRepo: (projectId: ProjectId) => string | null;
  readonly resolveWorkerWorkdir: (params: {
    readonly projectId: ProjectId;
    readonly workGroupId: WorkGroupId;
    readonly issueNumber: number;
  }) => string | null;
}

export type FastLaneCommandErrorCode =
  | "BAD_REQUEST"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT";

export class FastLaneCommandError extends Error {
  readonly code: FastLaneCommandErrorCode;

  constructor(code: FastLaneCommandErrorCode, message: string) {
    super(message);
    this.name = "FastLaneCommandError";
    this.code = code;
  }
}

export function parseFastLaneHubConfig(
  raw: FastLaneHubOptions["hubConfig"],
): HubSectionConfig {
  return HubSectionSchema.parse(raw);
}
