// Tests for the dead-export gate. `analyse` is exercised against a temporary
// fixture tree shaped like the real workspaces (packages/<name>/src plus a
// packages/<name>/test directory), the added-line parser against synthetic
// `git diff --unified=0` text, and the changed-file CLI contract by spawning the
// script in a throwaway git repository.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { analyse, isAdded, newFindings, parseAddedLines } from "./dead-exports.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "dead-exports.mjs");

// One package that carries every shape the classification has to get right:
// a dead value and a dead type, a symbol reached through `export *`, a symbol
// reached through `export { a as b } from`, an export used only by a test, a
// namespace import, a same-named local symbol in another file, and a default
// export both with and without a consumer.
const FIXTURE = {
  "packages/alpha/package.json": JSON.stringify({ name: "@opengene/alpha" }),
  "packages/alpha/src/index.ts": [
    'export * from "./barrel.js";',
    'export * from "./dead.js";',
    'export * from "./test-only.js";',
    'export * from "./ns.js";',
    'export * from "./shadow.js";',
    'export * from "./default-dead.js";',
    'export * from "./default-used.js";',
  ].join("\n"),
  "packages/alpha/src/barrel.ts": [
    'export * from "./through-star.js";',
    'export { viaAlias as renamed } from "./through-named.js";',
  ].join("\n"),
  "packages/alpha/src/through-star.ts": "export const throughStar = 1;",
  "packages/alpha/src/through-named.ts": "export const viaAlias = 2;",
  "packages/alpha/src/dead.ts": [
    "export const orphan = 3;",
    "export interface OrphanType {",
    "  readonly id: string;",
    "}",
  ].join("\n"),
  "packages/alpha/src/test-only.ts": "export const onlyInTests = 4;",
  "packages/alpha/src/ns.ts": ["export const nsOne = 5;", "export const nsTwo = 6;"].join("\n"),
  "packages/alpha/src/shadow.ts": "export const shadowed = 7;",
  "packages/alpha/src/shadow-user.ts": ["const shadowed = 42;", "void shadowed;"].join("\n"),
  "packages/alpha/src/default-dead.ts": [
    "export default function unusedDefault(): number {",
    "  return 8;",
    "}",
  ].join("\n"),
  "packages/alpha/src/default-used.ts": [
    "export default function usedDefault(): number {",
    "  return 9;",
    "}",
  ].join("\n"),
  "packages/alpha/src/consumer.ts": [
    'import { renamed, throughStar } from "@opengene/alpha";',
    'import usedDefault from "./default-used.js";',
    'import * as ns from "./ns.js";',
    "",
    "void renamed;",
    "void throughStar;",
    "void usedDefault;",
    "void ns;",
  ].join("\n"),
  "packages/alpha/test/only.test.ts": [
    'import { onlyInTests } from "../src/test-only.js";',
    "",
    "void onlyInTests;",
  ].join("\n"),
};

// A package for the changed-file CLI test: one export the test imports, so a
// second, newly added export of the same shape is `test-only` inside the diff.
const GIT_FIXTURE = {
  "packages/gamma/package.json": JSON.stringify({ name: "@opengene/gamma" }),
  "packages/gamma/src/index.ts": 'export * from "./tested.js";',
  "packages/gamma/src/tested.ts": "export const laterOnly = 1;",
  "packages/gamma/test/only.test.ts": [
    'import { laterOnly } from "../src/tested.js";',
    "",
    "void laterOnly;",
  ].join("\n"),
};

