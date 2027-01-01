#!/usr/bin/env node
/**
 * Runtime source module cycle gate for the maintained TypeScript workspaces.
 *
 * Scope is `apps/<workspace>/src` and `packages/<workspace>/src`, discovered like
 * `scripts/lint.mjs` so a new workspace is covered without editing this file.
 * The graph contains only runtime static edges: relative imports resolve to
 * source files, and workspace package specifiers resolve through each package's
 * `exports` (including subpaths and runtime conditions). Explicit type-only
 * imports/reexports and dynamic `import()` edges are skipped. Vendored shims,
 * build output and test sources are excluded.
 *
 * Parse with the declared TypeScript dependency; no Program or type-checker is
 * needed. Report every strongly connected component that contains a cycle.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SOURCE_FILE = /\.(?:ts|tsx|mts|cts)$/;
const EXCLUDED_FILE =
  /(?:\.test\.(?:ts|tsx|mts|cts)|\.spec\.(?:ts|tsx|mts|cts)|\.d\.(?:ts|mts|cts))$/;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];
const RUNTIME_CONDITIONS = new Set([
  "import",
  "module",
  "node",
  "browser",
  "default",
  "development",
  "production",
]);
// Vendored shims and build/test output are not maintained runtime source.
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
  "test",
  "tests",
  "__tests__",
]);

/** Workspace directories (`apps/*`, `packages/*`), discovered from package.json. */
function workspaceDirs(root) {
  const dirs = [];
  for (const group of ["apps", "packages"]) {
    const base = path.join(root, group);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const dir = path.join(base, entry.name);
      if (entry.isDirectory() && existsSync(path.join(dir, "package.json"))) dirs.push(dir);
    }
  }
  return dirs;
}

/** Collect TypeScript source files under `dir`, skipping excluded trees. */
function walk(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) walk(full, found);
    } else if (SOURCE_FILE.test(entry.name) && !EXCLUDED_FILE.test(entry.name)) {
      found.push(path.resolve(full));
    }
  }
  return found;
}

/** Workspace package specifier index from each maintained package.json. */
function workspaceIndex(dirs) {
  const index = new Map();
  for (const dir of dirs) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (typeof manifest.name !== "string") continue;
    index.set(manifest.name, {
      dir: path.resolve(dir),
      exports: manifest.exports,
      main: manifest.main,
    });
  }
  return index;
}

const JS_EXTENSION_TARGETS = new Map([
  [".js", [".ts", ".tsx", ".mts", ".cts"]],
  [".jsx", [".tsx", ".ts"]],
  [".mjs", [".mts", ".ts", ".tsx"]],
  [".cjs", [".cts", ".ts", ".tsx"]],
]);

/** Candidate source paths for an extensionless or `.js`-suffixed module target. */
function moduleCandidates(target) {
  const extension = path.extname(target);
  const mapped = JS_EXTENSION_TARGETS.get(extension);
  if (mapped !== undefined) {
    const stem = target.slice(0, -extension.length);
    return mapped.map((candidate) => `${stem}${candidate}`);
  }
  if (SOURCE_FILE.test(target)) return [target];
  return [
    ...SOURCE_EXTENSIONS.map((candidate) => `${target}${candidate}`),
    ...SOURCE_EXTENSIONS.map((candidate) => path.join(target, `index${candidate}`)),
  ];
}

/** First candidate in the scanned source set. */
function firstScanned(target, scanned) {
  for (const candidate of moduleCandidates(path.resolve(target))) {
    if (scanned.has(candidate)) return candidate;
  }
  return null;
}

function resolveTargetArray(items, wildcard) {
  for (const item of items) {
    const resolved = resolveTarget(item, wildcard);
    if (resolved !== null) return resolved;
  }
  return null;
}

function resolveTargetConditions(conditions, wildcard) {
  for (const [condition, value] of Object.entries(conditions)) {
    if (!RUNTIME_CONDITIONS.has(condition)) continue;
    const resolved = resolveTarget(value, wildcard);
    if (resolved !== null) return resolved;
  }
  return null;
}

/** Resolve a conditional exports target to a relative path string, or null. */
function resolveTarget(target, wildcard = null) {
  if (typeof target === "string") {
    return wildcard === null ? target : target.replaceAll("*", wildcard);
  }
  if (Array.isArray(target)) return resolveTargetArray(target, wildcard);
  if (target === null || typeof target !== "object") return null;
  return resolveTargetConditions(target, wildcard);
}

function matchSubpathPatternKey(key, subpath) {
  const star = key.indexOf("*");
  if (star === -1 || key.indexOf("*", star + 1) !== -1) return null;
  const prefix = key.slice(0, star);
  const suffix = key.slice(star + 1);
  if (subpath.length < prefix.length + suffix.length) return null;
  if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) return null;
  return {
    wildcard: subpath.slice(prefix.length, subpath.length - suffix.length),
    prefixLength: prefix.length,
  };
}

