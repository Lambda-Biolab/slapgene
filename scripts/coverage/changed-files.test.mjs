// Tests for the changed-file coverage gate, including the two mandatory
// negative cases: a missing coverage summary fails, and a summary older than
// the newest changed source file fails with a rerun instruction. The CLI is
// spawned in a throwaway git repository so the diff resolution and the mtime
// comparison run for real.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { staleness } from "./changed-files.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "changed-files.mjs");
const PACKAGE = "packages/science";
const SOURCE = `${PACKAGE}/src/changed.ts`;

const tempDirs = [];
function track(dir) {
  tempDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function git(dir, ...args) {
  const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(dir, file, content) {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
}

/**
 * A repo whose HEAD changed one TypeScript source against its base commit,
 * plus a coverage summary for that package at `linesPct`. Returns the repo,
 * the base SHA, and the resolved summary path.
 */
function repoWith(linesPct) {
  const dir = track(mkdtempSync(path.join(os.tmpdir(), "changed-files-")));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "commit.gpgsign", "false");
  write(dir, "README.md", "# fixture\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "base");
  const base = git(dir, "rev-parse", "HEAD");
  write(dir, SOURCE, "export const changed = 1;\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-m", "change");
  const summary = { [path.resolve(dir, SOURCE)]: { lines: { pct: linesPct } } };
  const summaryPath = write(
    dir,
    path.join(PACKAGE, "coverage", "coverage-summary.json"),
    JSON.stringify(summary),
  );
  return { dir, base, summaryPath };
}

const BASE_ARGS = ["--package", PACKAGE];

function run(dir, base) {
  return spawnSync(process.execPath, [SCRIPT, ...BASE_ARGS, "--base", base], {
    cwd: dir,
    encoding: "utf8",
  });
}

test("missing coverage summary fails with a rerun instruction", () => {
  const dir = track(mkdtempSync(path.join(os.tmpdir(), "changed-files-")));
  const result = run(dir, "main");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /no coverage summary/);
  assert.match(result.stderr, new RegExp(`test:coverage -w ${PACKAGE.replace("/", "\\/")}`));
});

test("stale summary (older than the newest changed source) fails", () => {
  const { dir, base, summaryPath } = repoWith(95);
  // Push the summary an hour into the past: the source file was checked out
  // after it, so the summary predates the change it is supposed to prove.
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(summaryPath, old, old);
  const result = run(dir, base);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /older than/);
  assert.match(result.stderr, /rerun coverage/);
});

test("fresh summary at or above the threshold passes", () => {
  const { dir, base, summaryPath } = repoWith(95);
  // Source files predate the summary: fresh, and above 80% lines.
  const older = new Date(Date.now() - 2000);
  utimesSync(path.join(dir, SOURCE), older, older);
  utimesSync(summaryPath, new Date(), new Date());
  const result = run(dir, base);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /at or above 80% lines/);
});

test("summary below the threshold still fails (existing behaviour)", () => {
  const { dir, base, summaryPath } = repoWith(42);
  const older = new Date(Date.now() - 2000);
  utimesSync(path.join(dir, SOURCE), older, older);
  utimesSync(summaryPath, new Date(), new Date());
  const result = run(dir, base);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /42% lines, needs 80%/);
});

test("staleness: equal mtimes are fresh, strictly older is stale", () => {
  const dir = track(mkdtempSync(path.join(os.tmpdir(), "changed-files-")));
  const summary = path.join(dir, "coverage-summary.json");
  const source = path.join(dir, "source.ts");
  writeFileSync(summary, "{}");
  writeFileSync(source, "export const x = 1;\n");
  const t = new Date("2026-01-01T00:00:00Z");
  utimesSync(source, t, t);
  utimesSync(summary, t, t);
  assert.equal(staleness(summary, [source]).stale, false, "equal mtimes are fresh");
  const later = new Date("2026-01-01T00:00:01Z");
  utimesSync(summary, later, later);
  assert.equal(staleness(summary, [source]).stale, false, "summary after source is fresh");
  const earlier = new Date("2025-12-31T00:00:00Z");
  utimesSync(summary, earlier, earlier);
  const result = staleness(summary, [source]);
  assert.equal(result.stale, true);
  assert.equal(result.newestFile, source);
});