// Synthetic `git diff --unified=0` covering every shape the parser must handle:
// two hunks in a modified file (one adding, one deleting), a new file, a pure
// rename, and four paths outside the scanned source trees.
const DIFF = [
  "diff --git a/packages/alpha/src/dead.ts b/packages/alpha/src/dead.ts",
  "index 1111111..2222222 100644",
  "--- a/packages/alpha/src/dead.ts",
  "+++ b/packages/alpha/src/dead.ts",
  "@@ -10,0 +11,2 @@",
  "+export const fresh = 1;",
  "+export const fresher = 2;",
  "@@ -40,1 +42,0 @@",
  "-export const gone = 3;",
  "diff --git a/packages/alpha/src/brand-new.ts b/packages/alpha/src/brand-new.ts",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/packages/alpha/src/brand-new.ts",
  "@@ -0,0 +1,2 @@",
  "+export const one = 1;",
  "+export const two = 2;",
  "diff --git a/packages/alpha/src/old.ts b/packages/alpha/src/moved.ts",
  "similarity index 100%",
  "rename from packages/alpha/src/old.ts",
  "rename to packages/alpha/src/moved.ts",
  "diff --git a/scripts/dead-code/x.mjs b/scripts/dead-code/x.mjs",
  "--- a/scripts/dead-code/x.mjs",
  "+++ b/scripts/dead-code/x.mjs",
  "@@ -1,0 +2,1 @@",
  "+const ignored = 1;",
  "diff --git a/apps/desktop/test/unit/a.test.ts b/apps/desktop/test/unit/a.test.ts",
  "--- a/apps/desktop/test/unit/a.test.ts",
  "+++ b/apps/desktop/test/unit/a.test.ts",
  "@@ -1,0 +2,1 @@",
  "+const alsoIgnored = 1;",
  "diff --git a/packages/core/vitest.config.ts b/packages/core/vitest.config.ts",
  "--- a/packages/core/vitest.config.ts",
  "+++ b/packages/core/vitest.config.ts",
  "@@ -1,0 +2,1 @@",
  "+const configIgnored = 1;",
  "diff --git a/web/ove/src/a.ts b/web/ove/src/a.ts",
  "--- a/web/ove/src/a.ts",
  "+++ b/web/ove/src/a.ts",
  "@@ -1,0 +2,1 @@",
  "+const oveIgnored = 1;",
].join("\n");
const OUT_OF_SCOPE = [
  "scripts/dead-code/x.mjs",
  "apps/desktop/test/unit/a.test.ts",
  "packages/core/vitest.config.ts",
  "web/ove/src/a.ts",
];

function writeTree(files) {
  const root = mkdtempSync(path.join(os.tmpdir(), "dead-exports-"));
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(root, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, `${content}\n`);
  }
  return root;
}

function runCli(root, ...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: "utf8" });
}

