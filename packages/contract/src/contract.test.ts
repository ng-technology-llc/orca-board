import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { oc } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_PROVIDERS,
  AGENT_STATUSES,
  ALL_AI_HINT_CODES,
  ALL_ERROR_CODES,
  ERROR_CODES,
  EVENT_KINDS,
  GLOSSARY_TERMS,
  IDENTITY_KINDS,
  PAIRING_EXCHANGE_RATE_LIMIT,
  PROJECT_KINDS,
  PUBLIC_BOARD_SHELL_ASSETS,
  ProcedureAccessSchema,
  RATE_LIMITED_ERROR,
  ROLE_KINDS,
  SEGMENT2_CONTRACT_VERSION,
  UNAUTHENTICATED_SURFACE_POLICY,
  WAITING_KINDS,
  WORK_GROUP_ROLE_KINDS,
  baseProcedure,
  contract,
  defineProcedure,
  listContractProcedures,
  segment2Contract,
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
  {
    router: {
      unthrottledExchange: defineProcedure({
        method: "POST",
        path: "/unthrottled-exchange",
        summary: "Unthrottled exchange",
        description: "Missing rateLimit on one_time_code endpoint",
        tags: ["auth"],
        access: { auth: "one_time_code" },
        cli: { exposeToAiCli: false },
      }).output(z.strictObject({})),
    },
    expected: "one_time_code",
  },
  {
    router: {
      exchangeOne: defineProcedure({
        method: "POST",
        path: "/exchange-one",
        summary: "Exchange one",
        description: "First exchange endpoint",
        tags: ["auth"],
        access: { auth: "one_time_code" },
        cli: { exposeToAiCli: false },
        rateLimit: PAIRING_EXCHANGE_RATE_LIMIT,
      })
        .errors(RATE_LIMITED_ERROR)
        .output(z.strictObject({})),
      exchangeTwo: defineProcedure({
        method: "POST",
        path: "/exchange-two",
        summary: "Exchange two",
        description: "Second unauthenticated exchange endpoint",
        tags: ["pairing"],
        access: { auth: "one_time_code" },
        cli: { exposeToAiCli: false },
        rateLimit: PAIRING_EXCHANGE_RATE_LIMIT,
      })
        .errors(RATE_LIMITED_ERROR)
        .output(z.strictObject({})),
    },
    expected: "at most one",
  },
];

describe("Segment 1 contract structure and compatibility", () => {
  it("keeps Segment 1 main contract at 5 procedures with rate-limited exchangeCode for #55/#56 compatibility", () => {
    const entries = listContractProcedures(contract);
    expect(entries.map((e) => e.keyPath)).toEqual([
      "agents.list",
      "agents.markRead",
      "auth.createOneTimeCode",
      "auth.exchangeCode",
      "events.subscribe",
    ]);
    expect(validateContractMetadata(contract)).toEqual([]);
    expect(contract.agents.list["~orpc"].meta.cli).toEqual({ exposeToAiCli: true });
    expect(contract.agents.markRead["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.auth.createOneTimeCode["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.auth.exchangeCode["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(contract.auth.exchangeCode["~orpc"].meta.rateLimit).toEqual(PAIRING_EXCHANGE_RATE_LIMIT);
    expect(contract.events.subscribe["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
    expect(ERROR_CODES).toHaveLength(8);
  });
});

describe("Segment 2 sub-contract and metadata validation", () => {
  it("exports Segment 2 sub-contract separately and validates full replacement of auth.* with pairing.*", () => {
    expect(listContractProcedures(segment2Contract).map((e) => e.keyPath)).toEqual([
      "devices.list",
      "devices.revoke",
      "pairing.create",
      "pairing.exchange",
    ]);
    expect(SEGMENT2_CONTRACT_VERSION).toMatch(/^v1-[0-9a-f]{16}$/u);
    expect(validateContractMetadata(segment2Contract)).toEqual([]);
    expect(segment2Contract.pairing.create["~orpc"].meta).toEqual({
      access: { auth: "bearer", allowedIdentities: ["owner"] },
      cli: { exposeToAiCli: false },
    });
    expect(segment2Contract.pairing.exchange["~orpc"].meta).toEqual({
      access: { auth: "one_time_code" },
      cli: { exposeToAiCli: false },
      rateLimit: PAIRING_EXCHANGE_RATE_LIMIT,
    });
    expect(segment2Contract.devices.list["~orpc"].meta).toEqual({
      access: { auth: "bearer", allowedIdentities: ["owner"] },
      cli: { exposeToAiCli: false },
    });
    expect(segment2Contract.devices.revoke["~orpc"].meta).toEqual({
      access: { auth: "bearer", allowedIdentities: ["owner"] },
      cli: { exposeToAiCli: false },
    });

    const targetSegment2Router = {
      agents: contract.agents,
      events: contract.events,
      ...segment2Contract,
    };
    expect(validateContractMetadata(targetSegment2Router)).toEqual([]);
    const unauthenticatedPaths = listContractProcedures(targetSegment2Router)
      .filter((entry) => {
        const meta = z.object({ access: ProcedureAccessSchema }).parse(entry.procedure["~orpc"].meta);
        return meta.access.auth !== "bearer";
      })
      .map((entry) => entry.keyPath);
    expect(unauthenticatedPaths).toEqual([...UNAUTHENTICATED_SURFACE_POLICY.exchangeProcedures]);
  });

  it("blocks duplicate unauthenticated exchange endpoints, unthrottled one_time_code, and invalid metadata", () => {
    const naiveMergedRouter = { ...contract, ...segment2Contract };
    expect(
      validateContractMetadata(naiveMergedRouter).some((v) => v.message.includes("at most one")),
    ).toBe(true);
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
      ...ALL_ERROR_CODES,
      ...ALL_AI_HINT_CODES,
    ].map((token) => token.toLowerCase());

    for (const token of allContractTokens) {
      expect(asciiAvoidTerms.has(token)).toBe(false);
    }
  });
});
