import type { FrontGateFinding, FrontGateLeakCategory } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import type {
  GitleaksLeakHit,
  GitleaksScannerPort,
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
    scanVirtualFiles({ files }) {
      if (options?.failMode !== undefined) {
        return Promise.resolve({ kind: "unavailable", reason: `simulated_${options.failMode}_failure` });
      }
      const hits: GitleaksLeakHit[] = [];
      for (const vf of files) {
        for (const line of vf.lines) {
          if (line.text.includes(FAKE_SECRET_SENTINEL)) hits.push({ category: "secret", location: line.location });
          if (line.text.includes(FAKE_PRIVATE_WORD)) hits.push({ category: "private_word", location: line.location });
        }
      }
      return Promise.resolve(hits.length > 0 ? { kind: "leaks", hits } : { kind: "clean" });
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
  { category: "secret", expectedAllowable: false, sections: [{ location: "body", text: `token=${FAKE_SECRET_SENTINEL}` }] },
  { category: "private_word", expectedAllowable: true, sections: [{ location: "body", text: `notes about ${FAKE_PRIVATE_WORD} deployment` }] },
  { category: "owner_quote", expectedAllowable: true, sections: [{ location: "body", text: `> ${OWNER_QUOTE_CHINESE}` }] },
  { category: "home_path_or_hostname", expectedAllowable: true, sections: [{ location: "body", text: "checked file at /home/virtual-owner/project/a.ts on devbox-zeta" }] },
  { category: "email", expectedAllowable: true, sections: [{ location: "body", text: "contact alice.smith@real-company.org for details" }] },
];

async function verifyAllFiveCategoriesBlocked(
  scanner: FiveCategoryLeakScanner,
): Promise<readonly FrontGateLeakCategory[]> {
  const escaped: FrontGateLeakCategory[] = [];
  for (const canary of FIVE_CATEGORY_CANARIES) {
    const res = await scanner.scanSections(canary.sections);
    if (!res.ok) { escaped.push(canary.category); continue; }
    const match = res.findings.find(
      (f: FrontGateFinding) => f.category === canary.category && f.allowable === canary.expectedAllowable,
    );
    if (match === undefined) escaped.push(canary.category);
  }
  return escaped;
}

describe("owner-quote-matcher (ADR 0018 & review bypass regressions)", () => {
  it("matches edited Chinese/English quotes and catches parenthetical 4-char insertion", () => {
    const matcher = createOwnerQuoteMatcher();
    matcher.addOwnerMessage(OWNER_QUOTE_CHINESE);
    matcher.addOwnerMessage(OWNER_QUOTE_ENGLISH);

    const editedZh = "> 所有往外发的代码和留言都必须先经过前台的五类检查，绝不允许跳过任何一关直接发出去";
    expect(matcher.inspect(editedZh)).toMatchObject({ matched: true, mode: "prose" });
    expect(matcher.inspect(OWNER_QUOTE_ENGLISH)).toMatchObject({ matched: true, mode: "prose" });

    // Review regression: 4-char parenthetical insertion in the middle must not split below 20 units
    const inserted = "所有往外发的代码和留言都必须先过前台（补充说明）的五类检查，绝不许跳过任何一关直接发出去";
    expect(matcher.inspect(inserted).matched).toBe(true);

    // Paraphrased summary stays cleanly below threshold
    expect(matcher.inspect("结论：出站前统一做五类检查，不通过则拦截。").matched).toBe(false);
    expect(tokenizeMixedUnits("汉字abc").map((t) => t.weight)).toEqual([1, 1, 2]);
  });

  it("catches 20-35 unit Chinese quotes smuggled inside inline backticks or fenced code blocks", () => {
    const quote32 = "这条交办人原话一共三十二个汉字哪怕塞进反引号或者代码围栏里也一样要拦";
    const matcher = createOwnerQuoteMatcher({ unstrippedThresholdUnits: 36 });
    matcher.addOwnerMessage(quote32);

    expect(matcher.inspect(`说明：\`${quote32}\``).matched).toBe(true);
    expect(matcher.inspect(`\`\`\`txt\n${quote32}\n\`\`\``).matched).toBe(true);
    expect(matcher.inspect(`\`\`\`ts\n// ${quote32}\n\`\`\``).matched).toBe(true);
    // Genuine ASCII code fence is still stripped in prose pass
    expect(stripCodeForProse("```ts\nconst x = 1;\n```")).not.toContain("const x");
  });
});

describe("home/host/email scanners and internal address scrubbing (review regressions)", () => {
  it("catches hyphen/underscore hostnames, escaped paths, and file:///XML/table prefixes", () => {
    const fakeTailnet = ["host-beta", "tail1234", "ts", "net"].join(".");
    const hits = scanHomePathsAndHostnames(
      [
        { location: "clean", text: "clean relative path src/index.ts" },
        { location: "mac", text: "opened /Users/alice/dev/repo" },
        { location: "tailnet", text: `connect via ${fakeTailnet}` },
        { location: "branch", text: "branch feat/devbox-zeta-1" },
        { location: "tar", text: "backup_devbox-zeta_1.tar" },
        { location: "json", text: 'path: "\\/home\\/virtual-owner\\/repo"' },
        { location: "urlenc", text: "file=%2Fhome%2Fvirtual-owner%2Frepo" },
        { location: "fileurl", text: "file:///home/alice/repo" },
        { location: "xml", text: "<path>/home/alice/repo</path>" },
        { location: "table", text: "|/home/alice/repo|" },
        { location: "relhome", text: "home/virtual-owner/cfg.txt", isPath: true },
        { location: "relusers", text: "Users/alice/cfg.txt", isPath: true },
        { location: "relclean", text: "apps/server/src/index.ts", isPath: true },
      ],
      { homeDir: "/home/virtual-owner", hostnames: ["devbox-zeta"] },
    );
    expect(hits.map((h) => h.location)).toEqual([
      "mac", "tailnet", "branch", "tar", "json", "urlenc", "fileurl", "xml", "table", "relhome", "relusers",
    ]);
  });

  it("catches sentence-period, italic-underscore, and encoded emails while allowing noreply/example", () => {
    const fakePersonal = ["person", ["acme-webmail", "org"].join(".")].join("@");
    const hits = scanEmails(
      [
        { location: "noreply", text: "author: 12345+octocat@users.noreply.github.com" },
        { location: "gitssh", text: "remote: git@github.com:org/repo.git" },
        { location: "example", text: "fixture: demo@example.com" },
        { location: "owner", text: "owner: owner-real@corp-mail.test" },
        { location: "period", text: `Please contact ${fakePersonal}.` },
        { location: "italic", text: `Mail _${fakePersonal}_ now` },
        { location: "pct40", text: "encoded person%40acme-webmail.org" },
        { location: "html64", text: "entity person&#64;acme-webmail.org" },
      ],
      { ownerEmails: ["owner-real@corp-mail.test"] },
    );
    expect(hits.map((h) => h.location)).toEqual(["owner", "period", "italic", "pct40", "html64"]);
  });
});

describe("internal address scrubbing (review regressions)", () => {
  it("scrubs JSON keys, short IPv6 ULA, IPv4-mapped IPv6, CGNAT, and private domains", () => {
    const cgnatIp = ["100", "64", "1", "2"].join(".");
    const fakeTailnet = ["mybox", "tail99", "ts", "net"].join(".");
    const payload = {
      [`http://192.168.1.50:5230/key`]: `See http://${cgnatIp}:8080 and http://${fakeTailnet}/x`,
      nested: [
        "fd0::1",
        "[fd0::2]:9000",
        "::ffff:192.168.1.50",
        "[::ffff:127.0.0.1]:8080",
        "::ffff:c0a8:0101",
        "nas.local:443",
        "https://github.com/org/repo",
      ],
    };
    const scrubbed = scrubInternalAddresses(payload, ["internal-box"]);
    const serialized = JSON.stringify(scrubbed);
    expect(serialized).not.toContain("192.168.1.50");
    expect(serialized).not.toContain(cgnatIp);
    expect(serialized).not.toContain("ts.net");
    expect(serialized).not.toContain("fd0::1");
    expect(serialized).not.toContain("fd0::2");
    expect(serialized).not.toContain("127.0.0.1");
    expect(serialized).not.toContain("c0a8:0101");
    expect(serialized).not.toContain("nas.local");
    expect(serialized).toContain("https://github.com/org/repo");
  });
});

describe("five-category leak scanner and deliberate-bypass sabotage self-tests", () => {
  it("blocks all five categories, passes clean content, and fails closed on scanner outages", async () => {
    const scanner = buildTestScanner();
    expect(await verifyAllFiveCategoriesBlocked(scanner)).toEqual([]);
    const clean = await scanner.scanSections([
      { location: "title", text: "feat(front-gate): add outbound inspection" },
      { location: "body", text: "Implemented bundle validation and allowlisted GitHub actions." },
    ]);
    expect(clean).toEqual({ ok: true, findings: [] });
    expect((await buildTestScanner("secret").scanSections([{ location: "body", text: "clean" }])).ok).toBe(false);
    expect((await buildTestScanner("private_word").scanSections([{ location: "body", text: "clean" }])).ok).toBe(false);
  });

  it.each<FrontGateLeakCategory>([
    "secret", "private_word", "owner_quote", "home_path_or_hostname", "email",
  ])("deliberately letting %s pass causes the five-category verification suite to fail", async (droppedCategory) => {
    const base = buildTestScanner();
    const sabotaged: FiveCategoryLeakScanner = {
      async scanSections(sections) {
        const res = await base.scanSections(sections);
        if (!res.ok) return res;
        return { ok: true, findings: res.findings.filter((f) => f.category !== droppedCategory) };
      },
      scanVirtualFiles: (params) => base.scanVirtualFiles(params),
    };
    expect(await verifyAllFiveCategoriesBlocked(sabotaged)).toEqual([droppedCategory]);
  });
});
