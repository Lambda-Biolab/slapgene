// Behavioral tests for the runtime source cycle detector. Fixtures are
// temporary repositories shaped like the maintained `apps/*` and `packages/*`
// workspaces, with package exports, relative imports, reexports, type-only
// edges and excluded trees.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { analyse } from "./check-cycles.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-cycles.mjs");

function withFixture(files, run) {
  const root = mkdtempSync(path.join(os.tmpdir(), "check-cycles-"));
  try {
    for (const [file, content] of Object.entries(files)) {
      const full = path.join(root, file);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, `${content}\n`);
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function manifest(name, exports) {
  return JSON.stringify({ name, exports });
}

test("reports a relative runtime import cycle", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": { types: "./src/index.ts", default: "./src/index.ts" },
      }),
      "packages/alpha/src/index.ts": 'export * from "./a.js";',
      "packages/alpha/src/a.ts": 'import { b } from "./b";\nexport const a = b;',
      "packages/alpha/src/b.ts": 'import { a } from "./a.js";\nexport const b = a;',
      "packages/alpha/src/clean.ts": "export const clean = 1;",
    },
    (root) => analyse(root),
  );

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].members, [
    "packages/alpha/src/a.ts",
    "packages/alpha/src/b.ts",
  ]);
  assert.deepEqual(result.cycles[0].path, [
    "packages/alpha/src/a.ts",
    "packages/alpha/src/b.ts",
    "packages/alpha/src/a.ts",
  ]);
  assert.equal(result.summary.files, 4);
});

test("follows cross-workspace imports through package exports and subpaths", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": { types: "./src/index.ts", default: "./src/index.ts" },
        "./feature": { types: "./src/feature.ts", default: "./src/feature.ts" },
      }),
      "packages/alpha/src/index.ts": "export const alphaRoot = 1;",
      "packages/alpha/src/feature.ts":
        'import { beta } from "@fixture/beta";\nexport const feature = beta;',
      "packages/beta/package.json": manifest("@fixture/beta", {
        ".": { types: "./src/types-entry.ts", default: "./src/index.ts" },
      }),
      "packages/beta/src/types-entry.ts": "export type Beta = number;",
      "packages/beta/src/index.ts":
        'import { feature } from "@fixture/alpha/feature";\nexport const beta = feature;',
    },
    (root) => analyse(root),
  );

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].path, [
    "packages/alpha/src/feature.ts",
    "packages/beta/src/index.ts",
    "packages/alpha/src/feature.ts",
  ]);
});

test("ignores declaration-level type-only imports, type reexports and dynamic imports", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts": "export const root = 1;",
      "packages/alpha/src/a.ts": [
        'import type { B } from "./b";',
        'export type { D } from "./d";',
        'export type Lazy = typeof import("./b");',
        'export async function lazy() { return import("./b"); }',
        "export const a = 1;",
      ].join("\n"),
      "packages/alpha/src/b.ts":
        'import { a } from "./a";\nexport const b = a;\nexport type B = number;',
      "packages/alpha/src/d.ts":
        'import { a } from "./a";\nexport const d = a;\nexport type D = number;',
    },
    (root) => analyse(root),
  );

  assert.deepEqual(result.cycles, []);
});

test("keeps brace-enclosed type import specifiers as runtime edges", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts": 'export * from "./a.js";',
      "packages/alpha/src/a.ts": 'import { type B } from "./b";\nexport const a = 1;',
      "packages/alpha/src/b.ts":
        'import { a } from "./a";\nexport const b = a;\nexport type B = number;',
    },
    (root) => analyse(root),
  );

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].members, [
    "packages/alpha/src/a.ts",
    "packages/alpha/src/b.ts",
  ]);
});

test("keeps brace-enclosed type export specifiers as runtime edges", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts": 'export * from "./c.js";',
      "packages/alpha/src/c.ts": 'export { type D } from "./d";\nexport const c = 1;',
      "packages/alpha/src/d.ts":
        'import { c } from "./c";\nexport const d = c;\nexport type D = number;',
    },
    (root) => analyse(root),
  );

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].members, [
    "packages/alpha/src/c.ts",
    "packages/alpha/src/d.ts",
  ]);
});

