/**
 * Dependency-boundary and import-cycle gate.
 *
 * The layering rules this file enforces are described in CONTRIBUTING.md and
 * were, until now, checked by review attention only. The single existing
 * boundary test, `packages/core/test/import-rules.test.ts`, guards one package.
 * This gate walks the source trees that make up the product and fails on the
 * four runtime rules, then records the type-only cycles it can see separately:
 *
 * 1. No package imports the application (`apps/` or `@slapgene/desktop`).
 * 2. The renderer never reaches Electron, a Node builtin or the main process;
 *    the preload bridge is the only channel.
 * 3. `packages/core` never sits inside a runtime import cycle. The other half
 *    of "core stays platform-free", the forbidden-import set, is already
 *    asserted by `packages/core/test/import-rules.test.ts`; this test covers
 *    the half a per-package scan cannot see.
 * 4. No runtime import cycle across `apps/desktop/src` and
 *    `packages/<name>/src`, with the shortest cycle path printed per entry.
 * 5. Type-only cycles are erased at build time, so they are reported on their
 *    own and checked against a recorded baseline instead of failing the runtime
 *    rule. Every tracked entry carries a written reason below; a new cycle
 *    changes the reported list, which fails until someone either breaks it or
 *    records it here deliberately.
 *
 * Parsing is syntactic: `ts.createSourceFile`, no type checker, no dependency.
 * Imports are edges only when the specifier is relative and resolves to another
 * scanned file; a workspace package specifier such as `@slapgene/core` is not
 * resolved, so a cycle closed through package names is out of scope here (the
 * package manifests carry no cycles of their own).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const APPS_ROOT = join(REPO_ROOT, "apps");
const DESKTOP_SRC = join(APPS_ROOT, "desktop", "src");
const RENDERER_SRC = join(DESKTOP_SRC, "renderer");
const MAIN_SRC = join(DESKTOP_SRC, "main");
const PACKAGES_ROOT = join(REPO_ROOT, "packages");
const CORE_SRC = join(PACKAGES_ROOT, "core", "src");

const RULE_PACKAGE_TO_APP = "no package may import the application (apps/ or @slapgene/desktop)";
const RULE_RENDERER_SANDBOX =
  "the renderer may reach the main process only through the preload bridge";
const RULE_RUNTIME_CYCLE = "no runtime import cycle";

interface TrackedCycle {
  /** Rendered exactly as the gate reports it: `a.ts -> b.ts -> a.ts`. */
  readonly path: string;
  readonly reason: string;
}

/**
 * Type-only cycles that exist in the tree and are recorded rather than fixed.
 * The count is derived from this list, so an exception can never be a silent
 * change to a number: adding an entry means naming the path and the reason.
 */
const TRACKED_TYPE_ONLY_CYCLES: readonly TrackedCycle[] = [];

interface ImportRef {
  readonly specifier: string;
  readonly typeOnly: boolean;
  readonly line: number;
}

interface SourceUnit {
  readonly file: string;
  readonly imports: readonly ImportRef[];
}

interface Edge {
  readonly from: string;
  readonly to: string;
  readonly specifier: string;
  readonly typeOnly: boolean;
}

const NODE_BUILTINS = new Set(builtinModules.map((name) => name.replace(/^node:/u, "")));

function isScannedFile(name: string): boolean {
  if (!name.endsWith(".ts") && !name.endsWith(".tsx")) return false;
  if (name.endsWith(".d.ts")) return false;
  return !name.includes(".test.") && !name.includes(".spec.");
}

function walk(directory: string): readonly string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return entry.name === "vendor" ? [] : walk(join(directory, entry.name));
    }
    return isScannedFile(entry.name) ? [join(directory, entry.name)] : [];
  });
}

function sourceRoots(): readonly string[] {
  const packageRoots = readdirSync(PACKAGES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(PACKAGES_ROOT, entry.name, "src"))
    .filter((directory) => existsSync(directory));
  return [DESKTOP_SRC, ...packageRoots];
}

function importRef(
  specifier: string,
  typeOnly: boolean,
  node: ts.Node,
  source: ts.SourceFile,
): ImportRef {
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { specifier, typeOnly, line: line + 1 };
}

/** A named import or export list whose every element is marked `type`. */
function onlyTypeSpecifiers(named: ts.NamedImportBindings | ts.NamedExportBindings): boolean {
  if (!ts.isNamedImports(named) && !ts.isNamedExports(named)) return false;
  return named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly);
}

function importDeclarationIsTypeOnly(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  if (clause.name !== undefined) return false;
  return clause.namedBindings !== undefined && onlyTypeSpecifiers(clause.namedBindings);
}

