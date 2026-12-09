import { noHubTimerDispatchRule } from "./no-hub-timer-dispatch.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-hub-timer-dispatch", noHubTimerDispatchRule, {
  valid: [
    {
      filename: "apps/server/src/service/staged-image-store.ts",
      code: "const t = setInterval(() => { void 0; }, 1000); clearInterval(t);",
    },
    {
      filename: "apps/server/src/service/hub/hub-types.ts",
      code: "export function later(cb: () => void): void { setTimeout(cb, 10); }",
    },
    {
      filename: "apps/server/src/service/hub/hub-types.ts",
      code: 'import { setTimeout as delay } from "node:timers/promises"; export const d = delay;',
    },
    {
      filename: "apps/server/src/service/owner-send-service.ts",
      code: 'import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts"; export function ok(d: HerdrDispatchPort): unknown { return d; }',
    },
    {
      filename: "apps/server/src/service/hub/runtime/index.ts",
      code: 'import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts"; export interface Caps { readonly herdrDispatch: HerdrDispatchPort; }',
    },
    {
      filename: "apps/server/src/service/owner-send-service.ts",
      code: 'import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts"; export const cfg = { setTimeout: 1000, setInterval: 2000 }; export type D = HerdrDispatchPort;',
    },
  ],
  invalid: [
    {
      filename: "apps/server/src/service/owner-send-service.ts",
      code: 'import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts"; setTimeout(() => {}, 10); export type D = HerdrDispatchPort;',
      errors: [{ messageId: "noTimerWithDispatch" }],
    },
    {
      filename: "apps/server/src/service/owner-send-service.ts",
      code: 'import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts"; globalThis["setImmediate"](() => {}); export type D = HerdrDispatchPort;',
      errors: [{ messageId: "noTimerWithDispatch" }],
    },
    {
      filename: "apps/server/src/service/owner-send-service.ts",
      code: 'import { setTimeout } from "node:timers/promises"; import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts"; export type D = HerdrDispatchPort; export const s = setTimeout;',
      errors: [
        { messageId: "noTimerWithDispatch" },
        { messageId: "noTimerWithDispatch" },
      ],
    },
    {
      filename: "apps/server/src/service/owner-send-service.ts",
      code: 'const { setTimeout: delay } = globalThis; export async function f() { delay(() => {}, 1); return import("../adapters/herdr-dispatch.ts"); }',
      errors: [{ messageId: "noTimerWithDispatch" }],
    },
    {
      filename: "apps/server/src/adapters/herdr-dispatch.ts",
      code: "setTimeout(() => {}, 50);",
      errors: [{ messageId: "noTimerWithDispatch" }],
    },
    {
      filename: "apps/server/src/service/hub/runtime/role-launcher.ts",
      code: "const fn = setTimeout; fn(() => {}, 50);",
      errors: [{ messageId: "noTimerWithDispatch" }],
    },
    {
      filename: "apps/server/src/service/hub/hub-service.ts",
      code: "setInterval(() => {}, 1000);",
      errors: [{ messageId: "noSetIntervalInHub" }],
    },
    {
      filename: "apps/server/src/service/hub/hub-reconciler.ts",
      code: 'globalThis["setInterval"](() => {}, 1000);',
      errors: [{ messageId: "noSetIntervalInHub" }],
    },
    {
      filename: "apps/server/src/service/hub/hub-executor.ts",
      code: 'import { setInterval as every } from "node:timers/promises"; export const s = every;',
      errors: [{ messageId: "noSetIntervalInHub" }],
    },
    {
      filename: "apps/server/src/service/hub/hub-service.ts",
      code: "const { setInterval: tick } = globalThis; tick(() => {}, 100);",
      errors: [{ messageId: "noSetIntervalInHub" }],
    },
    {
      filename: "apps/server/src/service/hub/hub-service.ts",
      code: 'import * as timers from "node:timers"; const every = timers.setInterval; every(() => {}, 1000);',
      errors: [
        { messageId: "noSetIntervalInHub" },
        { messageId: "noSetIntervalInHub" },
      ],
    },
    {
      filename: "apps/server/src/service/hub/hub-service.ts",
      code: 'import timers from "node:timers"; const { setInterval: every } = timers; every(() => {}, 1000);',
      errors: [
        { messageId: "noSetIntervalInHub" },
        { messageId: "noSetIntervalInHub" },
      ],
    },
  ],
});
