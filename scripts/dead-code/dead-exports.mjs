#!/usr/bin/env node
// Dead-export gate for the TypeScript workspaces, scoped to the diff.
//
// Why: `packages/formats/src/legacy-project.ts` was deleted after a coverage lane
// took it to 98.9% and a mutation lane was queued for it. Nothing in `packages/`
// or `apps/` called it; it had 46 tests of its own, which is exactly why coverage
// and mutation both looked healthy. A test suite that imports a module makes the
// module green, not used. This gate asks the question coverage cannot: does any
// production file reach this export?
//
// Scope is the change, not the tree. The tree already carries a recorded backlog
// of dead and test-only over-exports (see
// `scripts/dead-code/dead-exports.baseline.json`), mostly interfaces and types
// exported by habit and used only by their own module; a gate over all of them
// would demand a 310-file mechanical diff before anyone could land a feature,
// and deciding per symbol whether a future caller is intended is a design call,
// not a lint. So the gate reports the whole tree and fails only on findings
// whose declaration line this branch added, against `BASE...HEAD`, the same
// shape as `scripts/coverage/changed-files.mjs`. Clearing the backlog is a
// separate decision, visible through `--all`.
//
// The backlog is ratcheted, not purged: `--ratchet <baseline>` compares the
// whole tree's `dead` and `test-only` counts against the recorded baseline and
// fails when either rises, so the debt cannot grow through merges. It needs no
// git ref, so unlike the diff gate it never fails open: a missing or incomplete
// baseline file is an error. Lower the baseline in the PR that removes exports;
// raising it needs a reviewed reason.
//
//
// Read `dead` as "no consumer in this tree today", never as "delete this". The
// desktop surface is incomplete: menu items are stubs and several science
// operations have no renderer call site yet (see `docs/rewrite/progress.md`),
// so an export with no caller is often scaffolding for a surface that does not
// exist. Before removing one, establish that the feature is not planned; the
// tier cannot tell you that.
//
// Both failing tiers matter. `dead` is the deleted-module shape. `test-only` is
// the shape legacy-project.ts had one commit before: a brand-new module whose
// exports only its own tests import absorbs coverage and mutation work while
// having no product caller, so a new one fails the gate too.
//
// Parse, do not type-check: one `ts.createSourceFile` per file, no Program and no
// checker, so the whole tree (~310 files) runs in under a second inside
// `make quick_validate`. No cross-module inference means the analysis is
// deliberately conservative in two places, both of which only ever shrink the
// failing tier:
//
//   * a namespace import (`import * as ns`) marks every export of its target
//     used, because element access is not resolved; the count is reported;
//   * `typeof import("...")["Name"]` element access (preload's channel tables)
//     is not an ImportDeclaration, so it is collected as an explicit type import
//     and counts as usage of `Name`.
//
// Tiers:
//   dead         no non-test file imports it. Fails when new.
//   test-only    imported, but only by test files. Fails when new.
//
// Usage:
//   node scripts/dead-code/dead-exports.mjs           # changed-file gate
//   node scripts/dead-code/dead-exports.mjs --base main
//   node scripts/dead-code/dead-exports.mjs --all     # whole-tree report, exits 0
//   node scripts/dead-code/dead-exports.mjs --ratchet scripts/dead-code/dead-exports.baseline.json
//       # whole-tree ratchet: exits 1 when dead/test-only exceed the baseline
//
// Allowlisting is not supported on purpose. If a finding is wrong, the analysis
// is wrong, and a typed consumer or a narrower rule is the fix.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const TS_FILE = /\.tsx?$/;
const TEST_FILE = /\.(?:test|spec)\.tsx?$/;
const EXCLUDED_FILE = /(?:\.test\.tsx?|\.spec\.tsx?|\.d\.ts|\.generated\.ts)$/;
const TIERS = ["dead", "test-only"];
const TIER_TITLES = {
  dead: "dead (fails when new)",
  "test-only": "test-only (fails when new)",
};
// Paths the diff scope covers: the same trees `collectTree` reads findings from.
const IN_SCOPE = /^(?:apps\/[^/]+\/src|packages\/[^/]+\/src)\//;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;
const DIFF_PATHS = ["apps/**/src/**", "packages/*/src/**"];
// Both tiers fail only when new.
const FAILING_TIERS = new Set(["dead", "test-only"]);
// The whole-tree ratchet compares these summary counts against the baseline
// file.
const RATCHET_TIERS = [
  { key: "dead", label: "dead" },
  { key: "testOnly", label: "test-only" },
];
// Directories whose contents are never product source. `vendor` is the recorded
// upstream shim tree; the rest are build output, caches and captured artefacts.
const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  "reports",
  "artifacts",
  "mutants",
  "test-results",
  "playwright-report",
  "vendor",
]);

