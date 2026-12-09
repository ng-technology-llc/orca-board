import { noDuplicatedConventionsRule } from "./no-duplicated-conventions.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-duplicated-conventions", noDuplicatedConventionsRule, {
  valid: [
    {
      filename: "packages/host-runtime/src/paths/data-locations.ts",
      code: 'export const P = 47821; export const E = process.env.ORCA_HOME; export const F = "config.toml";',
    },
    {
      filename: "packages/contract/src/shared/identifiers.ts",
      code: 'export const API_PREFIX = "/api";',
    },
    {
      filename: "packages/leak-scan/src/leak-guard/protected-paths.ts",
      code: 'export const CHECK_ADJUSTMENT_LABEL = "check-adjustment";',
    },
    {
      filename: "apps/cli/src/sample.ts",
      code: 'export const x = process.env.ORCA_OTHER; export const y = join(home, ".config", "other-app");',
    },
    {
      filename: "packages/i18n/en/cli.ts",
      code: 'export const msg = "Listen port (default: {port}, env: ORCA_PORT)";',
    },
    {
      filename: "tools/hub-boundary/manifest.ts",
      code: 'export const p = "apps/server/src/api/http-app.ts"; export const u = "https://api.github.com/repos/a/b";',
    },
  ],
  invalid: [
    {
      filename: "apps/cli/src/sample.ts",
      code: "export const a = process.env.ORCA_HOME;",
      errors: [{ messageId: "duplicatedEnvVar" }],
    },
    {
      filename: "apps/cli/src/sample.ts",
      code: 'export const a = process.env["ORCA_PORT"];',
      errors: [{ messageId: "duplicatedEnvVar" }],
    },
    {
      filename: "apps/cli/src/sample.ts",
      code: 'export const a = readNonEmptyEnv(env, "XDG_DATA_HOME");',
      errors: [{ messageId: "duplicatedEnvVar" }],
    },
    {
      filename: "apps/cli/src/sample.ts",
      code: "export const a = { ORCA_HOME: '/tmp/x' };",
      errors: [{ messageId: "duplicatedEnvVar" }],
    },
    {
      filename: "packages/leak-scan/src/sample.ts",
      code: 'export const a = process.env["XDG_STATE_HOME"];',
      errors: [{ messageId: "duplicatedEnvVar" }],
    },
    {
      filename: "packages/host-runtime/src/sample.ts",
      code: 'export const a = "/api";',
      errors: [{ messageId: "duplicatedApiPrefix" }],
    },
    {
      filename: "packages/contract/src/sample.ts",
      code: 'export const a = "check-adjustment";',
      errors: [{ messageId: "duplicatedCheckAdjustmentLabel" }],
    },
    {
      filename: "apps/server/src/sample.ts",
      code: 'export const a = "config.toml"; export const b = "owner-credential.json"; export const c = "gitleaks-private.toml";',
      errors: [
        { messageId: "duplicatedFileName" },
        { messageId: "duplicatedFileName" },
        { messageId: "duplicatedFileName" },
      ],
    },
    {
      filename: "tools/sample.ts",
      code: 'export const a = 47821; export const b = "http://127.0.0.1:47821";',
      errors: [
        { messageId: "duplicatedDefaultPort" },
        { messageId: "duplicatedDefaultPort" },
      ],
    },
    {
      filename: "apps/cli/src/sample.ts",
      code: 'export const a = "$HOME/.config/orca-board"; export const b = `${home}/.local/share/orca-board`; export const c = join(home, ".local", "state", "orca-board");',
      errors: [
        { messageId: "duplicatedAppDir" },
        { messageId: "duplicatedAppDir" },
        { messageId: "duplicatedAppDir" },
      ],
    },
    {
      filename: "apps/server/src/sample.ts",
      code: 'export const a = "/api/events"; export const b = `${base}/api/agents`;',
      errors: [
        { messageId: "duplicatedApiPrefix" },
        { messageId: "duplicatedApiPrefix" },
      ],
    },
    {
      filename: "tools/ci-guards/sample.ts",
      code: 'type M = "normal" | "check-adjustment"; export const x: M = "check-adjustment";',
      errors: [
        { messageId: "duplicatedCheckAdjustmentLabel" },
        { messageId: "duplicatedCheckAdjustmentLabel" },
      ],
    },
    {
      filename: "apps/cli/src/packages/host-runtime/sample.ts",
      code: 'export const a = process.env["ORCA_HOME"];',
      errors: [{ messageId: "duplicatedEnvVar" }],
    },
    {
      filename: "tools/packages/contract/sample.ts",
      code: 'export const a = "/api";',
      errors: [{ messageId: "duplicatedApiPrefix" }],
    },
    {
      filename: "apps/server/src/packages/leak-scan/sample.ts",
      code: 'export const a = "check-adjustment";',
      errors: [{ messageId: "duplicatedCheckAdjustmentLabel" }],
    },
  ],
});
