import { OpenAPIHandler } from "@orpc/openapi/node";
import { implement } from "@orpc/server";
import {
  CONTRACT_VERSION,
  PAIRING_TTL_SECONDS,
  segment2Contract,
  type DeviceSummary,
} from "@orca-board/contract";
import {
  TEST_ONE_TIME_CODE,
  TEST_OWNER_TOKEN,
  assertMatchingVersion,
  assertOwnerAuth,
  startOpenApiHttpServer,
  type FakeBackendContext,
  type FakeBackendHandle,
} from "./fake-backend.integration-helper.ts";

export const TEST_PAIRING_SHORT_CODE = "AB23CD45";
export const TEST_DEVICE_ID_1 = "dev:0194b8c2a1f04e7b";
export const TEST_DEVICE_ID_2 = "dev:0194b8c2a1f04e7c";

export interface FakeSegment2BackendHandle extends FakeBackendHandle {
  readonly createdPairingDeviceNames: Array<string | undefined>;
}

const os2 = implement(segment2Contract).$context<FakeBackendContext>();

function createInitialDevices(): Map<string, DeviceSummary> {
  return new Map<string, DeviceSummary>([
    [
      TEST_DEVICE_ID_1,
      {
        id: TEST_DEVICE_ID_1,
        name: "Work Phone",
        pairedAt: "2026-12-06T10:00:00Z",
        lastUsedAt: "2026-12-06T11:30:00Z",
      },
    ],
    [
      TEST_DEVICE_ID_2,
      {
        id: TEST_DEVICE_ID_2,
        name: "Tablet",
        pairedAt: "2026-12-05T08:00:00Z",
        lastUsedAt: "2026-12-05T09:00:00Z",
      },
    ],
  ]);
}

function createPairingHandlers(
  serverVersion: string,
  pairingTtlSeconds: number,
  createdPairingDeviceNames: Array<string | undefined>,
) {
  return {
    create: os2.pairing.create.handler(({ context, input, errors }) => {
      assertMatchingVersion(
        context.versionHeader,
        serverVersion,
        errors.CONTRACT_VERSION_MISMATCH,
      );
      assertOwnerAuth(context.authHeader, "pairing.create", errors);
      createdPairingDeviceNames.push(input.deviceName);
      return {
        code: TEST_ONE_TIME_CODE,
        shortCode: TEST_PAIRING_SHORT_CODE,
        expiresAt: "2026-12-06T12:03:00Z",
        ttlSeconds: pairingTtlSeconds,
      };
    }),
    exchange: os2.pairing.exchange.handler(() => ({
      token: TEST_OWNER_TOKEN,
      tokenType: "Bearer" as const,
      identity: { kind: "owner" as const },
      device: {
        id: TEST_DEVICE_ID_1,
        name: "Work Phone",
        pairedAt: "2026-12-06T10:00:00Z",
        lastUsedAt: "2026-12-06T11:30:00Z",
      },
      expiresAt: null,
    })),
  };
}

function createDeviceHandlers(
  serverVersion: string,
  devices: Map<string, DeviceSummary>,
) {
  return {
    list: os2.devices.list.handler(({ context, errors }) => {
      assertMatchingVersion(
        context.versionHeader,
        serverVersion,
        errors.CONTRACT_VERSION_MISMATCH,
      );
      assertOwnerAuth(context.authHeader, "devices.list", errors);
      return {
        serverTime: "2026-12-06T12:01:00Z",
        currentDeviceId: null,
        devices: [...devices.values()],
      };
    }),
    revoke: os2.devices.revoke.handler(({ context, input, errors }) => {
      assertMatchingVersion(
        context.versionHeader,
        serverVersion,
        errors.CONTRACT_VERSION_MISMATCH,
      );
      assertOwnerAuth(context.authHeader, "devices.revoke", errors);
      if (!devices.has(input.deviceId)) {
        throw errors.DEVICE_NOT_FOUND({
          data: {
            params: { deviceId: input.deviceId },
            retryable: false,
            aiHint: "verify_device_id",
          },
        });
      }
      devices.delete(input.deviceId);
      return {
        deviceId: input.deviceId,
        revokedAt: "2026-12-06T12:02:00Z",
      };
    }),
  };
}

export async function startFakeSegment2Backend(options?: {
  readonly serverContractVersion?: string;
  readonly pairingTtlSeconds?: number;
}): Promise<FakeSegment2BackendHandle> {
  const serverVersion = options?.serverContractVersion ?? CONTRACT_VERSION;
  const pairingTtlSeconds = options?.pairingTtlSeconds ?? PAIRING_TTL_SECONDS;
  const devices = createInitialDevices();
  const createdPairingDeviceNames: Array<string | undefined> = [];
  const router = os2.router({
    pairing: createPairingHandlers(
      serverVersion,
      pairingTtlSeconds,
      createdPairingDeviceNames,
    ),
    devices: createDeviceHandlers(serverVersion, devices),
  });
  const base = await startOpenApiHttpServer(new OpenAPIHandler(router));
  return {
    ...base,
    createdPairingDeviceNames,
  };
}