/** Collect every file under `dir` for which `accept` returns true. */
function walk(dir, accept, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) walk(full, accept, found);
    } else if (accept(full)) {
      found.push(full);
    }
  }
  return found;
}

/** Every workspace package directory (`apps/*`, `packages/*`). */
function workspaceDirs(root) {
  return ["apps", "packages"].flatMap((group) => {
    const dir = path.join(root, group);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name));
  });
}

/**
 * Every TypeScript file under the repo-root `tests/` tree.
 *
 * That tree consumes the workspaces and sits outside `apps/` and `packages/`,
 * so `workspaceDirs` never reaches it. Without it a symbol imported only from
 * `tests/rewrite/` is reported `dead`, which reads as "nothing uses this,
 * delete it", while a harness does use it. It is test-side evidence rather than
 * product usage, so it counts in `tests`; its files are not named `*.test.ts`
 * (`benchmark.test.ts` is, `science/*_dump.ts` are not), so the whole tree is
 * read rather than filtered by name.
 */
function rootTestFiles(root) {
  // Declaration and generated files are not consumers. Test files are: the
  // point of this walk is to catch every importer in the tree, so the
  // `*.test.ts` exclusion that `EXCLUDED_FILE` applies must not apply here.
  return walk(
    path.join(root, "tests"),
    (file) => TS_FILE.test(file) && !/\.d\.ts$|\.generated\.ts$/.test(file),
  );
}

/**
 * Split the tree two ways: findings candidates (`sources`) and importer-only
 * evidence (`tests`, which includes the repo-root `tests/` tree).
 */
function collectTree(root) {
  const dirs = workspaceDirs(root);
  return {
    sources: dirs.flatMap((dir) =>
      walk(path.join(dir, "src"), (file) => TS_FILE.test(file) && !EXCLUDED_FILE.test(file)),
    ),
    tests: [
      ...dirs.flatMap((dir) => walk(dir, (file) => TEST_FILE.test(file))),
      ...rootTestFiles(root),
    ],
  };
}

/** Workspace specifier prefix -> package directory, from each package.json name. */
function packageIndex(dirs) {
  const index = new Map();
  for (const dir of dirs) {
    const manifest = path.join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    const { name } = JSON.parse(readFileSync(manifest, "utf8"));
    if (typeof name === "string") index.set(name, dir);
  }
  return index;
}

/** Module candidates for an extension-less or `.js`-suffixed specifier target. */
function moduleCandidates(target) {
  const extension = path.extname(target);
  if (extension === ".js" || extension === ".jsx" || extension === ".mjs") {
    const stem = target.slice(0, -extension.length);
    return [`${stem}.ts`, `${stem}.tsx`];
  }
  if (extension === ".ts" || extension === ".tsx") return [target];
  return [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    path.join(target, "index.ts"),
    path.join(target, "index.tsx"),
  ];
}

