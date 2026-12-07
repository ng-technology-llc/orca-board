import { CONTRACT_VERSION, parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  buildRegisterPayloadFromHookInput,
  runPermissionHook,
  type HookCredentialConfig,
  type HookRuntimeDeps,
} from "./claude-permission-hook.ts";

const BASE_CONFIG: HookCredentialConfig = {
  token: "orca_hook_test_token_0123456789abcdef0123456789",
  backendUrl: "http://127.0.0.1:47821/api",
  contractVersion: CONTRACT_VERSION,
  isWorkerRole: false,
  waitWindowSeconds: 25,
  disconnectGraceMs: 2_000,
  retryDelayMs: 500,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

it("builds approval and multi-question AskUserQuestion payloads from Claude PermissionRequest stdin", () => {
  const approval = buildRegisterPayloadFromHookInput(
    {
      tool_name: "Bash",
      tool_input: { command: "git status", description: "Check git status" },
      permission_suggestions: [
        {
          type: "addRules",
          rules: [{ toolName: "Bash", ruleContent: "git status" }],
          behavior: "allow",
          destination: "localSettings",
        },
        { type: "setMode", mode: "acceptEdits", destination: "session" },
      ],
    },
    true,
  );
  expect(approval).toMatchObject({
    source: "hook",
    kind: "approval",
    isWorkerRole: true,
    approval: {
      toolName: "Bash",
      command: "git status",
      summary: "Check git status",
    },
  });

  const ask = buildRegisterPayloadFromHookInput(
    {
      tool_name: "AskUserQuestion",
      tool_input: {
        questions: [
          {
            question: "Pick a color?",
            header: "Color",
            multiSelect: false,
            options: [{ label: "Blue", description: "Cool" }],
          },
          {
            question: "Pick toppings?",
            header: "Toppings",
            multiSelect: true,
            options: [{ label: "Cheese" }, { label: "Olives" }],
          },
        ],
      },
    },
    false,
  );
  expect(ask).toMatchObject({
    source: "hook",
    kind: "ask_user",
    askUser: {
      items: [
        { question: "Pick a color?", multiSelect: false },
        { question: "Pick toppings?", multiSelect: true },
      ],
    },
  });
});

it("reconnects with the same questionId across pending windows and transient network failures, then outputs hook decision", async () => {
  const calls: string[] = [];
  let waitAttempt = 0;
  let nowMs = 1_000;
  const stdout: string[] = [];
  const deps: HookRuntimeDeps = {
    readStdin: () =>
      Promise.resolve(JSON.stringify({ tool_name: "Bash", tool_input: { command: "echo hi" } })),
    readConfig: () => Promise.resolve(BASE_CONFIG),
    writeStdout: (t) => { stdout.push(t); },
    fetchImpl: (url) => {
      calls.push(url);
      if (url.endsWith("/questions")) {
        return Promise.resolve(jsonResponse({ question: { id: "q:0194b8c2a1f04e7b" }, deduplicated: false }));
      }
      waitAttempt += 1;
      if (waitAttempt === 1) {
        return Promise.resolve(jsonResponse({ status: "pending", questionId: "q:0194b8c2a1f04e7b", serverTime: "2026-12-07T06:00:00.000Z" }));
      }
      if (waitAttempt === 2) {
        return Promise.reject(new TypeError("fetch failed"));
      }
      return Promise.resolve(
        jsonResponse({
          status: "answered",
          questionId: "q:0194b8c2a1f04e7b",
          serverTime: "2026-12-07T06:00:30.000Z",
          claudeHookOutput: {
            hookSpecificOutput: {
              hookEventName: "PermissionRequest",
              decision: { behavior: "deny", message: "Denied on board" },
            },
          },
        }),
      );
    },
    sleep: (ms) => { nowMs += ms; return Promise.resolve(); },
    now: () => nowMs,
    makeRequestId: () => "req:attempt-1",
    signal: new AbortController().signal,
  };

  await runPermissionHook(deps);
  expect(calls).toEqual([
    "http://127.0.0.1:47821/api/questions",
    "http://127.0.0.1:47821/api/questions/q%3A0194b8c2a1f04e7b/wait",
    "http://127.0.0.1:47821/api/questions/q%3A0194b8c2a1f04e7b/wait",
    "http://127.0.0.1:47821/api/questions/q%3A0194b8c2a1f04e7b/wait",
  ]);
  const out = parseJson(stdout.join(""), z.object({ hookSpecificOutput: z.object({ decision: z.object({ behavior: z.string() }) }) }));
  expect(out.hookSpecificOutput.decision.behavior).toBe("deny");
});

it("re-registers with original payload when backend restarts and returns 404", async () => {
  let regCount = 0;
  let waitedOld = false;
  const stdout: string[] = [];
  const deps: HookRuntimeDeps = {
    readStdin: () => Promise.resolve(JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } })),
    readConfig: () => Promise.resolve(BASE_CONFIG),
    writeStdout: (t) => { stdout.push(t); },
    fetchImpl: (url) => {
      if (url.endsWith("/questions")) {
        regCount += 1;
        const id = regCount === 1 ? "q:old_question_0001" : "q:new_question_0002";
        return Promise.resolve(jsonResponse({ question: { id }, deduplicated: false }));
      }
      if (url.includes("old_question_0001")) {
        waitedOld = true;
        return Promise.resolve(jsonResponse({ code: "QUESTION_NOT_FOUND" }, 404));
      }
      return Promise.resolve(
        jsonResponse({
          status: "answered",
          questionId: "q:new_question_0002",
          serverTime: "2026-12-07T06:00:30.000Z",
          claudeHookOutput: {
            hookSpecificOutput: {
              hookEventName: "PermissionRequest",
              decision: { behavior: "allow" },
            },
          },
        }),
      );
    },
    sleep: () => Promise.resolve(),
    now: () => 1_000,
    makeRequestId: () => `req:attempt-${String(regCount + 1)}`,
    signal: new AbortController().signal,
  };

  await runPermissionHook(deps);
  expect(waitedOld).toBe(true);
  expect(regCount).toBe(2);
  expect(stdout.join("")).toContain('"behavior":"allow"');
});