function exportDeclarationIsTypeOnly(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  return node.exportClause !== undefined && onlyTypeSpecifiers(node.exportClause);
}

function isRequireCall(node: ts.CallExpression): boolean {
  return ts.isIdentifier(node.expression) && node.expression.text === "require";
}

function isDynamicImport(node: ts.CallExpression): boolean {
  return node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

/** The specifier of a `require("...")` or `import("...")` call, else null. */
function callSpecifier(node: ts.CallExpression): string | null {
  if (!isRequireCall(node) && !isDynamicImport(node)) return null;
  const [argument] = node.arguments;
  return argument !== undefined && ts.isStringLiteral(argument) ? argument.text : null;
}

/** The specifier and erasure of a static import or re-export, else null. */
function declarationSpecifier(node: ts.Node): { specifier: string; typeOnly: boolean } | null {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    return { specifier: node.moduleSpecifier.text, typeOnly: importDeclarationIsTypeOnly(node) };
  }
  if (
    ts.isExportDeclaration(node) &&
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    return { specifier: node.moduleSpecifier.text, typeOnly: exportDeclarationIsTypeOnly(node) };
  }
  return null;
}

function collectImports(source: ts.SourceFile): readonly ImportRef[] {
  const imports: ImportRef[] = [];
  const visit = (node: ts.Node): void => {
    const declaration = declarationSpecifier(node);
    if (declaration !== null) {
      imports.push(importRef(declaration.specifier, declaration.typeOnly, node, source));
    } else if (ts.isCallExpression(node)) {
      const specifier = callSpecifier(node);
      if (specifier !== null) imports.push(importRef(specifier, false, node, source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return imports;
}

function scanSourceTrees(): readonly SourceUnit[] {
  return sourceRoots()
    .flatMap(walk)
    .sort()
    .map((file) => {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      return { file, imports: collectImports(source) };
    });
}

/**
 * Resolve a relative specifier against the scanned set.
 *
 * The codebase imports emitted-Extension style (`./x.js` for `./x.ts`) with
 * `moduleResolution: Bundler`, so both the extension as written and the
 * TypeScript spelling are tried before giving up.
 */
function resolveSourceFile(
  fromFile: string,
  specifier: string,
  scanned: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), specifier);
  const stem = base.replace(/(?:\.mjs|\.cjs|\.jsx?|\.tsx?)$/u, "");
  const candidates = [
    base,
    `${stem}.ts`,
    `${stem}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  return candidates.find((candidate) => scanned.has(candidate)) ?? null;
}

/** One edge per file pair; a value import wins over a type-only one. */
function buildEdges(units: readonly SourceUnit[], scanned: ReadonlySet<string>): readonly Edge[] {
  const edges = new Map<string, Edge>();
  for (const unit of units) {
    for (const ref of unit.imports) {
      const target = resolveSourceFile(unit.file, ref.specifier, scanned);
      if (target === null) continue;
      const key = `${unit.file}\u0000${target}`;
      const previous = edges.get(key);
      edges.set(key, {
        from: unit.file,
        to: target,
        specifier: ref.specifier,
        typeOnly: (previous?.typeOnly ?? true) && ref.typeOnly,
      });
    }
  }
  return [...edges.values()];
}

function adjacencyOf(
  nodes: readonly string[],
  edges: readonly Edge[],
  includeTypeOnly: boolean,
): ReadonlyMap<string, readonly string[]> {
  const adjacency = new Map<string, string[]>(nodes.map((node): [string, string[]] => [node, []]));
  for (const edge of edges) {
    if (edge.typeOnly && !includeTypeOnly) continue;
    adjacency.get(edge.from)?.push(edge.to);
  }
  return adjacency;
}

/** Tarjan's strongly connected components, one array per component. */
function stronglyConnected(
  adjacency: ReadonlyMap<string, readonly string[]>,
): readonly (readonly string[])[] {
  const indices = new Map<string, number>();
  const lowLinks = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const components: string[][] = [];
  let next = 0;

  const connect = (node: string): void => {
    indices.set(node, next);
    lowLinks.set(node, next);
    next += 1;
    stack.push(node);
    onStack.add(node);
    for (const successor of adjacency.get(node) ?? []) {
      if (!indices.has(successor)) {
        connect(successor);
        lowLinks.set(node, Math.min(lowLinks.get(node) ?? 0, lowLinks.get(successor) ?? 0));
      } else if (onStack.has(successor)) {
        lowLinks.set(node, Math.min(lowLinks.get(node) ?? 0, indices.get(successor) ?? 0));
      }
    }
    if (lowLinks.get(node) === indices.get(node)) {
      components.push(drain(node, stack, onStack));
    }
  };

  for (const node of adjacency.keys()) {
    if (!indices.has(node)) connect(node);
  }
  return components;
}

function drain(node: string, stack: string[], onStack: Set<string>): string[] {
  const component: string[] = [];
  let member = stack.pop();
  while (member !== undefined) {
    onStack.delete(member);
    component.push(member);
    if (member === node) break;
    member = stack.pop();
  }
  return component;
}

function hasSelfEdge(
  component: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): boolean {
  if (component.length !== 1) return false;
  const [only] = component;
  return only !== undefined && (adjacency.get(only) ?? []).includes(only);
}

function chainTo(
  start: string,
  end: string,
  parents: ReadonlyMap<string, string>,
): readonly string[] {
  const chain = [end];
  let cursor = end;
  while (cursor !== start) {
    const parent = parents.get(cursor);
    if (parent === undefined) return [];
    chain.unshift(parent);
    cursor = parent;
  }
  return chain;
}

/** Breadth-first, so the loop found through `start` is the shortest one. */
function shortestLoopThrough(
  start: string,
  members: ReadonlySet<string>,
  adjacency: ReadonlyMap<string, readonly string[]>,
): readonly string[] | null {
  const parents = new Map<string, string>();
  const seen = new Set([start]);
  const queue: string[] = [start];
  while (queue.length > 0) {
    const node = queue.shift();
    if (node === undefined) break;
    for (const successor of adjacency.get(node) ?? []) {
      if (!members.has(successor)) continue;
      if (successor === start) return [...chainTo(start, node, parents), start];
      if (seen.has(successor)) continue;
      seen.add(successor);
      parents.set(successor, node);
      queue.push(successor);
    }
  }
  return null;
}

function shortestCycle(
  component: readonly string[],
  adjacency: ReadonlyMap<string, readonly string[]>,
): readonly string[] {
  const members = new Set(component);
  let best: readonly string[] | null = null;
  for (const start of component) {
    const candidate = shortestLoopThrough(start, members, adjacency);
    if (candidate !== null && (best === null || candidate.length < best.length)) {
      best = candidate;
    }
  }
  return best ?? [];
}

function compareCycles(left: readonly string[], right: readonly string[]): number {
  return left.join(" -> ").localeCompare(right.join(" -> "));
}

function cyclesIn(
  adjacency: ReadonlyMap<string, readonly string[]>,
): readonly (readonly string[])[] {
  return stronglyConnected(adjacency)
    .filter((component) => component.length > 1 || hasSelfEdge(component, adjacency))
    .map((component) => shortestCycle(component, adjacency))
    .sort(compareCycles);
}

/**
 * Cycles that exist only because a type-only edge closes them: the full graph
 * has a cycle, the runtime graph does not. A component whose runtime groups are
 * already cyclic is a runtime cycle and is reported by the other test instead.
 */
function typeOnlyCycles(
  nodes: readonly string[],
  edges: readonly Edge[],
): readonly (readonly string[])[] {
  const runtime = adjacencyOf(nodes, edges, false);
  const complete = adjacencyOf(nodes, edges, true);
  const groupOf = new Map<string, number>();
  const cyclicGroups = new Set<number>();
  stronglyConnected(runtime).forEach((component, index) => {
    for (const node of component) groupOf.set(node, index);
    if (component.length > 1 || hasSelfEdge(component, runtime)) cyclicGroups.add(index);
  });
  return stronglyConnected(complete)
    .filter((component) => component.length > 1 || hasSelfEdge(component, complete))
    .filter((component) => component.every((node) => !cyclicGroups.has(groupOf.get(node) ?? -1)))
    .map((component) => shortestCycle(component, complete))
    .sort(compareCycles);
}

function display(file: string): string {
  return relative(REPO_ROOT, file).split(sep).join("/");
}

function renderCycle(path: readonly string[]): string {
  return path.map(display).join(" -> ");
}

function isUnder(file: string, directory: string): boolean {
  return file === directory || file.startsWith(`${directory}${sep}`);
}

function isNodeBuiltin(specifier: string): boolean {
  return specifier.startsWith("node:") || NODE_BUILTINS.has(specifier);
}

const UNITS = scanSourceTrees();
const FILES = UNITS.map((unit) => unit.file);
const SCANNED = new Set(FILES);
const EDGES = buildEdges(UNITS, SCANNED);
const RUNTIME_CYCLES = cyclesIn(adjacencyOf(FILES, EDGES, false));
const TYPE_ONLY_CYCLES = typeOnlyCycles(FILES, EDGES);

type Scope = (unit: SourceUnit) => boolean;
type ReasonFor = (unit: SourceUnit, ref: ImportRef) => string | null;

function violationsIn(scope: Scope, reasonFor: ReasonFor, rule: string): readonly string[] {
  const violations: string[] = [];
  for (const unit of UNITS) {
    if (!scope(unit)) continue;
    for (const ref of unit.imports) {
      const reason = reasonFor(unit, ref);
      if (reason === null) continue;
      violations.push(
        `${display(unit.file)}:${ref.line} imports "${ref.specifier}" [${rule}] ${reason}`,
      );
    }
  }
  return violations.sort();
}

function applicationImportReason(unit: SourceUnit, ref: ImportRef): string | null {
  const { specifier } = ref;
  if (specifier === "@slapgene/desktop" || specifier.startsWith("@slapgene/desktop/")) {
    return "a package must not depend on the desktop application";
  }
  const target = resolveSourceFile(unit.file, specifier, SCANNED);
  return target !== null && isUnder(target, APPS_ROOT)
    ? "a package must not reach into apps/"
    : null;
}

function rendererImportReason(unit: SourceUnit, ref: ImportRef): string | null {
  const { specifier } = ref;
  if (specifier === "electron" || specifier.startsWith("electron/")) {
    return "the renderer has no Electron access";
  }
  if (isNodeBuiltin(specifier)) {
    return "the renderer has no Node builtin access";
  }
  const target = resolveSourceFile(unit.file, specifier, SCANNED);
  if (target !== null && isUnder(target, MAIN_SRC)) {
    return "the renderer must not import a main-process module";
  }
  return /^(?:\.\.\/)+main\//u.test(specifier)
    ? "the renderer must not import a main-process module"
    : null;
}

describe("import boundaries", () => {
  it("sees a source file in every tree it guards", () => {
    const roots = sourceRoots();
    expect(roots.length).toBeGreaterThan(1);
    for (const root of roots) {
      expect(
        FILES.some((file) => isUnder(file, root)),
        `no scanned file under ${display(root)}`,
      ).toBe(true);
    }
  });

  it("keeps every package independent of the application", () => {
    const violations = violationsIn(
      (unit) => isUnder(unit.file, PACKAGES_ROOT),
      applicationImportReason,
      RULE_PACKAGE_TO_APP,
    );
    expect(violations, "rule 1: no package may import apps/ or @slapgene/desktop").toEqual([]);
  });

  it("keeps the renderer out of Electron, Node and the main process", () => {
    const violations = violationsIn(
      (unit) => isUnder(unit.file, RENDERER_SRC),
      rendererImportReason,
      RULE_RENDERER_SANDBOX,
    );
    expect(
      violations,
      "rule 2: the renderer may reach the main process only through preload",
    ).toEqual([]);
  });

  it("keeps packages/core out of every runtime import cycle", () => {
    // The forbidden-import half of "core stays platform-free" is asserted by
    // `packages/core/test/import-rules.test.ts`; this test asserts the half
    // that a single-package scan cannot see.
    const violations = RUNTIME_CYCLES.filter((path) =>
      path.some((file) => isUnder(file, CORE_SRC)),
    ).map(renderCycle);
    expect(violations, "rule 3: packages/core must not sit inside a runtime cycle").toEqual([]);
  });

  it("has no runtime import cycle", () => {
    const violations = RUNTIME_CYCLES.map(renderCycle);
    expect(violations, `rule 4: ${RULE_RUNTIME_CYCLE}, shortest path per cycle`).toEqual([]);
  });

  it("records type-only cycles against the baseline instead of failing them", () => {
    const reported = TYPE_ONLY_CYCLES.map(renderCycle).sort();
    const tracked = TRACKED_TYPE_ONLY_CYCLES.map((entry) => entry.path).sort();
    const recorded = TRACKED_TYPE_ONLY_CYCLES.map(
      (entry) => `${entry.path}\n  reason: ${entry.reason}`,
    ).join("\n");
    const detail =
      "rule 5: type-only cycles are erased at build time, so they are recorded here, not " +
      "failed by the runtime rule. Reported cycles:\n" +
      `${reported.join("\n")}\n` +
      `Recorded cycles:\n${recorded}\n` +
      "Record a new cycle only by adding an entry with a written reason, and never by " +
      "deleting this check.";
    expect(reported, detail).toHaveLength(tracked.length);
    expect(reported, detail).toEqual(tracked);
  });
});
