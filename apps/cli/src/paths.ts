import { API_PREFIX } from "@orca-board/contract";
import {
  CONFIG_FILE_NAME,
  DEFAULT_SERVER_PORT,
  LOOPBACK_HOST,
  OWNER_CREDENTIAL_FILE_NAME,
  deriveIsolatedPort,
  readNonEmptyEnv,
  resolveRuntimePaths,
} from "@orca-board/host-runtime";

export {
  API_PREFIX as DEFAULT_API_PREFIX,
  CONFIG_FILE_NAME,
  DEFAULT_SERVER_PORT as DEFAULT_PORT,
  LOOPBACK_HOST,
  OWNER_CREDENTIAL_FILE_NAME,
  deriveIsolatedPort,
  readNonEmptyEnv,
};

export interface CliPaths {
  readonly configDir: string;
  readonly accountConfigDir: string;
  readonly dataDir: string;
  readonly stateDir: string;
  readonly logDir: string;
  readonly configFilePath: string;
  readonly ownerTokenPath: string;
  readonly isolated: boolean;
  readonly orcaHomeRoot: string | null;
  readonly defaultPort: number;
}

export function resolveCliPaths(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  orcaHomeOverride?: string,
): CliPaths {
  const paths = resolveRuntimePaths({
    env,
    homeDir,
    ...(orcaHomeOverride !== undefined ? { orcaHomeOverride } : {}),
  });
  return {
    configDir: paths.configDir,
    accountConfigDir: paths.accountConfigDir,
    dataDir: paths.dataDir,
    stateDir: paths.stateDir,
    logDir: paths.logDir,
    configFilePath: paths.configFile,
    ownerTokenPath: paths.credentialsFile,
    isolated: paths.isolated,
    orcaHomeRoot: paths.orcaHomeRoot,
    defaultPort: paths.defaultPort,
  };
}
