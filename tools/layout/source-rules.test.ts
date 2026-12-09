import { expect, it } from "vitest";
import { checkBlockSourceRules } from "./source-rules.ts";

function makeReader(
  files: Readonly<Record<string, string>>,
): (filePath: string) => Promise<string | null> {
  return (filePath) => Promise.resolve(files[filePath] ?? null);
}

it("拦下功能文件夹里只转手的 index.ts，放行包根入口、ADR 0022 点名入口与含实际实现的 index.ts", async () => {
  const files: Readonly<Record<string, string>> = {
    "packages/contract/src/index.ts": 'export { PORT } from "./config/port.ts";\n',
    "packages/contract/src/config/port.ts": "export const PORT = 1;\n",
    "packages/contract/src/config/index.ts": 'export { PORT } from "./port.ts";\n',
    "packages/contract/src/paths/index.ts": 'import { LOC } from "./loc.ts";\nexport { LOC };\n',
    "packages/contract/src/paths/loc.ts": "export const LOC = 1;\n",
    "packages/contract/src/env/index.ts": "export function readEnv(): string { return ''; }\n",
  };
  const violations = await checkBlockSourceRules(
    "packages/contract",
    Object.keys(files),
    makeReader(files),
  );
  const paths = violations.map((v) => v.path);
  expect(paths).toContain("packages/contract/src/config/index.ts");
  expect(paths).toContain("packages/contract/src/paths/index.ts");
  expect(paths).not.toContain("packages/contract/src/index.ts");
  expect(paths).not.toContain("packages/contract/src/env/index.ts");
  expect(violations[0]?.message).toContain("./port.ts");

  const serverFiles: Readonly<Record<string, string>> = {
    "apps/server/src/service/hub/index.ts": 'export { run } from "./hub-service.ts";\n',
    "apps/server/src/service/hub/hub-service.ts": "export const run = 1;\n",
  };
  const serverViolations = await checkBlockSourceRules(
    "apps/server",
    Object.keys(serverFiles),
    makeReader(serverFiles),
  );
  expect(serverViolations).toEqual([]);
});

it("shared/ 文件被两个以上功能直接或传递引用时放行，只被零个或一个功能引用时报错并点名移到哪", async () => {
  const files: Readonly<Record<string, string>> = {
    "packages/contract/src/shared/core.ts": "export const CORE = 1;\n",
    "packages/contract/src/shared/facade.ts": 'import { CORE } from "./core.ts";\nexport const FACADE = CORE;\n',
    "packages/contract/src/shared/only-one.ts": "export const ONE = 1;\n",
    "packages/contract/src/shared/unused.ts": "export const ZERO = 0;\n",
    "packages/contract/src/env/a.ts": 'import { FACADE } from "../shared/facade.ts";\nexport const A = FACADE;\n',
    "packages/contract/src/paths/b.ts": 'import { FACADE } from "../shared/facade.ts";\nexport const B = FACADE;\n',
    "packages/contract/src/credentials/c.ts": 'import { ONE } from "../shared/only-one.ts";\nexport const C = ONE;\n',
    "packages/contract/src/testing/fixture.ts": 'import { ONE } from "../shared/only-one.ts";\nexport const F = ONE;\n',
    "packages/contract/src/env/a.test.ts": 'import { ONE } from "../shared/only-one.ts";\nexport const T = ONE;\n',
  };
  const violations = await checkBlockSourceRules(
    "packages/contract",
    Object.keys(files),
    makeReader(files),
  );
  const byPath = new Map(violations.map((v) => [v.path, v.message]));
  expect(byPath.has("packages/contract/src/shared/core.ts")).toBe(false);
  expect(byPath.has("packages/contract/src/shared/facade.ts")).toBe(false);
  expect(byPath.get("packages/contract/src/shared/only-one.ts")).toContain(
    "packages/contract/src/credentials/only-one.ts",
  );
  expect(byPath.get("packages/contract/src/shared/unused.ts")).toContain("未被任何功能文件夹引用");
});

it("apps/server 里 api/questions 与 service/questions 同属一个功能，不能充当两个不同功能", async () => {
  const files: Readonly<Record<string, string>> = {
    "apps/server/src/shared/q-helper.ts": "export const Q = 1;\n",
    "apps/server/src/api/questions/route.ts": 'import { Q } from "../../shared/q-helper.ts";\nexport const R = Q;\n',
    "apps/server/src/service/questions/svc.ts": 'import { Q } from "../../shared/q-helper.ts";\nexport const S = Q;\n',
  };
  const violations = await checkBlockSourceRules(
    "apps/server",
    Object.keys(files),
    makeReader(files),
  );
  expect(violations).toHaveLength(1);
  expect(violations[0]?.message).toContain("questions");
});
