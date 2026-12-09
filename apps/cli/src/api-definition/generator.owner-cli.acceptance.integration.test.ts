// #258 C①：清单里放一个只许交办人调、exposeToOwnerCli: true 的夹具接口，
// 生成出 orca 子命令，用交办人凭证调得通；用角色凭证（ORCA_TOKEN）调，后台拒（401 或 403）。
// 夹具清单是测试里自己拼的；后台按清单里写的访问规则（access.allowedIdentities）判身份，
// 规则跟真后台的接口鉴权一致（apps 之间不许互相引用，所以不直接引服务端的中间件）。
// 凭证和 ORCA_HOME 全在临时目录，不读本机真凭证。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ProcedureAccessSchema,
  defineProcedure,
  parseJson,
} from "@orca-board/contract";
import { OpenAPIHandler } from "@orpc/openapi/node";
import { ORPCError, implement } from "@orpc/server";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createDefaultCliDeps, runOrcaCli } from "../runner.ts";
import { CLI_EXIT_CODES } from "../shared/exit-codes.ts";
import {
  TEST_OWNER_TOKEN,
  TEST_ROLE_TOKEN,
  startOpenApiHttpServer,
  type FakeBackendContext,
  type FakeBackendHandle,
} from "../testing/fake-backend.integration-helper.ts";

const OwnerApproveOutputSchema = z.strictObject({
  ok: z.boolean(),
  approvedIssue: z.number().int(),
});
const ErrEnvelopeSchema = z.object({ error: z.object({ code: z.string() }) });

const fixtureContract = {
  fixtureReview: {
    approveMerge: defineProcedure({
      method: "POST",
      path: "/fixture-review/approve-merge",
      summary: "Approve a merge (owner only)",
      description: "Fixture owner-only procedure exposed to the owner CLI",
      tags: ["fixture"],
      access: { auth: "bearer", allowedIdentities: ["owner"] },
      cli: { exposeToAiCli: false, exposeToOwnerCli: true },
    })
      .input(z.strictObject({ issueNumber: z.number().int().min(1) }))
      .output(OwnerApproveOutputSchema),
    listNotes: defineProcedure({
      method: "POST",
      path: "/fixture-review/list-notes",
      summary: "List notes (owner and role)",
      description: "Fixture AI-callable procedure",
      tags: ["fixture"],
      access: { auth: "bearer", allowedIdentities: ["owner", "role"] },
      cli: { exposeToAiCli: true },
    })
      .input(z.strictObject({ limit: z.number().int().min(1).optional() }))
      .output(z.strictObject({ ok: z.boolean() })),
    hiddenAdmin: defineProcedure({
      method: "POST",
      path: "/fixture-review/hidden-admin",
      summary: "Hidden admin action",
      description: "Fixture owner-only procedure exposed to no CLI",
      tags: ["fixture"],
      access: { auth: "bearer", allowedIdentities: ["owner"] },
      cli: { exposeToAiCli: false },
    }).output(z.strictObject({ ok: z.boolean() })),
  },
} as const;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function identityKindFromAuthHeader(header: string | undefined): "owner" | "role" | null {
  if (header === `Bearer ${TEST_OWNER_TOKEN}`) return "owner";
  if (header === `Bearer ${TEST_ROLE_TOKEN}`) return "role";
  return null;
}

async function startFixtureBackend(): Promise<FakeBackendHandle> {
  const guarded = implement(fixtureContract)
    .$context<FakeBackendContext>()
    .use(({ context, next, path, procedure }) => {
      const meta: object = procedure["~orpc"].meta;
      const access = ProcedureAccessSchema.parse(Reflect.get(meta, "access"));
      const identity = identityKindFromAuthHeader(context.authHeader);
      if (identity === null) {
        throw new ORPCError("UNAUTHORIZED", {
          status: 401,
          data: { params: {}, retryable: false, aiHint: "check_credentials" },
        });
      }
      if (access.auth !== "bearer" || !access.allowedIdentities.includes(identity)) {
        throw new ORPCError("FORBIDDEN", {
          status: 403,
          data: {
            params: { identity, procedure: path.join(".") },
            retryable: false,
            aiHint: "request_owner_action",
          },
        });
      }
      return next();
    });
  const router = guarded.router({
    fixtureReview: {
      approveMerge: guarded.fixtureReview.approveMerge.handler(({ input }) => ({
        ok: true,
        approvedIssue: input.issueNumber,
      })),
      listNotes: guarded.fixtureReview.listNotes.handler(() => ({ ok: true })),
      hiddenAdmin: guarded.fixtureReview.hiddenAdmin.handler(() => ({ ok: true })),
    },
  });
  const backend = await startOpenApiHttpServer(new OpenAPIHandler(router));
  cleanups.push(() => backend.close());
  return backend;
}