test("keeps a mixed value-and-type import as a runtime edge", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts": 'export * from "./a.js";',
      "packages/alpha/src/a.ts": 'import { type B, value } from "./b";\nexport const a = value;',
      "packages/alpha/src/b.ts":
        'import { a } from "./a";\nexport const b = a;\nexport type B = number;',
    },
    (root) => analyse(root),
  );

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].members, [
    "packages/alpha/src/a.ts",
    "packages/alpha/src/b.ts",
  ]);
});

test("follows runtime reexports and ignores type-only reexports", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts": [
        'export * from "./b";',
        'export { value } from "./c";',
        'export * as ns from "./d";',
        'export type { T } from "./e";',
      ].join("\n"),
      "packages/alpha/src/b.ts": 'import { root } from "./index";\nexport const b = root;',
      "packages/alpha/src/c.ts": 'import { root } from "./index";\nexport const value = root;',
      "packages/alpha/src/d.ts": 'import { root } from "./index";\nexport const d = root;',
      "packages/alpha/src/e.ts":
        'import { root } from "./index";\nexport const e = root;\nexport type T = number;',
    },
    (root) => analyse(root),
  );

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].members, [
    "packages/alpha/src/b.ts",
    "packages/alpha/src/c.ts",
    "packages/alpha/src/d.ts",
    "packages/alpha/src/index.ts",
  ]);
});

test("excludes vendor, build and test sources from the graph", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts":
        'import { vendorA } from "./vendor/a";\nexport const root = vendorA;',
      "packages/alpha/src/clean.ts": "export const clean = 1;",
      "packages/alpha/src/vendor/a.ts": 'import { b } from "./b";\nexport const vendorA = b;',
      "packages/alpha/src/vendor/b.ts": 'import { vendorA } from "./a";\nexport const b = vendorA;',
      "packages/alpha/src/build/a.ts": 'import { b } from "./b";\nexport const buildA = b;',
      "packages/alpha/src/build/b.ts": 'import { buildA } from "./a";\nexport const b = buildA;',
      "packages/alpha/src/left.test.ts":
        'import { right } from "./right.test";\nexport const left = right;',
      "packages/alpha/src/right.test.ts":
        'import { left } from "./left.test";\nexport const right = left;',
      "packages/alpha/src/__tests__/a.ts": 'import { b } from "./b";\nexport const a = b;',
      "packages/alpha/src/__tests__/b.ts": 'import { a } from "./a";\nexport const b = a;',
    },
    (root) => analyse(root),
  );

  assert.deepEqual(result.cycles, []);
  assert.equal(result.summary.files, 2);
});

test("reports a self-importing module as a cycle", () => {
  const result = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts":
        'import { index } from "./index";\nexport const value = index;',
    },
    (root) => analyse(root),
  );

  assert.equal(result.cycles.length, 1);
  assert.deepEqual(result.cycles[0].path, [
    "packages/alpha/src/index.ts",
    "packages/alpha/src/index.ts",
  ]);
});

test("CLI fails on a runtime cycle and passes on a clean graph", () => {
  const cyclic = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts": 'import { b } from "./b";\nexport const root = b;',
      "packages/alpha/src/b.ts": 'import { root } from "./index";\nexport const b = root;',
    },
    (root) => spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" }),
  );
  assert.equal(cyclic.status, 1);
  assert.match(cyclic.stdout + cyclic.stderr, /packages\/alpha\/src\/index\.ts/);
  assert.match(cyclic.stdout + cyclic.stderr, /packages\/alpha\/src\/b\.ts/);
  assert.match(cyclic.stdout + cyclic.stderr, /cycle/i);

  const clean = withFixture(
    {
      "packages/alpha/package.json": manifest("@fixture/alpha", {
        ".": "./src/index.ts",
      }),
      "packages/alpha/src/index.ts": "export const root = 1;",
    },
    (root) => spawnSync(process.execPath, [SCRIPT], { cwd: root, encoding: "utf8" }),
  );
  assert.equal(clean.status, 0);
  assert.match(clean.stdout + clean.stderr, /no runtime import cycles/i);
});
