import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { oc } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_PROVIDERS,
  AGENT_STATUSES,
  AI_HINT_CODES,
  ERROR_CODES,
  EVENT_KINDS,
  GLOSSARY_TERMS,
  IDENTITY_KINDS,
  PAIRING_EXCHANGE_RATE_LIMIT,
  PROJECT_KINDS,
  PUBLIC_BOARD_SHELL_ASSETS,
  ProcedureAccessSchema,
  ROLE_KINDS,
  UNAUTHENTICATED_SURFACE_POLICY,
  WAITING_KINDS,
  WORK_GROUP_ROLE_KINDS,
  baseProcedure,
  contract,
  defineProcedure,
  listContractProcedures,
  validateContractMetadata,
  type AnyContractRouter,
} from "./index.ts";

const EXPECTED_GLOSSARY_PAIRS: Readonly<Record<string, string>> = {
  交办人: GLOSSARY_TERMS.owner,
  项目: GLOSSARY_TERMS.project,
  状态: GLOSSARY_TERMS.status,
  对话: GLOSSARY_TERMS.conversation,
  问题: GLOSSARY_TERMS.question,
  提醒: GLOSSARY_TERMS.alert,
  章程: GLOSSARY_TERMS.charter,
  防泄露: GLOSSARY_TERMS.leakGuard,
  对接: GLOSSARY_TERMS.liaison,
  工作组: GLOSSARY_TERMS.workGroup,
  规划: GLOSSARY_TERMS.planner,
  工人: GLOSSARY_TERMS.worker,
  验收: GLOSSARY_TERMS.verifier,
  审计: GLOSSARY_TERMS.auditor,
  快车道: GLOSSARY_TERMS.fastTrack,
  看板: GLOSSARY_TERMS.board,
  终端: GLOSSARY_TERMS.terminal,
  练习项目: GLOSSARY_TERMS.practiceProject,
};

const INVALID_CONTRACT_CASES: readonly {
  readonly router: AnyContractRouter;
  readonly expected: string;
}[] = [
  {
    router: {
      broken: oc
        .route({ method: "GET", path: "/broken" })
        .output(z.strictObject({})),
    },
    expected: "missing valid access metadata",
  },
  {
    router: {
      badCli: defineProcedure({
        method: "POST",
        path: "/bad-cli",
        summary: "Bad",
        description: "Owner only exposed to AI CLI",
        tags: ["auth"],
        access: { auth: "bearer", allowedIdentities: ["owner"] },
        cli: { exposeToAiCli: true },
      }).output(z.strictObject({})),
    },
    expected: "cli.exposeToAiCli=true",
  },
  {
    router: {
      badErr: defineProcedure({
        method: "GET",
        path: "/bad-err",
        summary: "Bad err",
        description: "Unregistered error",
        tags: ["agents"],
        access: { auth: "bearer", allowedIdentities: ["owner"] },
        cli: { exposeToAiCli: false },
      })
        .errors({ CUSTOM_UNREGISTERED: { status: 400, data: z.strictObject({}) } })
        .output(z.strictObject({})),
    },
    expected: "unregistered error code",
  },
  {
    router: {
      badErrShape: baseProcedure
        .meta({
          access: { auth: "bearer", allowedIdentities: ["owner"] },
          cli: { exposeToAiCli: false },
        })
        .route({ method: "GET", path: "/bad-shape" })
        .errors({
          AGENT_NOT_FOUND: {
            status: 404,
            data: z.strictObject({ params: z.strictObject({}) }),
          },
        })
        .output(z.strictObject({})),
    },
    expected: "4-field data schema",
  },
  {
    router: {
      missingRateLimitErr: defineProcedure({
        method: "POST",
        path: "/bad-rate-limit",
        summary: "Bad rate limit",
        description: "Declares rateLimit without RATE_LIMITED error",
        tags: ["pairing"],
        access: { auth: "one_time_code" },
        cli: { exposeToAiCli: false },
        rateLimit: PAIRING_EXCHANGE_RATE_LIMIT,
      }).output(z.strictObject({})),
    },
    expected: "RATE_LIMITED error",
  },
  {
    router: {
      invalidRateLimitMeta: baseProcedure
        .meta({
          access: { auth: "one_time_code" },
          cli: { exposeToAiCli: false },
          rateLimit: {
            scope: "global",
            maxRequests: 0,
            windowSeconds: 1,
            invalidateOnFailure: false,
          },
        })
        .route({ method: "POST", path: "/bad-rate-limit-meta" })
        .output(z.strictObject({})),
    },
    expected: "invalid rateLimit metadata",
  },
];