async function makeOrcaHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "orca-owner-cli-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "config"), { recursive: true });
  await writeFile(
    join(dir, "config", "owner-credential.json"),
    `${JSON.stringify({ token: TEST_OWNER_TOKEN })}\n`,
    "utf8",
  );
  return dir;
}

async function runCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  orcaHome: string,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const exitCode = await runOrcaCli(
    argv,
    createDefaultCliDeps({
      env,
      homeDir: orcaHome,
      realHomeDir: orcaHome,
      router: fixtureContract,
      writeStdout: (t) => {
        out.push(t);
      },
      writeStderr: (t) => {
        err.push(t);
      },
    }),
  );
  return { exitCode, stdout: out.join(""), stderr: err.join("") };
}

it("#258 C① exposeToOwnerCli 的接口生成子命令，交办人凭证调得通", async () => {
  const orcaHome = await makeOrcaHome();
  const backend = await startFixtureBackend();
  const res = await runCli(
    ["fixture-review", "approve-merge", "--issue-number", "5"],
    { ORCA_HOME: orcaHome, ORCA_URL: backend.baseUrl },
    orcaHome,
  );
  expect(res.stderr).toBe("");
  expect(res.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(res.stdout, OwnerApproveOutputSchema)).toEqual({ ok: true, approvedIssue: 5 });
  expect(backend.requests).toHaveLength(1);
  expect(backend.requests[0]?.authorization).toBe(`Bearer ${TEST_OWNER_TOKEN}`);
});

it("#258 C① 同一个子命令用角色凭证（ORCA_TOKEN）调，后台拒（401 或 403）", async () => {
  const orcaHome = await makeOrcaHome();
  const backend = await startFixtureBackend();
  const res = await runCli(
    ["fixture-review", "approve-merge", "--issue-number", "5"],
    { ORCA_HOME: orcaHome, ORCA_URL: backend.baseUrl, ORCA_TOKEN: TEST_ROLE_TOKEN },
    orcaHome,
  );
  expect(res.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(["UNAUTHORIZED", "FORBIDDEN"]).toContain(parseJson(res.stderr, ErrEnvelopeSchema).error.code);
  expect(res.stdout).toBe("");
  // 是后台拒的：请求确实带着角色凭证到了后台
  expect(backend.requests.map((r) => r.authorization)).toEqual([`Bearer ${TEST_ROLE_TOKEN}`]);
});

it("#258 C① 子命令出现在帮助里并有自己的 --help；AI 命令照旧；没打开任何命令暴露的接口仍然生不出子命令", async () => {
  const orcaHome = await makeOrcaHome();
  const backend = await startFixtureBackend();
  const env = { ORCA_HOME: orcaHome };
  const root = await runCli(["--help"], env, orcaHome);
  expect(root.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(root.stdout).toContain("fixture-review approve-merge");
  expect(root.stdout).toContain("fixture-review list-notes");
  expect(root.stdout).not.toContain("hidden-admin");

  const help = await runCli(["fixture-review", "approve-merge", "--help"], env, orcaHome);
  expect(help.exitCode).toBe(CLI_EXIT_CODES.OK);
  expect(help.stdout).toContain("--issue-number <integer>");

  const hidden = await runCli(["fixture-review", "hidden-admin"], env, orcaHome);
  expect(hidden.exitCode).toBe(CLI_EXIT_CODES.USAGE);

  const aiRun = await runCli(
    ["fixture-review", "list-notes"],
    { ...env, ORCA_URL: backend.baseUrl, ORCA_TOKEN: TEST_ROLE_TOKEN },
    orcaHome,
  );
  expect(aiRun.exitCode).toBe(CLI_EXIT_CODES.OK);
});
