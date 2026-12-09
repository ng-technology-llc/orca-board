import { expect, it } from "vitest";
import {
  ADR0022_NAMED_INDEX_FILES,
  CHECK_TOPIC_VOCABULARY,
  DISALLOWED_TECH_DIRS,
  EXTERNAL_SYSTEM_VOCABULARY,
  FEATURE_VOCABULARY,
  LAYER_ENTRY_FILES,
  SINGLE_FEATURE_PACKAGES,
  TESTING_SUBDIR_VOCABULARY,
  getAllowedEntryFilesForDir,
  isSingleFeaturePackage,
} from "./vocabulary.ts";

const KEBAB_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

it("三张词表全部为合法小写连字符词、无重名且不与禁止技术分类目录冲突", () => {
  for (const list of [
    FEATURE_VOCABULARY,
    EXTERNAL_SYSTEM_VOCABULARY,
    CHECK_TOPIC_VOCABULARY,
    TESTING_SUBDIR_VOCABULARY,
  ]) {
    const seen = new Set<string>();
    for (const entry of list) {
      expect(KEBAB_RE.test(entry.name), entry.name).toBe(true);
      expect(seen.has(entry.name), entry.name).toBe(false);
      expect(DISALLOWED_TECH_DIRS.has(entry.name), entry.name).toBe(false);
      expect(entry.description.length).toBeGreaterThan(0);
      seen.add(entry.name);
    }
  }
});

it("功能词表正确映射 GLOSSARY 中文正式词且保留主流叫法 front-gate / ai-account", () => {
  const byName = new Map(FEATURE_VOCABULARY.map((entry) => [entry.name, entry]));
  expect(byName.get("front-gate")?.glossaryTerm).toBe("前台");
  expect(byName.get("ai-account")?.glossaryTerm).toBe("AI 账号");
  expect(byName.get("conversation")?.glossaryTerm).toBe("对话");
  expect(byName.get("questions")?.glossaryTerm).toBe("问题");
  expect(byName.get("terminals")?.glossaryTerm).toBe("终端");
  expect(byName.get("work-groups")?.glossaryTerm).toBe("工作组");
  expect(byName.get("practice")?.glossaryTerm).toBe("练习项目");
});

it("单功能包登记与包根入口、ADR 0022 点名入口清单完整", () => {
  expect(isSingleFeaturePackage("packages/charters")).toBe(true);
  expect(isSingleFeaturePackage("packages/i18n")).toBe(true);
  expect(isSingleFeaturePackage("packages/contract")).toBe(false);
  for (const item of SINGLE_FEATURE_PACKAGES) {
    expect(item.reason.length).toBeGreaterThan(0);
  }
  for (const entries of Object.values(LAYER_ENTRY_FILES)) {
    for (const entry of entries) {
      expect(entry.file.length).toBeGreaterThan(0);
      expect(entry.usedBy.length).toBeGreaterThan(0);
    }
  }
  expect([...getAllowedEntryFilesForDir("packages/contract", "packages/contract/src")]).toEqual([
    "index.ts",
  ]);
  expect(ADR0022_NAMED_INDEX_FILES.has("apps/server/src/service/hub/index.ts")).toBe(true);
});
