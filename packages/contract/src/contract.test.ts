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
  PROJECT_KINDS,
  ROLE_KINDS,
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
];

describe("contract structure, access, cli, and error metadata", () => {
  it("exposes all five Segment 1 procedures with valid access, cli, route, and 4-field errors", () => {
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
    expect(contract.events.subscribe["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
  });

  it("blocks missing access, missing cli, owner-only AI CLI exposure, and malformed errors", () => {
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
      ...ERROR_CODES,
      ...AI_HINT_CODES,
    ].map((token) => token.toLowerCase());

    for (const token of allContractTokens) {
      expect(asciiAvoidTerms.has(token)).toBe(false);
    }
  });
});