function isBetterPattern(candidate, best) {
  if (best === null) return true;
  if (candidate.prefixLength !== best.prefixLength) {
    return candidate.prefixLength > best.prefixLength;
  }
  return candidate.keyLength > best.keyLength;
}

/** Longest matching `./*` exports pattern, or null. */
function matchSubpathPattern(exportsField, subpath) {
  let best = null;
  for (const [key, value] of Object.entries(exportsField)) {
    const match = matchSubpathPatternKey(key, subpath);
    if (match === null) continue;
    const candidate = { value, ...match, keyLength: key.length };
    if (isBetterPattern(candidate, best)) best = candidate;
  }
  return best;
}

function subpathMapTarget(pkgDir, exportsField, subpath) {
  if (Object.hasOwn(exportsField, subpath)) {
    const target = resolveTarget(exportsField[subpath]);
    return target === null ? null : path.resolve(pkgDir, target);
  }
  const pattern = matchSubpathPattern(exportsField, subpath);
  if (pattern === null) return null;
  const target = resolveTarget(pattern.value, pattern.wildcard);
  return target === null ? null : path.resolve(pkgDir, target);
}

function exportsTarget(pkg, subpath) {
  const exportsField = pkg.exports;
  if (exportsField === null) return null;
  const isSubpathMap =
    typeof exportsField === "object" &&
    !Array.isArray(exportsField) &&
    Object.keys(exportsField).some((key) => key.startsWith("."));
  if (isSubpathMap) return subpathMapTarget(pkg.dir, exportsField, subpath);
  if (subpath !== ".") return null;
  const target = resolveTarget(exportsField);
  return target === null ? null : path.resolve(pkg.dir, target);
}

function fallbackPackageTarget(pkg, subpath) {
  if (subpath !== ".") return path.resolve(pkg.dir, "src", subpath.slice(2));
  if (typeof pkg.main === "string") return path.resolve(pkg.dir, pkg.main);
  return path.resolve(pkg.dir, "src", "index");
}

/** Exports or main fallback target for one workspace package subpath. */
function packageTarget(pkg, subpath) {
  if (pkg.exports === undefined) return fallbackPackageTarget(pkg, subpath);
  return exportsTarget(pkg, subpath);
}

/** Resolve one workspace package specifier against scanned source files. */
function resolvePackage(specifier, index, scanned) {
  for (const [name, pkg] of index) {
    let subpath;
    if (specifier === name) subpath = ".";
    else if (specifier.startsWith(`${name}/`)) subpath = `.${specifier.slice(name.length)}`;
    else continue;
    const target = packageTarget(pkg, subpath);
    if (target !== null) {
      const found = firstScanned(target, scanned);
      if (found !== null) return found;
    }
    if (pkg.exports === undefined && subpath === "." && typeof pkg.main === "string") {
      return firstScanned(path.resolve(pkg.dir, "src", "index"), scanned);
    }
    return null;
  }
  return null;
}

/** Resolve a relative or workspace-package specifier to a scanned module. */
function resolveSpecifier(specifier, fromFile, index, scanned) {
  if (specifier.startsWith(".")) {
    return firstScanned(path.resolve(path.dirname(fromFile), specifier), scanned);
  }
  return resolvePackage(specifier, index, scanned);
}

/** Runtime import declaration? Explicit type-only and all-type specifiers skip. */
function isRuntimeImport(statement) {
  const clause = statement.importClause;
  if (clause === undefined) return true;
  if (clause.isTypeOnly) return false;
  if (clause.name !== undefined) return true;
  const bindings = clause.namedBindings;
  if (bindings === undefined) return false;
  if (ts.isNamespaceImport(bindings)) return true;
  if (bindings.elements.length === 0) return true;
  return bindings.elements.some((element) => !element.isTypeOnly);
}

/** Runtime reexport declaration? Explicit type-only and all-type specifiers skip. */
function isRuntimeReexport(statement) {
  if (statement.isTypeOnly) return false;
  const clause = statement.exportClause;
  if (clause === undefined) return true;
  if (ts.isNamespaceExport(clause)) return true;
  if (clause.elements.length === 0) return true;
  return clause.elements.some((element) => !element.isTypeOnly);
}

function moduleSpecifierText(node) {
  return node !== undefined && ts.isStringLiteralLike(node) ? node.text : null;
}

function importStatementSpecifier(statement) {
  if (ts.isImportDeclaration(statement)) {
    return isRuntimeImport(statement) ? moduleSpecifierText(statement.moduleSpecifier) : null;
  }
  if (ts.isExportDeclaration(statement)) {
    if (statement.moduleSpecifier === undefined || !isRuntimeReexport(statement)) return null;
    return moduleSpecifierText(statement.moduleSpecifier);
  }
  if (ts.isImportEqualsDeclaration(statement)) {
    if (statement.isTypeOnly || !ts.isExternalModuleReference(statement.moduleReference)) {
      return null;
    }
    return moduleSpecifierText(statement.moduleReference.expression);
  }
  return null;
}

