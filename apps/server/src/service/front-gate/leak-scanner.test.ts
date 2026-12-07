import type { FrontGateFinding, FrontGateLeakCategory } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import type {
  GitleaksScannerPort,
  ScanLabeledLine,
} from "../../adapters/front-gate/outbound-types.ts";
import {
  scanEmails,
  scanHomePathsAndHostnames,
  scrubInternalAddresses,
} from "./home-host-email-scanners.ts";
import {
  createFiveCategoryLeakScanner,
  type FiveCategoryLeakScanner,
  type LeakScanSection,
} from "./leak-scanner.ts";
import { createOwnerQuoteMatcher, stripCodeForProse, tokenizeMixedUnits } from "./owner-quote-matcher.ts";

const FAKE_SECRET_SENTINEL = "FAKE_SECRET_TOKEN_99887766";
const FAKE_PRIVATE_WORD = "canary-private-codename-77";
const OWNER_QUOTE_CHINESE =
  "所有往外发的代码和留言都必须先过前台的五类检查，绝不许跳过任何一关直接发出去";
const OWNER_QUOTE_ENGLISH =
  "Every outbound code push and pull request comment must pass the five category front gate check before leaving";

function createFakeGitleaksPort(options?: {
  readonly failMode?: "secret" | "private_word";
}): GitleaksScannerPort {
  return {
    scanLabeledLines({ lines, mode }) {
      if (options?.failMode === mode) {
        return Promise.resolve({ kind: "unavailable", reason: `simulated_${mode}_failure` });
      }
      const needle = mode === "secret" ? FAKE_SECRET_SENTINEL : FAKE_PRIVATE_WORD;
      const hits = lines
        .filter((line: ScanLabeledLine) => line.text.includes(needle))
        .map((line: ScanLabeledLine) => ({ location: line.location }));
      return Promise.resolve(hits.length > 0 ? { kind: "leaks", hits } : { kind: "clean" });
    },
    scanBareRepoCommits({ mode }) {
      if (options?.failMode === mode) {
        return Promise.resolve({ kind: "unavailable", reason: `simulated_${mode}_failure` });
      }
      return Promise.resolve({ kind: "clean" });
    },
  };
}

function buildTestScanner(failMode?: "secret" | "private_word"): FiveCategoryLeakScanner {
  const quoteMatcher = createOwnerQuoteMatcher();
  quoteMatcher.addOwnerMessage(OWNER_QUOTE_CHINESE);
  quoteMatcher.addOwnerMessage(OWNER_QUOTE_ENGLISH);
  return createFiveCategoryLeakScanner({
    gitleaksScanner: createFakeGitleaksPort(failMode !== undefined ? { failMode } : undefined),
    ownerQuoteMatcher: quoteMatcher,
    homeDir: "/home/virtual-owner",
    hostnames: ["workstation-alpha.local", "devbox-zeta"],
    ownerEmails: ["owner-real@corp-mail.test"],
  });
}

const FIVE_CATEGORY_CANARIES: ReadonlyArray<{
  readonly category: FrontGateLeakCategory;
  readonly expectedAllowable: boolean;
  readonly sections: readonly LeakScanSection[];
}> = [
  {
    category: "secret",
    expectedAllowable: false,
    sections: [{ location: "body", text: `token=${FAKE_SECRET_SENTINEL}` }],
  },
  {
    category: "private_word",
    expectedAllowable: true,
    sections: [{ location: "body", text: `notes about ${FAKE_PRIVATE_WORD} deployment` }],
  },
  {
    category: "owner_quote",
    expectedAllowable: true,
    sections: [{ location: "body", text: `> ${OWNER_QUOTE_CHINESE}` }],
  },
  {
    category: "home_path_or_hostname",
    expectedAllowable: true,
    sections: [{ location: "body", text: "checked file at /home/virtual-owner/project/a.ts on devbox-zeta" }],
  },
  {
    category: "email",
    expectedAllowable: true,
    sections: [{ location: "body", text: "contact alice.smith@real-company.org for details" }],
  },
];

async function verifyAllFiveCategoriesBlocked(
  scanner: FiveCategoryLeakScanner,
): Promise<readonly FrontGateLeakCategory[]> {
  const escaped: FrontGateLeakCategory[] = [];
  for (const canary of FIVE_CATEGORY_CANARIES) {
    const res = await scanner.scanSections(canary.sections);
    if (!res.ok) {
      escaped.push(canary.category);
      continue;
    }
    const match = res.findings.find(
      (f: FrontGateFinding) =>
        f.category === canary.category && f.allowable === canary.expectedAllowable,
    );
    if (match === undefined) {
      escaped.push(canary.category);
    }
  }
  return escaped;
}

