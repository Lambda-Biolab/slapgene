#!/usr/bin/env node
// Changed-file coverage gate for the TypeScript workspaces.
//
// The per-package floors in the vitest configs stop overall coverage dropping,
// but a floor set at today's number lets new code land half-tested as long as
// old code compensates. Python answers this with `make validate-branch`, which
// requires 80% branch coverage on each changed source file. This is the same
// gate for TypeScript.
//
// Scope: the engine packages, where unit tests are the primary layer (core,
// formats, science). It is deliberately not applied to `ove-adapter` or
// `apps/desktop/src/renderer`: those surfaces are exercised by the Electron
// suite, unit coverage there is near zero by design, and a unit-coverage gate
// would block legitimate code. Their gate is `npm run desktop:e2e`.
//
// Freshness: a summary older than the newest changed source file predates the
// current change and proves nothing about it, so the gate refuses it with a
// rerun instruction instead of reading stale numbers. A missing summary is
// also an error. Both refusals exit 2; a coverage failure exits 1.
//
// Usage (from the repo root, after a coverage run):
//   node scripts/coverage/changed-files.mjs --package packages/science --base origin/main
//
// Reads `<package>/coverage/coverage-summary.json` (reporter json-summary),
// lists source files changed against the base, and fails when any of them is
// below the threshold or has no coverage entry at all.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const THRESHOLD = 80;

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined) {
    throw new Error(`--${name} needs a value`);
  }
  return value;
}

/**
 * Compare a coverage summary's mtime against the newest changed source file.
 *
 * Pure over mtimes so it is testable without a repository: the caller resolves
 * paths, this only compares. A summary written at the same instant as the
 * source (mtime equal) is fresh; only a strictly older summary is stale.
 *
 * @param {string} summaryPath path of the coverage-summary.json being judged
 * @param {string[]} sourceFiles resolved paths of changed source files
 * @returns {{ stale: boolean, summaryMtime: number, newestMtime: number,
 *             newestFile: string | null }}
 */
export function staleness(summaryPath, sourceFiles) {
  const summaryMtime = statSync(summaryPath).mtimeMs;
  let newestMtime = 0;
  let newestFile = null;
  for (const file of sourceFiles) {
    if (!existsSync(file)) continue;
    const mtime = statSync(file).mtimeMs;
    if (mtime > newestMtime) {
      newestMtime = mtime;
      newestFile = file;
    }
  }
  return {
    stale: newestFile !== null && summaryMtime < newestMtime,
    summaryMtime,
    newestMtime,
    newestFile,
  };
}

function changedSources(packageDir, base) {
  try {
    return execFileSync(
      "git",
      ["diff", "--name-only", "--diff-filter=ACMR", `${base}...HEAD`, "--", `${packageDir}/src`],
      { encoding: "utf8" },
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.endsWith(".ts") || line.endsWith(".tsx"))
      .filter((line) => !line.includes(".d.ts") && !line.endsWith(".test.ts") && !line.endsWith(".test.tsx"));
  } catch (error) {
    console.error(`changed-files: git diff failed: ${String(error)}`);
    return null;
  }
}

/** Load the first readable summary from the candidate paths, or null. */
function loadSummary(candidates) {
  for (const candidate of candidates) {
    try {
      return { summary: JSON.parse(readFileSync(candidate, "utf8")), summaryPath: candidate };
    } catch {
      continue;
    }
  }
  return null;
}

/** Changed sources whose line coverage entry is missing or below the threshold. */
function belowThreshold(summary, changed) {
  const failures = [];
  for (const relative of changed) {
    const absolute = path.resolve(relative);
    const entry = summary[absolute];
    if (entry === undefined) {
      failures.push(`${relative}: no coverage entry (not loaded by any test)`);
      continue;
    }
    const lines = entry.lines?.pct;
    if (typeof lines !== "number" || lines < THRESHOLD) {
      failures.push(`${relative}: ${String(lines)}% lines, needs ${String(THRESHOLD)}%`);
    }
  }
  return failures;
}

function main() {
  const packageDir = arg("package");
  const base = arg("base", "origin/main");
  // A package whose vitest config sets `root` to the repository root (science
  // does, because its tests live under tests/rewrite) writes its report there.
  const candidates = [
    path.join(packageDir, "coverage", "coverage-summary.json"),
    path.join("coverage", "coverage-summary.json"),
  ];

  const loaded = loadSummary(candidates);
  if (loaded === null) {
    console.error(
      `changed-files: no coverage summary in ${candidates.join(" or ")}\n` +
        `  run: npm run test:coverage -w ${packageDir}`,
    );
    return 2;
  }

  const changed = changedSources(packageDir, base);
  if (changed === null) return 2;

  if (changed.length === 0) {
    console.log(`changed-files: no TypeScript sources changed in ${packageDir}, skipping`);
    return 0;
  }

  const freshness = staleness(loaded.summaryPath, changed.map((relative) => path.resolve(relative)));
  if (freshness.stale) {
    console.error(
      `changed-files: coverage summary ${loaded.summaryPath} is older than ` +
        `${freshness.newestFile} — the summary predates the current change ` +
        `and proves nothing about it.\n` +
        `  rerun coverage: npm run test:coverage -w ${packageDir}`,
    );
    return 2;
  }

  const failures = belowThreshold(loaded.summary, changed);
  if (failures.length > 0) {
    console.error(`changed-files: ${String(failures.length)} file(s) below ${String(THRESHOLD)}%:`);
    for (const failure of failures) console.error(`  ${failure}`);
    console.error(
      "Add a behavioural test for the changed code, or state why the file cannot be tested.",
    );
    return 1;
  }

  console.log(
    `changed-files: ${String(changed.length)} changed source file(s) at or above ${String(THRESHOLD)}% lines`,
  );
  return 0;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}