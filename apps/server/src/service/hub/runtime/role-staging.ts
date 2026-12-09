import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  AGY_ROLE_DIR_PREFIX, CLAUDE_ROLE_DIR_PREFIX, renderRoleLaunchAssets,
  type RoleCharterBundle, type RoleEffortLevel, type SupportedRoleProvider,
} from "@orca-board/charters";
import { CONTRACT_VERSION, StagedCredentialFileSchema, type RoleInstanceId, type RoleKind } from "@orca-board/contract";
import { getDefaultAppDirSegments } from "@orca-board/host-runtime";
import { expandLaunchCommandTemplate } from "../../../adapters/account-pool-quota.ts";
import type { HerdrClientPort } from "../../../adapters/herdr-types.ts";
import { CLAUDE_HOOK_TIMEOUT_SECONDS } from "../../../adapters/hook-assets.ts";

export interface StagedRoleAssets {
  readonly location: "local" | "remote";
  readonly machineName: string | null;
  readonly dirPath: string;
  readonly settingsFilePath: string;
  readonly roleCredentialFilePath: string;
  readonly hookCredentialFilePath: string | null;
  readonly logFilePath: string | null;
  readonly stopFailureFilePath: string | null;
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

export interface StageRoleAssetsParams {
  readonly roleInstanceId: RoleInstanceId;
  readonly role: RoleKind;
  readonly provider: SupportedRoleProvider;
  readonly model: string;
  readonly effort: RoleEffortLevel | undefined;
  readonly launchCommand: readonly string[];
  readonly accountSlot: number | null;
  readonly cwd: string;
  readonly location: "local" | "remote";
  readonly machineName: string | null;
  readonly machineCode: string;
  readonly localBaseDir: string;
  readonly backendUrl: string;
  readonly roleToken: string;
  readonly hookToken: string | null;
  readonly charter?: Partial<RoleCharterBundle>;
  readonly herdrClient: HerdrClientPort;
  readonly remoteExecTimeoutSeconds: number;
}

interface StagedFileEntry {
  readonly relativePath: string;
  readonly content: string;
  readonly mode: number;
}

const PERMISSION_HOOK_SOURCE = resolve(import.meta.dirname, "../../../adapters/claude-permission-hook.ts");
const STOP_FAILURE_HOOK_SOURCE = resolve(import.meta.dirname, "../../../adapters/role-stop-failure-hook.ts");

const SANITIZED_ROLE_ENV: Readonly<Record<string, string>> = {
  SSH_AUTH_SOCK: "", SSH_AGENT_PID: "", GPG_AGENT_INFO: "", DBUS_SESSION_BUS_ADDRESS: "",
  GNOME_KEYRING_CONTROL: "", ORCA_OWNER_TOKEN: "", ORCA_TOKEN: "", ORCA_TOKEN_FILE: "",
  ORCA_HOOK_CREDENTIAL_FILE: "", ORCA_ROLE_STOP_FAILURE_FILE: "", GITHUB_TOKEN: "", GH_TOKEN: "",
};

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildClaudeHooksConfig(nodeExec: string, permPath: string, stopFailPath: string): Readonly<Record<string, unknown>> {
  return {
    PermissionRequest: [{ matcher: "*", hooks: [{ type: "command", command: `${shellQuote(nodeExec)} ${shellQuote(permPath)}`, timeout: CLAUDE_HOOK_TIMEOUT_SECONDS }] }],
    StopFailure: [{ matcher: "*", hooks: [{ type: "command", command: `${shellQuote(nodeExec)} ${shellQuote(stopFailPath)}`, timeout: 15 }] }],
  };
}

function buildSafeDirSlug(roleInstanceId: RoleInstanceId, provider: SupportedRoleProvider): string {
  const prefix = provider === "agy" ? AGY_ROLE_DIR_PREFIX : CLAUDE_ROLE_DIR_PREFIX;
  return `${prefix}${roleInstanceId.replace(/[^A-Za-z0-9_-]/gu, "-")}`;
}

function buildCredentialPayload(token: string, backendUrl: string, isWorkerRole: boolean): string {
  const payload = StagedCredentialFileSchema.parse({
    token,
    backendUrl,
    contractVersion: CONTRACT_VERSION,
    isWorkerRole,
  });
  return `${JSON.stringify(payload, null, 2)}\n`;
}

function resolveRoleBackendOrigin(backendUrl: string): string {
  return new URL(backendUrl).origin;
}

function prepareStagedSpec(
  params: StageRoleAssetsParams,
  dirPath: string,
  nodeExec: string,
): { readonly files: readonly StagedFileEntry[]; readonly assets: StagedRoleAssets } {
  const joinPath = (rel: string): string => (params.location === "local" ? join(dirPath, rel) : `${dirPath}/${rel}`);
  const settingsFilePath = joinPath("settings.json");
  const roleCredentialFilePath = joinPath("role-credential.json");
  const isWorker = params.role === "worker";
  const files: StagedFileEntry[] = [
    { relativePath: "role-credential.json", content: buildCredentialPayload(params.roleToken, params.backendUrl, isWorker), mode: 0o600 },
  ];
  let hookCredentialFilePath: string | null = null;
  let stopFailureFilePath: string | null = null;
  let logFilePath: string | null = null;
  let claudeHooks: Readonly<Record<string, unknown>> | undefined;

  if (params.provider === "claude_code") {
    const permPath = joinPath("permission-hook.mts");
    const stopFailPath = joinPath("stop-failure-hook.mts");
    files.push(
      { relativePath: "permission-hook.mts", content: readFileSync(PERMISSION_HOOK_SOURCE, "utf8"), mode: 0o700 },
      { relativePath: "stop-failure-hook.mts", content: readFileSync(STOP_FAILURE_HOOK_SOURCE, "utf8"), mode: 0o700 },
    );
    stopFailureFilePath = joinPath("stop-failure.signal");
    if (params.hookToken !== null) {
      hookCredentialFilePath = joinPath("hook-credential.json");
      files.push({ relativePath: "hook-credential.json", content: buildCredentialPayload(params.hookToken, params.backendUrl, isWorker), mode: 0o600 });
    }
    claudeHooks = buildClaudeHooksConfig(nodeExec, permPath, stopFailPath);
  } else {
    logFilePath = joinPath("agy.log");
  }

  const rendered = renderRoleLaunchAssets({
    provider: params.provider, role: params.role, model: params.model,
    ...(params.effort !== undefined ? { effort: params.effort } : {}),
    roleDirPath: dirPath, settingsFilePath, cwd: params.cwd,
    ...(logFilePath !== null ? { logFilePath } : {}),
    ...(params.charter !== undefined ? { charter: params.charter } : {}),
    ...(claudeHooks !== undefined ? { claudeHooks } : {}),
  });
  files.push(...rendered.files, { relativePath: "settings.json", content: rendered.settingsJson, mode: 0o600 });

  const argv = expandLaunchCommandTemplate(params.launchCommand, params.accountSlot, rendered.cliArgs);
  const env: Record<string, string> = {
    ...SANITIZED_ROLE_ENV,
    ...rendered.providerEnv,
    ORCA_TOKEN_FILE: roleCredentialFilePath,
    ORCA_URL: resolveRoleBackendOrigin(params.backendUrl),
    ...(hookCredentialFilePath !== null ? { ORCA_HOOK_CREDENTIAL_FILE: hookCredentialFilePath } : {}),
    ...(stopFailureFilePath !== null ? { ORCA_ROLE_STOP_FAILURE_FILE: stopFailureFilePath } : {}),
  };
  return {
    files,
    assets: {
      location: params.location, machineName: params.location === "remote" ? params.machineName : null,
      dirPath, settingsFilePath, roleCredentialFilePath, hookCredentialFilePath, logFilePath,
      stopFailureFilePath, argv, env,
    },
  };
}

function stageRoleAssetsLocal(params: StageRoleAssetsParams): StagedRoleAssets {
  mkdirSync(params.localBaseDir, { recursive: true, mode: 0o700 });
  chmodSync(params.localBaseDir, 0o700);
  const dirPath = join(params.localBaseDir, buildSafeDirSlug(params.roleInstanceId, params.provider));
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  chmodSync(dirPath, 0o700);
  const spec = prepareStagedSpec(params, dirPath, process.execPath);
  for (const file of spec.files) {
    const full = join(dirPath, file.relativePath);
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    writeFileSync(full, file.content, { encoding: "utf8", mode: file.mode });
    chmodSync(full, file.mode);
  }
  return spec.assets;
}

const REMOTE_ROLES_JOIN_ARGS = [...getDefaultAppDirSegments("state"), "roles"]
  .map((segment) => JSON.stringify(segment))
  .join(", ");

const REMOTE_ROLE_STAGE_SCRIPT = [
  'const fs = require("node:fs");',
  'const os = require("node:os");',
  'const path = require("node:path");',
  'const chunks = [];',
  'process.stdin.on("data", (c) => chunks.push(c));',
  'process.stdin.once("end", () => {',
  '  const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
  `  const root = path.join(os.homedir(), ${REMOTE_ROLES_JOIN_ARGS});`,
  '  fs.mkdirSync(root, { recursive: true, mode: 0o700 });',
  '  const dir = path.join(root, payload.slug);',
  '  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });',
  '  fs.chmodSync(dir, 0o700);',
  '  for (const f of payload.files) {',
  '    const full = path.join(dir, f.relativePath);',
  '    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });',
  '    fs.writeFileSync(full, f.content, { encoding: "utf8", mode: f.mode });',
  '    fs.chmodSync(full, f.mode);',
  '  }',
  '  process.stdout.write(JSON.stringify({ dir, nodeExec: process.execPath }));',
  '});',
].join("\n");

async function stageRoleAssetsRemote(params: StageRoleAssetsParams): Promise<StagedRoleAssets> {
  if (params.machineName === null) throw new Error("remote_role_stage_missing_machine_name");
  const slug = buildSafeDirSlug(params.roleInstanceId, params.provider);
  const execStage = (files: readonly StagedFileEntry[]) =>
    params.herdrClient.execOnMachine({
      machineName: params.machineName ?? "",
      machineCode: params.machineCode,
      argv: ["node", "-e", REMOTE_ROLE_STAGE_SCRIPT],
      inputBase64: Buffer.from(JSON.stringify({ slug, files }), "utf8").toString("base64"),
      timeoutSeconds: params.remoteExecTimeoutSeconds,
    });
  const probe = await execStage([]);
  if (probe.code !== 0 || probe.timed_out) {
    throw new Error(`remote_role_stage_init_failed:${String(probe.code ?? "timeout")}`);
  }
  const initMeta: unknown = await new Response(probe.stdout.toString("utf8")).json();
  if (
    typeof initMeta !== "object" || initMeta === null ||
    !("dir" in initMeta) || !("nodeExec" in initMeta) ||
    typeof initMeta.dir !== "string" || typeof initMeta.nodeExec !== "string"
  ) {
    throw new Error("remote_role_stage_invalid_init_output");
  }
  const spec = prepareStagedSpec(params, initMeta.dir, initMeta.nodeExec);
  const writeRes = await execStage(spec.files);
  if (writeRes.code !== 0 || writeRes.timed_out) {
    throw new Error(`remote_role_stage_write_failed:${String(writeRes.code ?? "timeout")}`);
  }
  return spec.assets;
}

export async function stageRoleAssets(params: StageRoleAssetsParams): Promise<StagedRoleAssets> {
  return params.location === "local" ? stageRoleAssetsLocal(params) : stageRoleAssetsRemote(params);
}

export async function cleanupStagedRoleDir(params: {
  readonly location: "local" | "remote";
  readonly machineName: string | null;
  readonly dirPath: string;
  readonly herdrClient: HerdrClientPort;
  readonly timeoutSeconds: number;
}): Promise<void> {
  if (params.location === "local") { rmSync(params.dirPath, { recursive: true, force: true }); return; }
  if (params.machineName === null) return;
  await params.herdrClient.execOnMachine({
    machineName: params.machineName,
    argv: ["rm", "-rf", params.dirPath],
    timeoutSeconds: params.timeoutSeconds,
  });
}