/** Specifiers of runtime static import, import-equals and reexport edges. */
function runtimeSpecifiers(file) {
  const sourceFile = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specifiers = [];
  for (const statement of sourceFile.statements) {
    const specifier = importStatementSpecifier(statement);
    if (specifier !== null) specifiers.push(specifier);
  }
  return specifiers;
}

/** Tarjan strongly connected components, deterministic by sorted node order. */
function stronglyConnectedComponents(adjacency) {
  let nextIndex = 0;
  const indices = new Map();
  const lowlinks = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];

  const connect = (node) => {
    indices.set(node, nextIndex);
    lowlinks.set(node, nextIndex);
    nextIndex += 1;
    stack.push(node);
    onStack.add(node);
    for (const neighbor of [...(adjacency.get(node) ?? [])].sort()) {
      if (!indices.has(neighbor)) {
        connect(neighbor);
        lowlinks.set(node, Math.min(lowlinks.get(node), lowlinks.get(neighbor)));
      } else if (onStack.has(neighbor)) {
        lowlinks.set(node, Math.min(lowlinks.get(node), indices.get(neighbor)));
      }
    }
    if (lowlinks.get(node) !== indices.get(node)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    components.push(component.sort());
  };

  for (const node of [...adjacency.keys()].sort()) {
    if (!indices.has(node)) connect(node);
  }
  return components;
}

/** Shortest path from `from` to `goal` restricted to `allowed`, or null. */
function shortestPath(from, goal, allowed, adjacency) {
  const queue = [[from]];
  const seen = new Set([from]);
  while (queue.length > 0) {
    const trail = queue.shift();
    const current = trail[trail.length - 1];
    for (const next of [...(adjacency.get(current) ?? [])].filter((n) => allowed.has(n)).sort()) {
      if (next === goal) return [...trail, goal];
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([...trail, next]);
    }
  }
  return null;
}

/** One representative closed path inside a strongly connected component. */
function representativeCycle(component, adjacency) {
  if (component.length === 1) return [component[0], component[0]];
  const allowed = new Set(component);
  const start = component[0];
  const allNeighbors = [...(adjacency.get(start) ?? [])].filter((n) => allowed.has(n)).sort();
  const neighbors = allNeighbors.filter((n) => n !== start);
  for (const neighbor of neighbors.length > 0 ? neighbors : allNeighbors) {
    const tail = shortestPath(neighbor, start, allowed, adjacency);
    if (tail !== null) return [start, ...tail];
  }
  return [start, start];
}

/**
 * Analyse a repository root for static runtime module cycles.
 *
 * @param {string} root repository root, or a fixture tree with the same shape
 * @returns {{ cycles: Array<{ members: string[], path: string[] }>,
 *            summary: { files: number, edges: number } }}
 */
export function analyse(root) {
  const absoluteRoot = path.resolve(root);
  const dirs = workspaceDirs(absoluteRoot);
  const files = dirs.flatMap((dir) => walk(path.join(dir, "src"))).sort();
  const scanned = new Set(files);
  const index = workspaceIndex(dirs);
  const adjacency = new Map(files.map((file) => [file, new Set()]));
  let edgeCount = 0;

  for (const file of files) {
    const targets = adjacency.get(file);
    for (const specifier of runtimeSpecifiers(file)) {
      const target = resolveSpecifier(specifier, file, index, scanned);
      if (target === null || targets.has(target)) continue;
      targets.add(target);
      edgeCount += 1;
    }
  }

  const relative = (file) => path.relative(absoluteRoot, file).split(path.sep).join("/");
  const cycles = stronglyConnectedComponents(adjacency)
    .filter(
      (component) =>
        component.length > 1 || adjacency.get(component[0])?.has(component[0]) === true,
    )
    .map((component) => ({
      members: component.map(relative).sort(),
      path: representativeCycle(component, adjacency).map(relative),
    }));

  return {
    cycles,
    summary: { files: files.length, edges: edgeCount },
  };
}

function main() {
  const result = analyse(process.cwd());
  const summary = `check-cycles: ${result.summary.files} source files, ${result.summary.edges} runtime edges`;
  if (result.cycles.length === 0) {
    process.stdout.write(`${summary}\ncheck-cycles: no runtime import cycles\n`);
    return 0;
  }
  const lines = [summary, `check-cycles: ${result.cycles.length} runtime import cycle(s) detected`];
  for (const [index, cycle] of result.cycles.entries()) {
    lines.push(`  [${index + 1}] ${cycle.path.join(" -> ")}`);
    const onPath = new Set(cycle.path);
    const extras = cycle.members.filter((member) => !onPath.has(member));
    if (extras.length > 0) lines.push(`      strongly connected: ${extras.join(", ")}`);
  }
  process.stderr.write(`${lines.join("\n")}\n`);
  return 1;
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
