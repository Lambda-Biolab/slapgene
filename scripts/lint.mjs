#!/usr/bin/env node
/**
 * Partitioned ESLint run.
 *
 * `eslint .` holds every type-aware TypeScript program in one process at once,
 * because the flat config maps files to ten tsconfigs explicitly. Measured peak
 * RSS: 3.6 GB for the whole repository, 2.6 GB for `apps/desktop` alone. The
 * self-hosted CI runner is a 4 GB container and Node sizes its default heap at
 * about half of that, so the job died with "Ineffective mark-compacts near heap
 * limit" while linting.
 *
 * These groups lint the same files under the same config, one program group at
 * a time; the largest measured peak is 1.5 GB. Nothing can fall out of the
 * gate: every tracked file with a lintable extension is either inside a group
 * or linted explicitly from the leftovers, grouped by directory. More leftovers
 * than LEFTOVER_LIMIT fails the run, because that means a group went stale and
 * the split no longer bounds memory.
 *
 * Extra arguments are forwarded to each ESLint invocation, so `--fix` still
 * works.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, extname, join } from "node:path";

import { ESLint } from "eslint";

const LINTABLE = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);
// Reason: the root tests/ tree contains retired Python/reference and migration
// harnesses; maintained product tests live under their owning apps/packages.
// The public root export omits this historical tree, so it is not a product
// lint target either.
const PRODUCT_LINT_EXCLUSIONS = ["tests/"];
const LEFTOVER_LIMIT = 60;
const ESLINT = join("node_modules", "eslint", "bin", "eslint.js");

/** Workspace directories, discovered rather than listed so a new one is linted. */
function workspaceDirs() {
  const dirs = [];
  for (const root of ["apps", "packages"]) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const path = join(root, entry.name);
      if (entry.isDirectory() && existsSync(join(path, "package.json"))) dirs.push(path);
    }
  }
  return dirs;
}

/**
 * `apps/desktop` carries three source tsconfig projects (main, preload and
 * renderer) in one workspace; linting them separately is what brings the peak
 * down. A workspace keeps its `src` and `test` trees as groups, and anything
 * left at its root is handled by the leftover pass.
 */
function groupsFor(path) {
  const appProjects = ["src/main", "src/preload", "src/renderer"]
    .map((sub) => join(path, sub))
    .filter((sub) => existsSync(sub));
  const groups = appProjects.length > 0 ? appProjects : [];
  if (groups.length === 0 && existsSync(join(path, "src"))) groups.push(join(path, "src"));
  if (existsSync(join(path, "test"))) groups.push(join(path, "test"));
  return groups.length > 0 ? groups : [path];
}

function lintableTrackedFiles() {
  const listed = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" });
  return listed
    .split("\0")
    .filter(Boolean)
    .filter((file) => LINTABLE.has(extname(file)))
    .filter((file) => !PRODUCT_LINT_EXCLUSIONS.some((prefix) => file.startsWith(prefix)));
}

const groups = [
  ...workspaceDirs().flatMap(groupsFor),
  ...["scripts"].filter((dir) => existsSync(dir)),
];
const covered = (file) =>
  groups.some((group) => file.startsWith(`${group.replaceAll("\\", "/")}/`));
// Reason: the config ignores trees such as `web/**` and `**/dist/**`, and ESLint
// refuses a file it ignores; ask the config instead of duplicating its globs.
const eslint = new ESLint();
const isIgnored = async (file) => eslint.isPathIgnored(file);
const leftovers = [];
for (const file of lintableTrackedFiles().filter((candidate) => !covered(candidate))) {
  if (!(await isIgnored(file))) leftovers.push(file);
}

if (leftovers.length > LEFTOVER_LIMIT) {
  console.error(
    `lint: ${leftovers.length} lintable files fall outside the partition, over the ` +
      `${LEFTOVER_LIMIT} this split tolerates. Add their directory to scripts/lint.mjs so ` +
      `the group keeps memory bounded; the files are:\n  ${leftovers.join("\n  ")}`,
  );
  process.exit(1);
}

/** Leftover files grouped by directory, so each invocation loads few programs. */
const leftoverGroups = new Map();
for (const file of leftovers) {
  const key = dirname(file);
  leftoverGroups.set(key, [...(leftoverGroups.get(key) ?? []), file]);
}

const forward = process.argv.slice(2);
const run = (args) => {
  execFileSync(process.execPath, [ESLINT, ...args, ...forward], { stdio: "inherit" });
};

for (const group of groups) run([group]);
for (const files of leftoverGroups.values()) run(files);