describe("contract structure, access, cli, and error metadata", () => {
  it("exposes all Segment 1 and Segment 2 procedures with valid access, cli, rateLimit, route, and 4-field errors", () => {
    const entries = listContractProcedures(contract);
    expect(entries.map((e) => e.keyPath)).toEqual([
      "agents.list",
      "agents.markRead",
      "auth.createOneTimeCode",
      "auth.exchangeCode",
      "devices.list",
      "devices.revoke",
      "events.subscribe",
      "pairing.create",
      "pairing.exchange",
    ]);
    expect(validateContractMetadata(contract)).toEqual([]);
    expect(contract.agents.list["~orpc"].meta.cli).toEqual({ exposeToAiCli: true });
    expect(contract.agents.markRead["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.auth.createOneTimeCode["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.auth.exchangeCode["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.events.subscribe["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.pairing.create["~orpc"].meta.access).toEqual({
      auth: "bearer",
      allowedIdentities: ["owner"],
    });
    expect(contract.pairing.create["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.pairing.exchange["~orpc"].meta.access).toEqual({ auth: "one_time_code" });
    expect(contract.pairing.exchange["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.pairing.exchange["~orpc"].meta.rateLimit).toEqual(PAIRING_EXCHANGE_RATE_LIMIT);
    expect(contract.devices.list["~orpc"].meta.access).toEqual({
      auth: "bearer",
      allowedIdentities: ["owner"],
    });
    expect(contract.devices.list["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.devices.revoke["~orpc"].meta.access).toEqual({
      auth: "bearer",
      allowedIdentities: ["owner"],
    });
    expect(contract.devices.revoke["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
  });

  it("restricts unauthenticated API procedures strictly to exchange endpoints and blocks invalid metadata", () => {
    const unauthenticatedPaths = listContractProcedures(contract)
      .filter((entry) => {
        const meta = z
          .object({ access: ProcedureAccessSchema })
          .parse(entry.procedure["~orpc"].meta);
        return meta.access.auth !== "bearer";
      })
      .map((entry) => entry.keyPath);
    expect(unauthenticatedPaths).toEqual([
      ...UNAUTHENTICATED_SURFACE_POLICY.exchangeProcedures,
    ]);
    for (const entry of INVALID_CONTRACT_CASES) {
      const violations = validateContractMetadata(entry.router);
      expect(violations.some((v) => v.message.includes(entry.expected))).toBe(true);
    }
  });
});

describe("GLOSSARY.md alignment", () => {
  it("pairs every formal term in GLOSSARY.md 1-to-1 and avoids all forbidden terms", async () => {
    const glossaryPath = resolve(import.meta.dirname, "../../../GLOSSARY.md");
    const raw = await readFile(glossaryPath, "utf8");
    const formalTerms = [...raw.matchAll(/^\*\*([^*\r\n]+)\*\*：/gmu)].map(
      (match) => match[1] ?? "",
    );
    expect(formalTerms).toEqual(Object.keys(EXPECTED_GLOSSARY_PAIRS));

    const machineNames = Object.values(GLOSSARY_TERMS);
    expect(new Set(machineNames).size).toBe(machineNames.length);

    const avoidTerms = [...raw.matchAll(/^_别说_：(.+)$/gmu)].flatMap(
      (match) =>
        (match[1] ?? "")
          .split(/[、，,]/u)
          .map((item) => item.trim().toLowerCase())
          .filter((item) => item.length > 0),
    );
    const asciiAvoidTerms = new Set(
      avoidTerms.filter((term) => /^[a-z0-9_-]+$/u.test(term)),
    );

    const allContractTokens = [
      ...machineNames,
      ...AGENT_STATUSES,
      ...WAITING_KINDS,
      ...AGENT_PROVIDERS,
      ...IDENTITY_KINDS,
      ...ROLE_KINDS,
      ...WORK_GROUP_ROLE_KINDS,
      ...EVENT_KINDS,
      ...PROJECT_KINDS,
      ...PUBLIC_BOARD_SHELL_ASSETS,
      ...ERROR_CODES,
      ...AI_HINT_CODES,
    ].map((token) => token.toLowerCase());

    for (const token of allContractTokens) {
      expect(asciiAvoidTerms.has(token)).toBe(false);
    }
  });
});