function firstExisting(candidates) {
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** Resolve a specifier to a workspace file, or null for external packages. */
function resolveSpecifier(specifier, fromFile, index) {
  if (specifier.startsWith(".")) {
    return firstExisting(moduleCandidates(path.resolve(path.dirname(fromFile), specifier)));
  }
  for (const [name, dir] of index) {
    if (specifier === name) return firstExisting(moduleCandidates(path.join(dir, "src", "index")));
    if (specifier.startsWith(`${name}/`)) {
      const sub = specifier.slice(name.length + 1);
      return firstExisting(moduleCandidates(path.join(dir, "src", sub)));
    }
  }
  return null;
}

function lineOf(node) {
  const sourceFile = node.getSourceFile();
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function importRecord(node) {
  const record = { spec: node.moduleSpecifier.text, names: [], namespace: false };
  const clause = node.importClause;
  if (clause === undefined) return record;
  if (clause.name !== undefined) record.names.push("default");
  const bindings = clause.namedBindings;
  if (bindings === undefined) return record;
  if (ts.isNamespaceImport(bindings)) {
    record.namespace = true;
    return record;
  }
  for (const element of bindings.elements) {
    record.names.push((element.propertyName ?? element.name).text);
  }
  return record;
}

function addExportDeclaration(info, statement) {
  const spec = statement.moduleSpecifier?.text;
  const clause = statement.exportClause;
  if (spec !== undefined) {
    if (clause === undefined || ts.isNamespaceExport(clause)) {
      info.reexports.push({ spec, star: true, names: [] });
      return;
    }
    info.reexports.push({
      spec,
      star: false,
      names: clause.elements.map((element) => ({
        imported: (element.propertyName ?? element.name).text,
        exported: element.name.text,
      })),
    });
    return;
  }
  if (clause === undefined || !ts.isNamedExports(clause)) return;
  for (const element of clause.elements) {
    info.exports.push({
      name: element.name.text,
      localName: (element.propertyName ?? element.name).text,
      line: lineOf(element),
    });
  }
}

function declarationNames(statement) {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return statement.name === undefined ? [] : [statement.name.text];
  }
  if (
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement)
  ) {
    return [statement.name.text];
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
    );
  }
  return [];
}

function declaredExports(statement) {
  const modifiers = ts.canHaveModifiers(statement) ? (ts.getModifiers(statement) ?? []) : [];
  if (!modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return [];
  const names = declarationNames(statement);
  const isDefault = modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
  if (isDefault) {
    return [{ name: "default", localName: names[0] ?? null, line: lineOf(statement) }];
  }
  return names.map((name) => ({ name, localName: name, line: lineOf(statement) }));
}

function addStatement(info, statement) {
  if (ts.isImportDeclaration(statement)) {
    info.imports.push(importRecord(statement));
    return;
  }
  if (ts.isExportDeclaration(statement)) {
    addExportDeclaration(info, statement);
    return;
  }
  if (ts.isExportAssignment(statement)) {
    if (statement.isExportEquals) return;
    const expression = statement.expression;
    info.exports.push({
      name: "default",
      localName: ts.isIdentifier(expression) ? expression.text : null,
      line: lineOf(statement),
    });
    return;
  }
  for (const exported of declaredExports(statement)) info.exports.push(exported);
}

/** Unwrap nested parenthesized type nodes. */
function unwrapParenthesized(type) {
  let current = type;
  while (ts.isParenthesizedTypeNode(current)) current = current.type;
  return current;
}

/** The module specifier of a bare `import("...")` type, or null. */
function importTypeSpec(node) {
  if (!ts.isImportTypeNode(node) || node.qualifier) return null;
  const arg = node.argument;
  if (arg === undefined) return null;
  if (ts.isStringLiteral(arg)) return arg.text;
  if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal)) return arg.literal.text;
  return null;
}

/** The string a literal type node holds, or null. */
function literalTypeText(node) {
  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) return node.literal.text;
  return null;
}

/**
 * Collect `typeof import("<spec>")["<name>"]` element accesses. TypeScript 5.9
 * parses `typeof import("...")` as an ImportType node flagged `isTypeOf` (there
 * is no separate TypeQuery node), so the documented form is an IndexedAccessType
 * whose objectType is that ImportType (possibly parenthesized) and whose
 * indexType is a string literal. Such an access references `<name>` from `<spec>`
 * without an ImportDeclaration, so it must count as usage.
 */