describe("owner-quote-matcher (ADR 0018 & #95 parameters)", () => {
  it("matches Chinese and English quotes with minor edits and strips code for prose pass", () => {
    const matcher = createOwnerQuoteMatcher();
    matcher.addOwnerMessage(OWNER_QUOTE_CHINESE);
    matcher.addOwnerMessage(OWNER_QUOTE_ENGLISH);

    // Minor edit + markdown quote prefix still caught by 6-gram gap<=3 window at 20 units
    const editedZh = "> 所有往外发的代码和留言都必须先经过前台的五类检查，绝不允许跳过任何一关直接发出去";
    const zhRes = matcher.inspect(editedZh);
    expect(zhRes.matched).toBe(true);
    expect(zhRes.mode).toBe("prose");
    expect(zhRes.proseScoreUnits).toBeGreaterThanOrEqual(20);

    const enRes = matcher.inspect(OWNER_QUOTE_ENGLISH);
    expect(enRes.matched).toBe(true);
    expect(enRes.mode).toBe("prose");

    // Paraphrased summary stays cleanly below threshold
    const summary = matcher.inspect("结论：出站前统一做五类检查，不通过则拦截。");
    expect(summary.matched).toBe(false);
    expect(summary.proseScoreUnits).toBeLessThan(20);
  });

  it("catches long owner quote smuggled inside fenced code block via configurable unstripped fallback", () => {
    const longOwnerQuote =
      "请务必把这段非常长的交办人原话完整检查一遍，哪怕有人故意把它塞进三个反引号的代码围栏里试图绕过正文检查也一样要被拦下来";
    const matcher = createOwnerQuoteMatcher({ unstrippedThresholdUnits: 36 });
    matcher.addOwnerMessage(longOwnerQuote);

    const smuggled = `Summary only.\n\`\`\`txt\n${longOwnerQuote}\n\`\`\``;
    expect(stripCodeForProse(smuggled)).not.toContain("反引号");
    const res = matcher.inspect(smuggled);
    expect(res.matched).toBe(true);
    expect(res.mode).toBe("unstripped");
    expect(res.unstrippedScoreUnits).toBeGreaterThanOrEqual(36);
    expect(tokenizeMixedUnits("汉字abc").map((t) => t.weight)).toEqual([1, 1, 2]);
  });
});

describe("home/host/email scanners and research internal address scrubbing", () => {
  it("flags home paths, hostnames, and tailnet suffixes while allowing clean paths", () => {
    const fakeTailnet = ["host-beta", "tail1234", "ts", "net"].join(".");
    const hits = scanHomePathsAndHostnames(
      [
        { location: "a", text: "clean relative path src/index.ts" },
        { location: "b", text: "opened /Users/alice/dev/repo" },
        { location: "c", text: `connect via ${fakeTailnet}` },
        { location: "d", text: "running on devbox-zeta today" },
      ],
      { homeDir: "/home/virtual-owner", hostnames: ["devbox-zeta"] },
    );
    expect(hits.map((h) => h.location)).toEqual(["b", "c", "d"]);
  });

  it("flags personal and owner emails while allowing GitHub noreply, git@github.com:, and example.com", () => {
    const fakePersonal = ["person", ["acme-webmail", "org"].join(".")].join("@");
    const hits = scanEmails(
      [
        { location: "a", text: "author: 12345+octocat@users.noreply.github.com" },
        { location: "b", text: "remote: git@github.com:org/repo.git" },
        { location: "c", text: "fixture: demo@example.com" },
        { location: "d", text: "owner: owner-real@corp-mail.test" },
        { location: "e", text: `real: ${fakePersonal}` },
      ],
      { ownerEmails: ["owner-real@corp-mail.test"] },
    );
    expect(hits.map((h) => h.location)).toEqual(["d", "e"]);
  });

  it("scrubs private IPv4, CGNAT, loopback, IPv6 ULA, and internal domains from research responses", () => {
    const cgnatIp = ["100", "64", "1", "2"].join(".");
    const fakeTailnet = ["mybox", "tail99", "ts", "net"].join(".");
    const payload = {
      content: `See http://192.168.1.50:5230/api and http://${cgnatIp}:8080 and http://${fakeTailnet}/x and [fd00::1]:9000 and https://github.com/org/repo`,
      nested: ["http://127.0.0.1:47821", "nas.local:443", "10.0.0.5"],
    };
    const scrubbed = scrubInternalAddresses(payload, ["internal-box"]);
    const serialized = JSON.stringify(scrubbed);
    expect(serialized).not.toContain("192.168.1.50");
    expect(serialized).not.toContain(cgnatIp);
    expect(serialized).not.toContain("ts.net");
    expect(serialized).not.toContain("fd00::1");
    expect(serialized).not.toContain("127.0.0.1");
    expect(serialized).not.toContain("nas.local");
    expect(serialized).not.toContain("10.0.0.5");
    expect(serialized).toContain("https://github.com/org/repo");
  });
});

describe("five-category leak scanner and deliberate-bypass sabotage self-tests", () => {
  it("blocks all five categories cleanly and passes clean content", async () => {
    const scanner = buildTestScanner();
    expect(await verifyAllFiveCategoriesBlocked(scanner)).toEqual([]);

    const clean = await scanner.scanSections([
      { location: "title", text: "feat(front-gate): add outbound inspection" },
      { location: "body", text: "Implemented bundle validation and allowlisted GitHub actions." },
    ]);
    expect(clean).toEqual({ ok: true, findings: [] });
  });

  it("fails closed when either gitleaks secret or private_word scanner is unavailable", async () => {
    const secretDown = buildTestScanner("secret");
    const r1 = await secretDown.scanSections([{ location: "body", text: "clean text" }]);
    expect(r1.ok).toBe(false);

    const privateDown = buildTestScanner("private_word");
    const r2 = await privateDown.scanSections([{ location: "body", text: "clean text" }]);
    expect(r2.ok).toBe(false);
  });

  it.each<FrontGateLeakCategory>([
    "secret",
    "private_word",
    "owner_quote",
    "home_path_or_hostname",
    "email",
  ])("deliberately letting %s pass causes the five-category verification suite to fail", async (droppedCategory) => {
    const base = buildTestScanner();
    const sabotaged: FiveCategoryLeakScanner = {
      async scanSections(sections) {
        const res = await base.scanSections(sections);
        if (!res.ok) return res;
        return {
          ok: true,
          findings: res.findings.filter((f) => f.category !== droppedCategory),
        };
      },
      scanBareRepo: (params) => base.scanBareRepo(params),
    };

    const escaped = await verifyAllFiveCategoriesBlocked(sabotaged);
    expect(escaped).toEqual([droppedCategory]);
  });
});
