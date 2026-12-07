import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { oc } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_PROVIDERS,
  AGENT_STATUSES,
  AI_HINT_CODES,
  CONTRACT_VERSION,
  ERROR_CODES,
  EVENT_KINDS,
  GLOSSARY_TERMS,
  IDENTITY_KINDS,
  PROJECT_KINDS,
  ROLE_KINDS,
  WAITING_KINDS,
  computeContractVersion,
  contract,
  defineProcedure,
  listContractProcedures,
  validateContractMetadata,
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

describe("contract structure and access metadata", () => {
  it("exposes all four Segment 1 procedures with valid access and route metadata", () => {
    const entries = listContractProcedures(contract);
    expect(entries.map((e) => e.keyPath)).toEqual([
      "agents.list",
      "agents.markRead",
      "auth.exchangeCode",
      "events.subscribe",
    ]);
    expect(validateContractMetadata(contract)).toEqual([]);
  });

  it("blocks procedures missing access metadata, empty allowedIdentities, or missing route", () => {
    const missingAccessRouter = {
      broken: oc
        .route({ method: "GET", path: "/broken" })
        .output(z.strictObject({})),
    };
    const missingAccessViolations =
      validateContractMetadata(missingAccessRouter);
    expect(missingAccessViolations).toHaveLength(1);
    expect(missingAccessViolations[0]?.message).toContain(
      "missing valid access metadata",
    );

    const emptyIdentitiesRouter = {
      broken: oc
        .$meta({ access: { auth: "bearer", allowedIdentities: [] } })
        .route({ method: "GET", path: "/empty" })
        .output(z.strictObject({})),
    };
    expect(validateContractMetadata(emptyIdentitiesRouter)).toHaveLength(1);

    const missingRouteRouter = {
      broken: oc
        .$meta({ access: { auth: "one_time_code" } })
        .output(z.strictObject({})),
    };
    const missingRouteViolations = validateContractMetadata(missingRouteRouter);
    expect(missingRouteViolations).toHaveLength(1);
    expect(missingRouteViolations[0]?.message).toContain(
      "missing explicit HTTP method or path",
    );
  });
});

describe("CONTRACT_VERSION determinism and sensitivity", () => {
  it("produces a stable v1-<16 hex> version that changes when contract changes", () => {
    expect(CONTRACT_VERSION).toMatch(/^v1-[0-9a-f]{16}$/u);
    expect(computeContractVersion(contract)).toBe(CONTRACT_VERSION);

    const mutated = {
      ...contract,
      extra: defineProcedure({
        method: "GET",
        path: "/extra",
        summary: "Extra",
        description: "Extra endpoint",
        tags: ["extra"],
        access: { auth: "bearer", allowedIdentities: ["owner"] },
      }).output(z.strictObject({ ok: z.boolean() })),
    };
    expect(computeContractVersion(mutated)).not.toBe(CONTRACT_VERSION);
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