function collectTypeImports(sourceFile, info) {
  const visit = (node) => {
    if (ts.isIndexedAccessTypeNode(node)) {
      const name = literalTypeText(node.indexType);
      const spec = importTypeSpec(unwrapParenthesized(node.objectType));
      if (name !== null && spec !== null) info.typeImports.push({ spec, name });
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
}

/**
 * Parse one file. `isTest` decides whether its imports count as test-side
 * evidence or product usage, so it is supplied by the caller from the tree it
 * was collected into rather than guessed from the filename: the repo-root
 * `tests/` tree holds consumers that no `*.test.ts` name pattern covers
 * (`science/*_dump.ts`), and guessing from the name would count those as
 * product code and hide the finding instead of reporting it as test-only.
 */
function parseFile(file, isTest = TEST_FILE.test(file)) {
  const sourceFile = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const info = {
    path: file,
    isTest,
    exports: [],
    imports: [],
    reexports: [],
    typeImports: [],
  };
  for (const statement of sourceFile.statements) addStatement(info, statement);
  collectTypeImports(sourceFile, info);
  return info;
}

/** Drop edges that point at files outside the scanned set (configs, externals). */
function attachEdges(infos, index) {
  for (const info of infos.values()) {
    info.imports = info.imports.flatMap((entry) => {
      const target = resolveSpecifier(entry.spec, info.path, index);
      return target !== null && infos.has(target) ? [{ ...entry, target }] : [];
    });
    info.reexports = info.reexports.flatMap((entry) => {
      const target = resolveSpecifier(entry.spec, info.path, index);
      return target !== null && infos.has(target) ? [{ ...entry, target }] : [];
    });
    info.typeImports = info.typeImports.flatMap((entry) => {
      const target = resolveSpecifier(entry.spec, info.path, index);
      return target !== null && infos.has(target) ? [{ ...entry, target }] : [];
    });
  }
}

/** Names a module exports itself: declarations plus `export { a as b } from`. */
function ownExportNames(info) {
  if (info === undefined) return [];
  const names = info.exports.map((entry) => entry.name);
  for (const reexport of info.reexports) {
    if (!reexport.star) names.push(...reexport.names.map((entry) => entry.exported));
  }
  return names;
}

/** Every name a module exports, following its `export *` edges. */
function exportedNames(infos, file, cache, seen = new Set()) {
  const cached = cache.get(file);
  if (cached !== undefined) return cached;
  if (seen.has(file)) return [];
  seen.add(file);
  const info = infos.get(file);
  const names = new Set(ownExportNames(info));
  for (const reexport of (info?.reexports ?? []).filter((entry) => entry.star)) {
    for (const name of exportedNames(infos, reexport.target, cache, seen)) names.add(name);
  }
  const result = [...names];
  cache.set(file, result);
  return result;
}

/** Follow an exported name to the module that declares it, through barrels. */
function resolveExport(infos, file, name, seen) {
  const key = `${file}#${name}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const info = infos.get(file);
  if (info === undefined) return null;
  if (info.exports.some((entry) => entry.name === name)) return { file, name };
  for (const reexport of info.reexports) {
    const named = reexport.names.find((entry) => entry.exported === name);
    if (named !== undefined) return resolveExport(infos, reexport.target, named.imported, seen);
  }
  for (const reexport of info.reexports) {
    if (!reexport.star) continue;
    const found = resolveExport(infos, reexport.target, name, seen);
    if (found !== null) return found;
  }
  return null;
}

function addName(map, file, name) {
  const names = map.get(file);
  if (names === undefined) map.set(file, new Set([name]));
  else names.add(name);
}

/** Record one import edge's names against the module that declares them. */
function markImport(infos, entry, target, nameCache) {
  const names = entry.namespace ? exportedNames(infos, entry.target, nameCache) : entry.names;
  for (const name of names) {
    const origin = resolveExport(infos, entry.target, name, new Set());
    if (origin !== null) addName(target, origin.file, origin.name);
  }
}

/**
 * Import edges from non-test files versus from test files, kept apart. A
 * `typeof import("...")["Name"]` element access counts as an import edge of
 * `Name`, resolved through barrels like an ImportDeclaration.
 */
function collectUsage(infos, nameCache) {
  const usedBySource = new Map();
  const usedByTest = new Map();
  let namespaceImports = 0;
  for (const info of infos.values()) {
    const target = info.isTest ? usedByTest : usedBySource;
    for (const entry of info.imports) {
      if (entry.namespace) namespaceImports += 1;
      markImport(infos, entry, target, nameCache);
    }
    for (const entry of info.typeImports) {
      const origin = resolveExport(infos, entry.target, entry.name, new Set());
      if (origin !== null) addName(target, origin.file, origin.name);
    }
  }
  return { usedBySource, usedByTest, namespaceImports };
}

function tierFor(exported, file, usage) {
  return usage.usedByTest.get(file)?.has(exported.name) === true ? "test-only" : "dead";
}

function collectFindings({ root, infos, tree, usage }) {
  const findings = [];
  for (const file of tree.sources) {
    const info = infos.get(file);
    // Git pathspecs always use "/", so findings must not carry platform separators.
    const relative = path.relative(root, file).split(path.sep).join("/");
    for (const exported of info.exports) {
      if (usage.usedBySource.get(file)?.has(exported.name) === true) continue;
      findings.push({
        tier: tierFor(exported, file, usage),
        file: relative,
        line: exported.line,
        symbol: exported.name,
        localName: exported.localName,
      });
    }
  }
  return findings.sort(
    (a, b) =>
      TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line,
  );
}

/**
 * Analyse a repository root and return its dead-export findings.
 *
 * @param {string} root repository root, or a fixture tree with the same shape
 * @returns {{ findings: Array<{tier: string, file: string, line: number, symbol: string,
 *                      localName: string | null}>,
 *            summary: {files: number, tests: number, exports: number, dead: number,
 *                      testOnly: number, namespaceImports: number} }}
 */
export function analyse(root) {
  const absoluteRoot = path.resolve(root);
  const tree = collectTree(absoluteRoot);
  const index = packageIndex(workspaceDirs(absoluteRoot));
  const testFiles = new Set(tree.tests);
  const infos = new Map(
    tree.sources.concat(tree.tests).map((file) => [file, parseFile(file, testFiles.has(file))]),
  );
  attachEdges(infos, index);
  const usage = collectUsage(infos, new Map());
  const findings = collectFindings({
    root: absoluteRoot,
    infos,
    tree,
    usage,
  });
  const count = (tier) => findings.filter((finding) => finding.tier === tier).length;
  return {
    findings,
    summary: {
      files: tree.sources.length,
      tests: tree.tests.length,
      exports: tree.sources.reduce((total, file) => total + infos.get(file).exports.length, 0),
      dead: count("dead"),
      testOnly: count("test-only"),
      namespaceImports: usage.namespaceImports,
    },
  };
}

function printReport({ findings, summary }) {
  console.log(
    `dead-exports: ${summary.files} source files, ${summary.exports} exported symbols, ` +
      `${summary.namespaceImports} namespace imports`,
  );
  console.log(`  dead: ${summary.dead}`);
  console.log(`  test-only: ${summary.testOnly}`);
  console.log(
    "  note: `dead` means no consumer in this tree today. The desktop surface is " +
      "incomplete, so an export without a caller may be scaffolding for a surface " +
      "that does not exist yet. Establish that the feature is not planned before " +
      "removing one.",
  );
  for (const tier of TIERS) {
    const matches = findings.filter((finding) => finding.tier === tier);
    if (matches.length === 0) continue;
    console.log(`\n${TIER_TITLES[tier]}:`);
    for (const finding of matches) {
      console.log(`  ${finding.file}:${finding.line}  ${label(finding)}`);
    }
  }
}

/** `default` alone is ambiguous, so a named default export shows its name. */
function label(finding) {
  if (finding.symbol !== "default" || finding.localName === null) return finding.symbol;
  return `default (${finding.localName})`;
}

/**
 * Parse a `git diff --unified=0` into the lines this change added.
 *
 * Pure over the diff text so the parser is testable without a repository. Only
 * new-side paths inside `apps/<pkg>/src` and `packages/<pkg>/src` are kept,
 * matching the pathspecs the gate passes to git. A created file has every line
 * added, a rename keeps its new path (with no added lines unless content
 * changed), and a deletion contributes nothing.
 *
 * @param {string} diff output of `git diff --unified=0 BASE...HEAD -- <scope>`
 * @returns {{ files: Set<string>, added: Map<string, Set<number>>, created: Set<string> }}
 */
export function parseAddedLines(diff) {
  const state = {
    files: new Set(),
    added: new Map(),
    created: new Set(),
    current: null,
    devNull: false,
  };
  for (const line of diff.split("\n")) consumeDiffLine(state, line);
  return { files: state.files, added: state.added, created: state.created };
}

/** One line of diff text; the parser state carries the current new-side path. */
function consumeDiffLine(state, line) {
  if (line.startsWith("diff --git ")) {
    state.current = null;
    state.devNull = false;
    return;
  }
  if (line.startsWith("rename to ")) {
    setCurrent(state, line.slice("rename to ".length).trim());
    return;
  }
  if (line === "--- /dev/null") {
    state.devNull = true;
    return;
  }
  if (line.startsWith("+++ ")) {
    onNewPath(state, line.slice(4).replace(/^b\//, "").trim());
    return;
  }
  const hunk = HUNK.exec(line);
  if (hunk !== null) addHunk(state, hunk);
}

/** `+++ b/<path>`: record the path, and mark it created when it came from /dev/null. */
function onNewPath(state, candidate) {
  setCurrent(state, candidate);
  if (state.current !== null && state.devNull) state.created.add(state.current);
  state.devNull = false;
}

function setCurrent(state, candidate) {
  state.current = inScope(candidate);
  if (state.current !== null) state.files.add(state.current);
}

/** The new-side path when it is inside the gate's scope, otherwise null. */
function inScope(candidate) {
  return IN_SCOPE.test(candidate) ? candidate : null;
}

function addHunk(state, hunk) {
  if (state.current === null) return;
  const start = Number(hunk[1]);
  const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
  const lines = state.added.get(state.current) ?? new Set();
  for (let line = start; line < start + count; line += 1) lines.add(line);
  state.added.set(state.current, lines);
}

/** True when `line` of `file` is a line this change added. */
export function isAdded(scope, file, line) {
  return scope.created.has(file) || scope.added.get(file)?.has(line) === true;
}

/** Findings a branch introduced: new declaration lines in a failing tier. */
export function newFindings(findings, scope) {
  return findings.filter(
    (finding) => FAILING_TIERS.has(finding.tier) && isAdded(scope, finding.file, finding.line),
  );
}

/** Read the diff between `base` and HEAD, or null when git cannot produce it. */
function diffScope(root, base) {
  try {
    const diff = execFileSync(
      "git",
      ["diff", "--unified=0", `${base}...HEAD`, "--", ...DIFF_PATHS],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    return parseAddedLines(diff);
  } catch {
    return null;
  }
}

/**
 * Whole-tree ratchet: fail when `dead` or `test-only` grows beyond the recorded
 * baseline. Unlike the changed-file gate this needs no git ref, so it never
 * fails open: a missing, unreadable, or incomplete baseline is an error. The
 * baseline file is never rewritten; when a count falls below it, the exact
 * numbers are printed so the drop can be recorded in a reviewed change.
 */
function ratchetGate(summary, baselineFile) {
  if (!existsSync(baselineFile)) {
    console.error(`dead-exports: ratchet baseline not found: ${baselineFile}`);
    return 1;
  }
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(baselineFile, "utf8"));
  } catch (error) {
    console.error(`dead-exports: cannot parse ratchet baseline ${baselineFile}: ${error.message}`);
    return 1;
  }
  for (const { key, label } of RATCHET_TIERS) {
    if (!Number.isInteger(baseline?.[key]) || baseline[key] < 0) {
      console.error(
        `dead-exports: ratchet baseline ${baselineFile} has no valid "${key}" ` +
          `(the ${label} count)`,
      );
      return 1;
    }
  }
  const measured = {
    dead: summary.dead,
    testOnly: summary.testOnly,
  };
  const exceeded = RATCHET_TIERS.filter(({ key }) => measured[key] > baseline[key]);
  if (exceeded.length > 0) {
    for (const { key, label } of exceeded) {
      console.error(
        `✗ ${label}: measured ${measured[key]} exceeds the baseline ${baseline[key]} ` +
          `in ${baselineFile} (+${measured[key] - baseline[key]})`,
      );
    }
    console.error(
      "  remove exports until each ratcheted tier is at or below its baseline, or " +
        "raise the baseline in a reviewed change that says why.",
    );
    return 1;
  }
  if (RATCHET_TIERS.some(({ key }) => measured[key] < baseline[key])) {
    console.log(
      `dead-exports: ratchet ok, and below the baseline. To lower ${baselineFile}, ` +
        `record: dead ${measured.dead}, testOnly ${measured.testOnly}.`,
    );
  } else {
    console.log(
      `dead-exports: ratchet ok (dead ${measured.dead} of ${baseline.dead} allowed, ` +
        `test-only ${measured.testOnly} of ${baseline.testOnly} allowed)`,
    );
  }
  return 0;
}

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error(`--${name} needs a value`);
  return value;
}

function printChangedFiles(files) {
  for (const file of files) console.log(`  ${file}`);
}

/**
 * Changed-file gate: fail on a `dead` or `test-only` finding whose declaration
 * this branch added. Fails open with a note when the base ref is unavailable,
 * matching the other branch gates in this repo.
 */
function changedFileGate(result, root, base) {
  const scope = diffScope(root, base);
  if (scope === null) {
    console.log(`dead-exports: cannot diff ${base}...HEAD, skipping the changed-file gate`);
    return 0;
  }
  if (scope.files.size === 0) {
    console.log(`dead-exports: no source files changed against ${base}, skipping`);
    return 0;
  }
  const findings = newFindings(result.findings, scope);
  console.log(`dead-exports: ${base} -> HEAD, ${scope.files.size} changed source file(s)`);
  printChangedFiles([...scope.files].sort());
  if (findings.length === 0) {
    console.log(
      `\n✓ no new dead or test-only exports ` +
        `(whole tree: ${result.summary.dead} dead, ${result.summary.testOnly} test-only; ` +
        `see --all)`,
    );
    return 0;
  }
  for (const tier of FAILING_TIERS) {
    const matches = findings.filter((finding) => finding.tier === tier);
    if (matches.length === 0) continue;
    console.log(`\nnew ${tier} (fails):`);
    for (const finding of matches) {
      console.log(`  ${finding.file}:${finding.line}  ${label(finding)}`);
    }
  }
  console.error(`\n✗ ${findings.length} new export(s) with no product caller in this change.`);
  return 1;
}

function main() {
  const result = analyse(process.cwd());
  if (process.argv.includes("--all")) printReport(result);
  // `--ratchet` runs the whole-tree check and skips the changed-file gate;
  // `--all` may be combined with it to print the report first.
  if (process.argv.includes("--ratchet")) {
    return ratchetGate(result.summary, arg("ratchet", null));
  }
  if (!process.argv.includes("--all")) {
    const base = arg("base", process.env.BASE ?? "origin/main");
    return changedFileGate(result, process.cwd(), base);
  }
  return 0;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
