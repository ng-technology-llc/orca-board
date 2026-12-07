import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ServerConfig } from "../config.ts";
import type { HerdrClientPort } from "../herdr-types.ts";
import { createGitBareRepoAdapter } from "./git-bare-repo-adapter.ts";
import { createGithubCliAdapter } from "./github-cli-adapter.ts";
import { createGitleaksAdapter } from "./gitleaks-adapter.ts";
import type {
  GitBareRepoPort,
  GithubCliPort,
  GitleaksScannerPort,
  ResearchLibraryPort,
} from "./outbound-types.ts";
import { createResearchHttpAdapter } from "./research-http-adapter.ts";

export interface FrontGateOutboundPorts {
  readonly gitleaksScanner: GitleaksScannerPort;
  readonly gitBareRepo: GitBareRepoPort;
  readonly githubCli: GithubCliPort;
  readonly researchLibrary: ResearchLibraryPort;
}

export interface CreateDefaultFrontGatePortsOptions {
  readonly config: ServerConfig;
  readonly herdrClient: HerdrClientPort;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly overrides?: Partial<FrontGateOutboundPorts>;
}

const WORKSPACE_GITLEAKS_CONFIG = resolve(import.meta.dirname, "../../../../../.gitleaks.toml");

function resolveDefaultGitleaksConfigPath(configured: string | undefined): string | undefined {
  if (configured !== undefined && configured.trim().length > 0) return resolve(configured.trim());
  return existsSync(WORKSPACE_GITLEAKS_CONFIG) ? WORKSPACE_GITLEAKS_CONFIG : undefined;
}

function resolveAdapterEnv(
  raw: Readonly<Record<string, string | undefined>> | undefined,
): Readonly<Record<string, string | undefined>> | undefined {
  if (raw === undefined) return undefined;
  if (!("PATH" in raw) && process.env["PATH"] !== undefined) {
    return { PATH: process.env["PATH"], ...raw };
  }
  return raw;
}

export function createDefaultFrontGatePorts(
  options: CreateDefaultFrontGatePortsOptions,
): FrontGateOutboundPorts {
  const effectiveEnv = resolveAdapterEnv(options.env);
  const envOpt = effectiveEnv !== undefined ? { env: effectiveEnv } : {};
  const defaultConfigPath = resolveDefaultGitleaksConfigPath(
    options.config.frontGate.default_gitleaks_config,
  );
  const gitleaksScanner =
    options.overrides?.gitleaksScanner ??
    createGitleaksAdapter({
      gitleaksBin: options.config.frontGate.gitleaks_bin,
      privateConfigPath: options.config.frontGate.privateGitleaksConfigPath,
      ...(defaultConfigPath !== undefined ? { defaultConfigPath } : {}),
      ...envOpt,
    });
  const gitBareRepo =
    options.overrides?.gitBareRepo ??
    createGitBareRepoAdapter({
      gitBin: options.config.frontGate.git_bin,
      stateDir: options.config.paths.stateDir,
      herdrClient: options.herdrClient,
      remoteExecTimeoutSeconds: Math.max(options.config.herdr.remote_exec_timeout_seconds, 30),
      ...envOpt,
    });
  const githubCli =
    options.overrides?.githubCli ??
    createGithubCliAdapter({
      ghBin: options.config.frontGate.gh_bin,
      ...envOpt,
    });
  const researchLibrary =
    options.overrides?.researchLibrary ??
    createResearchHttpAdapter({
      baseUrl: options.config.frontGate.memos_url,
      token: options.config.frontGate.memosToken,
    });
  return { gitleaksScanner, gitBareRepo, githubCli, researchLibrary };
}