it("cancels on SIGTERM abort and falls back to empty stdout on disconnect grace expiry or auth failure", async () => {
  const ac = new AbortController();
  const cancelUrls: string[] = [];
  const stdoutTerm: string[] = [];
  await runPermissionHook({
    readStdin: () => Promise.resolve(JSON.stringify({ tool_name: "Edit", tool_input: { file_path: "a.ts" } })),
    readConfig: () => Promise.resolve(BASE_CONFIG),
    writeStdout: (t) => { stdoutTerm.push(t); },
    fetchImpl: (url) => {
      if (url.endsWith("/questions")) {
        return Promise.resolve(jsonResponse({ question: { id: "q:sigterm_target_01" }, deduplicated: false }));
      }
      if (url.endsWith("/wait")) {
        ac.abort();
        return Promise.reject(new Error("aborted"));
      }
      cancelUrls.push(url);
      return Promise.resolve(jsonResponse({ questionId: "q:sigterm_target_01", cancelled: true, status: "cancelled" }));
    },
    sleep: () => Promise.resolve(),
    now: () => 1_000,
    makeRequestId: () => "req:sigterm",
    signal: ac.signal,
  });
  expect(cancelUrls).toEqual(["http://127.0.0.1:47821/api/questions/q%3Asigterm_target_01/cancel"]);
  expect(stdoutTerm.join("")).toBe("");

  let nowMs = 0;
  const stdoutGrace: string[] = [];
  await runPermissionHook({
    readStdin: () => Promise.resolve(JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm -rf /tmp/x" } })),
    readConfig: () => Promise.resolve(BASE_CONFIG),
    writeStdout: (t) => { stdoutGrace.push(t); },
    fetchImpl: () => Promise.reject(new TypeError("fetch failed")),
    sleep: (ms) => { nowMs += ms; return Promise.resolve(); },
    now: () => nowMs,
    makeRequestId: () => "req:grace",
    signal: new AbortController().signal,
  });
  expect(stdoutGrace.join("")).toBe("");
});
