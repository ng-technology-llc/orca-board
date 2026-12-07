#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultCliDeps, runOrcaCli } from "./runner.ts";

function isDirectInvocation(): boolean {
  const entryArg = process.argv[1];
  if (entryArg === undefined) {
    return false;
  }
  const modulePath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(resolve(entryArg)) === realpathSync(modulePath);
  } catch (err: unknown) {
    if (err instanceof Error) {
      return resolve(entryArg) === modulePath;
    }
    throw err;
  }
}

if (isDirectInvocation()) {
  const exitCode = await runOrcaCli(
    process.argv.slice(2),
    createDefaultCliDeps(),
  );
  process.exitCode = exitCode;
}
