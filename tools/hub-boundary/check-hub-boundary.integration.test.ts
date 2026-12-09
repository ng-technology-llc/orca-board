import { describe, expect, it } from "vitest";
import {
  createSyntaxOnlyRepoEslint,
  lintRepoSnippetSyntaxOnly,
} from "../testing/fixtures/eslint-runner.ts";

const syntaxEslint = createSyntaxOnlyRepoEslint();

describe("ADR 0022 两条纯 AST 语法规则在真实 eslint.config.ts 下的端到端生效校验", () => {
  it("真实 eslint 配置拦下派发口定时器、中枢命名空间 setInterval、非 sqlite 辅助文件状态表与动态 SQL", async () => {
    const dispatchTimerRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts";\nexport function bad(d: HerdrDispatchPort): void { setTimeout(() => { void d; }, 10); }\n',
      "apps/server/src/service/owner-send-service.ts",
    );
    expect(dispatchTimerRules).toContain("orca/no-hub-timer-dispatch");

    const hubNamespaceIntervalRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'import * as timers from "node:timers";\nexport function bad(): void { const every = timers.setInterval; every(() => { void 0; }, 1000); }\n',
      "apps/server/src/service/hub/hub-service.ts",
    );
    expect(hubNamespaceIntervalRules).toContain("orca/no-hub-timer-dispatch");

    const hubTimeoutRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      "export function ok(cb: () => void): void { setTimeout(cb, 10); }\n",
      "apps/server/src/service/hub/hub-types.ts",
    );
    expect(hubTimeoutRules).not.toContain("orca/no-hub-timer-dispatch");

    const helperBypassRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(db: { prepare: (s: string) => void }, tbl: string): void { db.prepare("SELECT * FROM hub_work_groups"); db.prepare("UPDATE " + tbl + " SET state = ?"); }\n',
      "apps/server/src/adapters/hub-query-helper.ts",
    );
    expect(helperBypassRules).toContain("orca/no-hub-state-sql-bypass");

    const writerExemptRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function ok(db: { prepare: (s: string) => void }): void { db.prepare("SELECT * FROM hub_work_groups"); }\n',
      "apps/server/src/adapters/sqlite-hub-state-writer.ts",
    );
    expect(writerExemptRules).not.toContain("orca/no-hub-state-sql-bypass");
  });
});

describe("ADR 0018 / 0022 内置 ESLint 规则封堵全局 fetch / WebSocket 外发", () => {
  it("真实 eslint 配置用内置规则拦下服务端与 packages 里的全局 fetch / WebSocket，且精准豁免两处合法出口", async () => {
    const directFetch = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(): Promise<unknown> { return fetch("https://example.com"); }\n',
      "apps/server/src/service/question-service.ts",
    );
    expect(directFetch).toContain("no-restricted-globals");

    const pkgFetch = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(): Promise<unknown> { return fetch("https://example.com"); }\n',
      "packages/leak-scan/src/index.ts",
    );
    expect(pkgFetch).toContain("no-restricted-globals");

    const globalThisBypass = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(): unknown { const { fetch: f } = globalThis; return [f, globalThis["WebSocket"], global.fetch]; }\n',
      "apps/server/src/service/question-service.ts",
    );
    expect(globalThisBypass).toContain("no-restricted-properties");

    const hookAllowed = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function ok(): Promise<unknown> { return fetch("http://127.0.0.1:8787/hook"); }\n',
      "apps/server/src/adapters/claude-permission-hook.ts",
    );
    expect(hookAllowed).not.toContain("no-restricted-globals");

    const researchAllowed = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function ok(): Promise<unknown> { return fetch("https://memos.example.com/api"); }\n',
      "apps/server/src/adapters/front-gate/research-http-adapter.ts",
    );
    expect(researchAllowed).not.toContain("no-restricted-globals");

    const propAccessAllowed = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      "export function ok(app: { fetch: (r: Request) => unknown }, req: Request): unknown { return app.fetch(req); }\n",
      "apps/server/src/index.ts",
    );
    expect(propAccessAllowed).not.toContain("no-restricted-globals");
    expect(propAccessAllowed).not.toContain("no-restricted-properties");
  });
});