function git(root, ...args) {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

const roots = [];
function fixture(files) {
  const root = writeTree(files);
  roots.push(root);
  return root;
}

let result;
let symbol;

before(() => {
  result = analyse(fixture(FIXTURE));
  symbol = new Map(
    result.findings.map((finding) => [finding.localName ?? finding.symbol, finding]),
  );
});

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("an export nothing imports is dead", () => {
  assert.equal(symbol.get("orphan").tier, "dead");
  assert.equal(symbol.get("orphan").file, "packages/alpha/src/dead.ts");
  assert.equal(symbol.get("orphan").line, 1);
});

test("an exported type nothing imports is dead", () => {
  assert.equal(symbol.get("OrphanType").tier, "dead");
});

test("an export reached through export * from a barrel is used", () => {
  assert.equal(symbol.has("throughStar"), false);
});

test("an export reached through a named re-export alias is used", () => {
  assert.equal(symbol.has("viaAlias"), false);
  assert.equal(symbol.has("renamed"), false);
});

test("an export imported only by a test file is test-only, not dead", () => {
  assert.equal(symbol.get("onlyInTests").tier, "test-only");
  assert.equal(result.summary.dead > 0, true);
});

test("an export imported only from the repo-root tests tree is test-only, not dead", () => {
  // The root `tests/` tree is a real consumer and sits outside `apps/` and
  // `packages/`. A symbol reached only from there used to read as dead, which
  // tells a reader to delete something a harness imports. `dump.ts` is
  // deliberately not named `*.test.ts`: the whole tree counts, not just files
  // whose name marks them as tests.
  const root = fixture({
    "packages/beta/package.json": JSON.stringify({ name: "@opengene/beta" }),
    "packages/beta/src/index.ts": 'export * from "./harnessed.js";',
    "packages/beta/src/harnessed.ts": "export function harnessed(): number {\n  return 1;\n}",
    "tests/rewrite/science/dump.ts": [
      'import { harnessed } from "../../../packages/beta/src/harnessed.js";',
      "",
      "void harnessed();",
    ].join("\n"),
  });
  const findings = analyse(root).findings;
  assert.equal(findings.find((finding) => finding.symbol === "harnessed")?.tier, "test-only");
});

test("a namespace import marks every export of its target used", () => {
  assert.equal(symbol.has("nsOne"), false);
  assert.equal(symbol.has("nsTwo"), false);
  assert.equal(result.summary.namespaceImports, 1);
});

test("a same-named local in another file does not rescue an unimported export", () => {
  // Regression for the reported false green: `shadowed` has no importer, but
  // `shadow-user.ts` declares and uses its own local `shadowed`. The old
  // whole-word check tolerated this as `shared-name`, yet raw text cannot tell a
  // local declaration from a cross-file consumer, so an export no non-test file
  // imports is `dead`.
  assert.equal(symbol.get("shadowed").tier, "dead");
});

test("a symbol used only through a typeof import element access is not reported", () => {
  // `typeof import("./typed.js")["channelName"]` is not an ImportDeclaration, so
  // the AST pass must collect it as usage of `channelName`. `orphanChannel` is
  // referenced by nothing, which proves the element access marks only the name
  // it indexes rather than every export of the target.
  const root = fixture({
    "packages/typed/package.json": JSON.stringify({ name: "@opengene/typed" }),
    "packages/typed/src/typed.ts": [
      'export const channelName = "chan";',
      'export const orphanChannel = "orphan";',
    ].join("\n"),
    "packages/typed/src/reader.ts": 'type Channel = (typeof import("./typed.js"))["channelName"];',
  });
  const bySymbol = new Map(analyse(root).findings.map((finding) => [finding.symbol, finding]));
  assert.equal(bySymbol.has("channelName"), false);
  assert.equal(bySymbol.get("orphanChannel")?.tier, "dead");
});

test("an export mentioned only in another file's comment is dead", () => {
  // The old whole-word check tolerated `mentionedSymbol` because the word also
  // occurs in `notes.ts`; a comment is not a consumer, so it stays `dead`.
  const root = fixture({
    "packages/doc/package.json": JSON.stringify({ name: "@opengene/doc" }),
    "packages/doc/src/mentioned.ts": "export const mentionedSymbol = 1;",
    "packages/doc/src/notes.ts": "// mentionedSymbol is referenced in prose, not code.",
  });
  const findings = analyse(root).findings;
  assert.equal(findings.find((finding) => finding.symbol === "mentionedSymbol")?.tier, "dead");
});

test("default exports follow their importing form", () => {
  assert.equal(symbol.get("usedDefault"), undefined);
  assert.equal(symbol.get("unusedDefault").tier, "dead");
});

test("summary counts every tier", () => {
  assert.equal(result.summary.dead, 4);
  assert.equal(result.summary.testOnly, 1);
  assert.equal(result.summary.files, 12);
});

test("a diff yields the added lines of an in-scope file", () => {
  const scope = parseAddedLines(DIFF);
  const lines = [...scope.added.get("packages/alpha/src/dead.ts")].sort((a, b) => a - b);
  assert.deepEqual(lines, [11, 12]);
  assert.equal(isAdded(scope, "packages/alpha/src/dead.ts", 11), true);
  assert.equal(isAdded(scope, "packages/alpha/src/dead.ts", 10), false);
  assert.equal(isAdded(scope, "packages/alpha/src/dead.ts", 42), false);
});

test("a created file has every line added and a rename keeps its new path", () => {
  const scope = parseAddedLines(DIFF);
  assert.equal(scope.created.has("packages/alpha/src/brand-new.ts"), true);
  assert.equal(isAdded(scope, "packages/alpha/src/brand-new.ts", 999), true);
  assert.equal(scope.files.has("packages/alpha/src/moved.ts"), true);
  assert.equal(isAdded(scope, "packages/alpha/src/moved.ts", 1), false);
});

test("paths outside apps/<pkg>/src and packages/<pkg>/src are ignored", () => {
  const scope = parseAddedLines(DIFF);
  for (const file of OUT_OF_SCOPE) {
    assert.equal(scope.files.has(file), false, file);
    assert.equal(scope.added.has(file), false, file);
  }
});

test("newFindings keeps only failing tiers whose declaration line is in the diff", () => {
  const scope = parseAddedLines(DIFF);
  const testOnly = { tier: "test-only", file: "packages/alpha/src/dead.ts", line: 11 };
  const freshDead = { tier: "dead", file: "packages/alpha/src/dead.ts", line: 12 };
  const unchanged = { tier: "dead", file: "packages/alpha/src/dead.ts", line: 10 };
  const fresh = newFindings([testOnly, freshDead, unchanged], scope);
  assert.deepEqual(
    fresh.map((finding) => finding.tier),
    ["test-only", "dead"],
  );
});

test("analyzed finding paths use Git separators and match diff scope everywhere", () => {
  const scope = parseAddedLines(
    [
      "diff --git a/packages/alpha/src/dead.ts b/packages/alpha/src/dead.ts",
      "--- a/packages/alpha/src/dead.ts",
      "+++ b/packages/alpha/src/dead.ts",
      "@@ -1,0 +1,1 @@",
      "+export const orphan = 3;",
    ].join("\n"),
  );
  const orphan = result.findings.find((finding) => finding.symbol === "orphan");

  assert.ok(orphan);
  assert.equal(orphan.file, "packages/alpha/src/dead.ts");
  assert.equal(isAdded(scope, orphan.file, 1), true);
  assert.deepEqual(
    newFindings([orphan], scope).map((finding) => finding.symbol),
    ["orphan"],
  );
});

test("--all reports the whole tree and always exits 0", () => {
  const run = runCli(fixture(FIXTURE), "--all");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /dead: 4/);
  assert.match(run.stdout, /packages\/alpha\/src\/dead\.ts:1 {2}orphan/);
});

