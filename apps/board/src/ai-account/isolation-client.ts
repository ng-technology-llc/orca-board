import {
  segment6Contract,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { OpenAPILink } from "@orpc/openapi-client/fetch";
import {
  buildBoardApiHeaders,
  normalizeBoardApiUrl,
  type CreateBoardApiClientOptions,
} from "../shared/api-client.ts";

const isolationClientContract = {
  isolation: segment6Contract.isolation,
} as const;

type IsolationContractClient = ContractRouterClient<
  typeof isolationClientContract,
  Record<string, never>
>;

export interface IsolationClient {
  getStatus(): Promise<IsolationStatusOutput>;
  runCheck(): Promise<IsolationStatusOutput>;
}

export function createIsolationClient(
  options: CreateBoardApiClientOptions,
): IsolationClient {
  const link = new OpenAPILink<Record<string, never>>(isolationClientContract, {
    url: normalizeBoardApiUrl(options.baseUrl),
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    headers: (): Record<string, string> => buildBoardApiHeaders(options.getToken),
  });
  const client: IsolationContractClient = createORPCClient(link);
  return {
    getStatus(): Promise<IsolationStatusOutput> {
      return client.isolation.getStatus();
    },
    runCheck(): Promise<IsolationStatusOutput> {
      return client.isolation.runCheck({});
    },
  };
}
