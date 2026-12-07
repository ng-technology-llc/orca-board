#!/usr/bin/env node
import {
  createDefaultPracticeCliDeps,
  runPracticeCli,
} from "./practice/cli.ts";

const exitCode = await runPracticeCli(
  process.argv.slice(2),
  createDefaultPracticeCliDeps(),
);
process.exitCode = exitCode;