test("the changed-file gate fails open when the base ref cannot be diffed", () => {
  const run = runCli(fixture(FIXTURE));
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /cannot diff origin\/main\.\.\.HEAD, skipping/);
});

test("a test-only finding fails only when its declaration line is in the diff", () => {
  const root = fixture(GIT_FIXTURE);
  const commit = (...args) =>
    git(root, "-c", "user.email=test@example.com", "-c", "user.name=test", ...args);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  commit("commit", "-qm", "base");
  git(root, "tag", "base");

  // HEAD moves, but only outside the scanned source trees, so nothing is new.
  writeFileSync(path.join(root, "notes.md"), "unrelated\n");
  git(root, "add", "-A");
  commit("commit", "-qm", "docs");
  const unchanged = runCli(root, "--base", "base");
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.match(unchanged.stdout, /no source files changed against base/);

  // A second export of the same shape, on an added line, only the test imports.
  writeFileSync(
    path.join(root, "packages/gamma/src/tested.ts"),
    "export const laterOnly = 1;\nexport const freshTestOnly = 2;\n",
  );
  writeFileSync(
    path.join(root, "packages/gamma/test/only.test.ts"),
    'import { freshTestOnly, laterOnly } from "../src/tested.js";\n\nvoid freshTestOnly;\nvoid laterOnly;\n',
  );
  git(root, "add", "-A");
  commit("commit", "-qm", "add a test-only export");
  const changed = runCli(root, "--base", "base");
  assert.equal(changed.status, 1, changed.stdout);
  assert.match(changed.stdout, /base -> HEAD, 1 changed source file\(s\)/);
  assert.match(changed.stdout, /new test-only \(fails\):/);
  assert.match(changed.stdout, /packages\/gamma\/src\/tested\.ts:2 {2}freshTestOnly/);
  assert.doesNotMatch(changed.stdout, /laterOnly/);
});

// The whole-tree ratchet compares the summary counts against a baseline file.
// FIXTURE measures dead 4, test-only 1.

function ratchetBaseline(root, counts) {
  const baseline = path.join(root, "baseline.json");
  writeFileSync(baseline, `${JSON.stringify(counts, null, 2)}\n`);
  return baseline;
}

test("--ratchet passes at the baseline and never rewrites the baseline file", () => {
  const root = fixture(FIXTURE);
  const counts = { dead: 4, testOnly: 1 };
  const baseline = ratchetBaseline(root, counts);
  const run = runCli(root, "--ratchet", baseline);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ratchet ok/);
  assert.equal(readFileSync(baseline, "utf8"), `${JSON.stringify(counts, null, 2)}\n`);
});

test("--ratchet fails when a tier exceeds the baseline, naming tier, baseline and measured", () => {
  const root = fixture(FIXTURE);
  const baseline = ratchetBaseline(root, { dead: 3, testOnly: 1 });
  const run = runCli(root, "--ratchet", baseline);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /dead: measured 4 exceeds the baseline 3/);
  assert.doesNotMatch(run.stderr, /test-only: measured/);
});

test("--ratchet fails instead of passing open when the baseline file is missing", () => {
  const root = fixture(FIXTURE);
  const run = runCli(root, "--ratchet", path.join(root, "absent.json"));
  assert.equal(run.status, 1);
  assert.match(run.stderr, /ratchet baseline not found/);
});

test("--ratchet fails on a baseline without a valid ratcheted count", () => {
  const root = fixture(FIXTURE);
  const baseline = ratchetBaseline(root, { dead: 4 });
  const run = runCli(root, "--ratchet", baseline);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /no valid "testOnly"/);
});

test("--ratchet prints the exact numbers when the counts are below the baseline", () => {
  const root = fixture(FIXTURE);
  const baseline = ratchetBaseline(root, { dead: 5, testOnly: 2 });
  const run = runCli(root, "--ratchet", baseline);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /below the baseline/);
  assert.match(run.stdout, /dead 4, testOnly 1/);
});

test("--all --ratchet prints the report and then applies the ratchet", () => {
  const root = fixture(FIXTURE);
  const baseline = ratchetBaseline(root, { dead: 4, testOnly: 1 });
  const run = runCli(root, "--all", "--ratchet", baseline);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /dead: 4/);
  assert.match(run.stdout, /ratchet ok/);
});
