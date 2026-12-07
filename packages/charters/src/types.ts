import type { RoleKind } from "@orca-board/contract";

export type RoleEffortLevel = "low" | "medium" | "high" | "max";

export type SupportedRoleProvider = "claude_code" | "agy";

export interface ClaudeRolePermissionPolicy {
  readonly tools: readonly string[];
  readonly disallowedTools: readonly string[];
  readonly permissionMode: "default" | "acceptEdits" | "plan";
  readonly allow: readonly string[];
  readonly deny: readonly string[];
}

export interface AgyRolePermissionPolicy {
  readonly tools: readonly string[];
  readonly allow: readonly string[];
  readonly deny: readonly string[];
  readonly agentMode: string;
  readonly toolPermission: "request-review" | "auto";
}

export interface RoleToolPolicy {
  readonly role: RoleKind;
  readonly description: string;
  readonly claude: ClaudeRolePermissionPolicy;
  readonly agy: AgyRolePermissionPolicy;
}

export interface RoleCharterBundle {
  readonly commonRules: string;
  readonly roleCharter: string;
}

export interface RenderedRoleFile {
  readonly relativePath: string;
  readonly content: string;
  readonly mode: number;
}

export interface RenderRoleAssetsInput {
  readonly provider: SupportedRoleProvider;
  readonly role: RoleKind;
  readonly model: string;
  readonly effort?: RoleEffortLevel;
  readonly roleDirPath: string;
  readonly settingsFilePath: string;
  readonly cwd: string;
  readonly logFilePath?: string;
  readonly charter?: Partial<RoleCharterBundle>;
  readonly claudeHooks?: Readonly<Record<string, unknown>>;
  readonly agyHooks?: Readonly<Record<string, unknown>>;
}

export interface RenderedRoleLaunchAssets {
  readonly provider: SupportedRoleProvider;
  readonly agentName: string;
  readonly files: readonly RenderedRoleFile[];
  readonly settingsJson: string;
  readonly cliArgs: readonly string[];
  readonly providerEnv: Readonly<Record<string, string>>;
}
