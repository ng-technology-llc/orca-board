// #194 验收预写：第 3 条。发到远端机器执行的角色准备脚本（role-staging.ts 生成的）在默认情况下跟改之前逐字一样。
// 期望值是开工前在主干上用同样的调用和替身 herdr 客户端截下的 node -e 脚本原样存下的；不连真机器。
import { RoleInstanceIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import type { HerdrClientPort, RemoteExecParams } from "../../../adapters/herdr-types.ts";
import { stageRoleAssets } from "./role-staging.ts";

const EXPECTED_REMOTE_STAGE_SCRIPT = [
  "const fs = require(\"node:fs\");",
  "const os = require(\"node:os\");",
  "const path = require(\"node:path\");",
  "const chunks = [];",
  "process.stdin.on(\"data\", (c) => chunks.push(c));",
  "process.stdin.once(\"end\", () => {",
  "  const payload = JSON.parse(Buffer.concat(chunks).toString(\"utf8\"));",
  "  const root = path.join(os.homedir(), \".local\", \"state\", \"orca-board\", \"roles\");",
  "  fs.mkdirSync(root, { recursive: true, mode: 0o700 });",
  "  const dir = path.join(root, payload.slug);",
  "  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });",
  "  fs.chmodSync(dir, 0o700);",
  "  for (const f of payload.files) {",
  "    const full = path.join(dir, f.relativePath);",
  "    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });",
  "    fs.writeFileSync(full, f.content, { encoding: \"utf8\", mode: f.mode });",
  "    fs.chmodSync(full, f.mode);",
  "  }",
  "  process.stdout.write(JSON.stringify({ dir, nodeExec: process.execPath }));",
  "});",
].join("\n");

function createRecordingHerdrClient(calls: RemoteExecParams[]): HerdrClientPort {
  const initOutput = JSON.stringify({ dir: "/orca-acceptance/ai-home/roles/x", nodeExec: "/usr/bin/node" });
  return {
    start: () => Promise.resolve(),
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.reject(new Error("unused")),
    listMachines: () => Promise.reject(new Error("unused")),
    execOnMachine: (params) => {
      calls.push(params);
      return Promise.resolve({
        code: 0,
        stdout: Buffer.from(initOutput, "utf8").toString("base64"),
        stderr: "",
        truncated: false,
        timed_out: false,
        ms: 1,
      });
    },
  };
}

for (const provider of ["claude_code", "agy"] as const) {
  it(`第 3 条（主干已绿，防回退）：在远端机器准备 ${provider} 角色时发过去执行的脚本跟改之前逐字一样`, async () => {
    const calls: RemoteExecParams[] = [];
    await stageRoleAssets({
      roleInstanceId: RoleInstanceIdSchema.parse("rol:0194b8c2a1f0"),
      role: "worker",
      provider,
      model: "acceptance-model",
      effort: undefined,
      launchCommand: [provider === "agy" ? "agy" : "claude"],
      accountSlot: null,
      cwd: "/orca-acceptance/ai-home/repo",
      location: "remote",
      machineName: "ai-box",
      machineCode: "m2",
      localBaseDir: "/orca-acceptance/unused-local-base",
      backendUrl: "http://127.0.0.1:47821/api",
      roleToken: "t".repeat(43),
      hookToken: null,
      herdrClient: createRecordingHerdrClient(calls),
      remoteExecTimeoutSeconds: 10,
    });
    expect(calls.map((call) => call.argv)).toEqual([
      ["node", "-e", EXPECTED_REMOTE_STAGE_SCRIPT],
      ["node", "-e", EXPECTED_REMOTE_STAGE_SCRIPT],
    ]);
  });
}
