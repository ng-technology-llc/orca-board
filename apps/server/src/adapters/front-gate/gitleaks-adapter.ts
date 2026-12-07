import {
  DEFAULT_GITLEAKS_TIMEOUT_MS,
  inspectPrivateConfigReadable,
  scanVirtualFiles as runSharedVirtualFileScan,
} from "@orca-board/leak-scan";
import type {
  GitleaksScannerPort,
  GitleaksTextScanOutcome,
  OutboundVirtualFile,
} from "./outbound-types.ts";

export interface CreateGitleaksAdapterOptions {
  readonly gitleaksBin: string;
  readonly privateConfigPath: string;
  readonly defaultConfigPath?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
}

/**
 * Delegates all secret and private-word gitleaks scanning to the shared
 * `@orca-board/leak-scan` package (issue #154). Fails closed with fixed error
 * codes whenever the private config or gitleaks runner is unavailable.
 */
export function createGitleaksAdapter(
  options: CreateGitleaksAdapterOptions,
): GitleaksScannerPort {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GITLEAKS_TIMEOUT_MS;
  const env = options.env ?? process.env;

  return {
    async scanVirtualFiles(params: {
      readonly files: readonly OutboundVirtualFile[];
      readonly defaultConfigPath?: string;
    }): Promise<GitleaksTextScanOutcome> {
      const privateCheck = await inspectPrivateConfigReadable(options.privateConfigPath);
      if (!privateCheck.ok) {
        return { kind: "unavailable", reason: `private_gitleaks_config_${privateCheck.code}` };
      }
      const effectiveDefaultConfig = params.defaultConfigPath ?? options.defaultConfigPath;
      const result = await runSharedVirtualFileScan({
        files: params.files,
        env,
        gitleaksBin: options.gitleaksBin,
        privateConfigPath: options.privateConfigPath,
        ...(effectiveDefaultConfig !== undefined && effectiveDefaultConfig.length > 0
          ? { defaultConfigPath: effectiveDefaultConfig }
          : {}),
        timeoutMs,
      });

      switch (result.kind) {
        case "clean":
          return { kind: "clean" };
        case "missing_binary":
          return { kind: "unavailable", reason: "gitleaks_missing_binary" };
        case "error":
          return {
            kind: "unavailable",
            reason:
              result.category === "private_word"
                ? "gitleaks_private_error"
                : "gitleaks_secret_error",
          };
        case "leaks":
          return {
            kind: "leaks",
            hits: result.findings.map((f) => ({
              category: f.category,
              location: f.location,
            })),
          };
      }
    },
  };
}
