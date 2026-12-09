import {
  ORCA_ISOLATED_RUN_ENV,
  OwnerCopyCollisionError,
  assertNotOwnerCopyInIsolatedRun,
  extractPortFromUrl,
  isIsolatedRun,
  type OwnerCopyCheckInput,
  type OwnerCopyCollision,
} from "@orca-board/host-runtime";
import {
  CLI_DETAIL_I18N_KEYS,
  buildCliFailure,
  type CliDetailKey,
  type CliFailure,
  type CliTranslator,
} from "./messages.ts";

export { OwnerCopyCollisionError };

export function assertOwnerCopyAllowed(input: OwnerCopyCheckInput): void {
  assertNotOwnerCopyInIsolatedRun(input);
}

function selectOwnerCopyDetailKey(
  collisions: readonly OwnerCopyCollision[],
): CliDetailKey {
  const hasPort = collisions.some((c) => c.code === "OWNER_COPY_PORT_COLLISION");
  const hasService = collisions.some(
    (c) =>
      c.code === "OWNER_COPY_SERVICE_NAME_COLLISION" ||
      c.code === "OWNER_COPY_SERVICE_FILE_COLLISION",
  );
  const hasPath = collisions.some(
    (c) => c.code === "OWNER_COPY_DIR_COLLISION" || c.code === "OWNER_COPY_FILE_COLLISION",
  );
  if (hasPort && (hasPath || hasService)) {
    return CLI_DETAIL_I18N_KEYS.ISOLATED_RUN_OWNER_COPY_BLOCKED;
  }
  if (hasPort) {
    return CLI_DETAIL_I18N_KEYS.ISOLATED_RUN_OWNER_PORT_BLOCKED;
  }
  if (hasService && !hasPath) {
    return CLI_DETAIL_I18N_KEYS.ISOLATED_RUN_OWNER_SERVICE_BLOCKED;
  }
  return CLI_DETAIL_I18N_KEYS.ISOLATED_RUN_OWNER_PATH_BLOCKED;
}

export function buildOwnerCopyGuardFailure(
  collisions: readonly OwnerCopyCollision[],
  translator?: CliTranslator,
): CliFailure {
  const targets = collisions.map((c) => c.target).join(", ");
  return buildCliFailure({
    code: "FORBIDDEN",
    params: { targets },
    retryable: false,
    aiHint: "fix_input",
    detailKey: selectOwnerCopyDetailKey(collisions),
    ...(translator !== undefined ? { translator } : {}),
  });
}

export function defaultCliFetch(
  request: Request,
  init?: RequestInit,
): Promise<Response> {
  const port = extractPortFromUrl(request.url);
  if (port !== null) {
    assertOwnerCopyAllowed({ ports: [port] });
  }
  return fetch(request, init);
}

export function withIsolatedRunServiceEnv(
  environment: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  if (!isIsolatedRun()) {
    return environment;
  }
  const marker = process.env[ORCA_ISOLATED_RUN_ENV];
  if (marker === undefined || marker.trim().length === 0) {
    return environment;
  }
  return {
    ...environment,
    [ORCA_ISOLATED_RUN_ENV]: marker,
  };
}

export async function readFileOutcomeWithGuard<T>(
  filePath: string,
  readFileOutcome: (filePath: string) => Promise<T>,
  translator?: CliTranslator,
): Promise<
  | { readonly ok: true; readonly outcome: T }
  | { readonly ok: false; readonly failure: CliFailure }
> {
  try {
    return { ok: true, outcome: await readFileOutcome(filePath) };
  } catch (err: unknown) {
    if (err instanceof OwnerCopyCollisionError) {
      return {
        ok: false,
        failure: buildOwnerCopyGuardFailure(err.collisions, translator),
      };
    }
    throw err;
  }
}

export interface ServiceOpGuardTarget {
  readonly spec: {
    readonly identity: {
      readonly serviceName: string;
      readonly darwinLabel: string;
    };
    readonly paths: {
      readonly serviceFile: string;
      readonly envFile: string | null;
    };
  };
  readonly logDir: string;
  readonly port: number;
}

export function assertServiceOpAllowed(
  ctx: ServiceOpGuardTarget,
  isRealIo: boolean,
  options?: { readonly checkPort?: boolean },
): void {
  if (!isRealIo) {
    return;
  }
  assertOwnerCopyAllowed({
    serviceNames: [ctx.spec.identity.serviceName, ctx.spec.identity.darwinLabel],
    serviceFiles: [ctx.spec.paths.serviceFile],
    ...(ctx.spec.paths.envFile !== null ? { files: [ctx.spec.paths.envFile] } : {}),
    dirs: [ctx.logDir],
    ...(options?.checkPort === true ? { ports: [ctx.port] } : {}),
  });
}
