// Tests for the change-aware CI path and workspace classifier.
//
// The pure cases exercise classification directly against the committed
// workspace manifests. The CLI cases build throwaway Git repositories and
// prove the target files are actually detected from the diff.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ELECTRON_SMOKE_SPECS,
  buildWorkspaceGraph,
  classifyPaths,
  discoverWorkspaces,
} from "./classify.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(REPO_ROOT, "scripts/ci/classify.mjs");
const GRAPH = buildWorkspaceGraph(REPO_ROOT);
const ALL_PRODUCT = GRAPH.maintained;
const tempDirs = [];

after(() => {
  for (const directory of tempDirs) rmSync(directory, { recursive: true, force: true });
});

function workspaceDirs(result) {
  return result.workspaces.map((workspace) => workspace.directory);
}

function expectedTargets({ includeMacosX64 = false } = {}) {
  const targets = [
    { os: "ubuntu-24.04", platform: "linux", arch: "x64" },
    { os: "ubuntu-24.04-arm", platform: "linux", arch: "arm64" },
    { os: "windows-latest", platform: "win32", arch: "x64" },
    { os: "macos-latest", platform: "darwin", arch: "arm64" },
  ];
  if (includeMacosX64) {
    targets.splice(3, 0, { os: "macos-latest", platform: "darwin", arch: "x64" });
  }
  return targets;
}

function repoWithFiles(files) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "ci-classify-"));
  tempDirs.push(directory);
  git(directory, "init", "-b", "main");
  git(directory, "config", "user.email", "test@example.com");
  git(directory, "config", "user.name", "test");
  git(directory, "config", "commit.gpgsign", "false");
  for (const [file, content] of Object.entries(files)) write(directory, file, content);
  git(directory, "add", "-A");
  git(directory, "commit", "-m", "base");
  return { directory, base: git(directory, "rev-parse", "HEAD") };
}

function cleanGitEnv(source = process.env) {
  const env = { ...source };
  const local = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" });
  if (local.status === 0) {
    for (const name of local.stdout.trim().split("\n").filter(Boolean)) delete env[name];
  }
  for (const name of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_/.test(name)) delete env[name];
  }
  return env;
}

function git(directory, ...args) {
  const result = spawnSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    env: cleanGitEnv(),
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(directory, relative, content = "x\n") {
  const file = path.join(directory, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function commitChange(directory, change) {
  change(directory);
  git(directory, "add", "-A");
  git(directory, "commit", "-m", "change");
  return git(directory, "rev-parse", "HEAD");
}

function runClassifier(directory, args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, "--root", directory, ...args], {
    cwd: directory,
    encoding: "utf8",
    env: { ...cleanGitEnv(), ...env },
  });
}

const MINI_WORKSPACES = {
  "package.json": `${JSON.stringify(
    {
      name: "ci-fixture",
      private: true,
      workspaces: ["apps/*", "packages/*"],
    },
    null,
    2,
  )}\n`,
  "packages/core/package.json": `${JSON.stringify(
    {
      name: "@fixture/core",
      scripts: { typecheck: "tsc", test: "vitest" },
    },
    null,
    2,
  )}\n`,
  "packages/formats/package.json": `${JSON.stringify(
    {
      name: "@fixture/formats",
      scripts: { typecheck: "tsc", test: "vitest" },
      dependencies: { "@fixture/core": "*" },
    },
    null,
    2,
  )}\n`,
  "packages/science/package.json": `${JSON.stringify(
    {
      name: "@fixture/science",
      scripts: { typecheck: "tsc", test: "vitest" },
      dependencies: { "@fixture/core": "*" },
    },
    null,
    2,
  )}\n`,
  "packages/ove-adapter/package.json": `${JSON.stringify(
    {
      name: "@fixture/ove-adapter",
      scripts: { typecheck: "tsc", test: "vitest" },
      dependencies: { "@fixture/core": "*", "@fixture/science": "*" },
    },
    null,
    2,
  )}\n`,
  "packages/ui/package.json": `${JSON.stringify(
    {
      name: "@fixture/ui",
      scripts: { typecheck: "tsc" },
    },
    null,
    2,
  )}\n`,
  "apps/desktop/package.json": `${JSON.stringify(
    {
      name: "@fixture/desktop",
      scripts: { typecheck: "tsc", test: "vitest" },
      dependencies: {
        "@fixture/core": "*",
        "@fixture/formats": "*",
        "@fixture/ove-adapter": "*",
        "@fixture/science": "*",
        "@fixture/ui": "*",
      },
    },
    null,
    2,
  )}\n`,
  "README.md": "# Fixture\n",
  "docs/guide.md": "# Guide\n",
  "packages/formats/src/index.ts": "export const value = 1;\n",
  "apps/desktop/src/main.ts": "export const app = true;\n",
};

function miniRepo() {
  const repo = repoWithFiles(MINI_WORKSPACES);
  return repo;
}

test("discovers the committed maintained product workspaces", () => {
  const directories = discoverWorkspaces(REPO_ROOT).map((workspace) => workspace.directory);
  for (const expected of [
    "apps/desktop",
    "packages/core",
    "packages/formats",
    "packages/ove-adapter",
    "packages/science",
    "packages/ui",
  ]) {
    assert.ok(directories.includes(expected), expected);
  }
  assert.deepEqual([...ALL_PRODUCT].sort(), [
    "apps/desktop",
    "packages/core",
    "packages/formats",
    "packages/ove-adapter",
    "packages/science",
    "packages/ui",
    "web/ove/packages/ui",
  ]);
});

test("docs-only changes select the docs tier and no workspaces", () => {
  const result = classifyPaths(["README.md", "docs/rewrite/baseline.md"], GRAPH);
  assert.equal(result.scope, "docs");
  assert.equal(result.docsOnly, true);
  assert.equal(result.broad, false);
  assert.deepEqual(workspaceDirs(result), []);
  assert.equal(result.electronSmoke, false);
  assert.deepEqual(result.electronSpecs, []);
  assert.equal(result.packageVerify, false);
});

test("licence, notice, SBOM, generated text, packaging and workflow files are not docs-only", () => {
  for (const file of [
    "LICENSE",
    "NOTICE",
    "THIRD-PARTY-LICENSE-TEXTS.txt",
    "THIRD-PARTY-NOTICES.md",
    "SECURITY.md",
    "docs/sbom-npm.cdx.json",
    "docs/rewrite/sbom-ove.cdx.json",
    "docs/rewrite/third-party-notices.md",
    "assets/slapgene/icon.png",
    "apps/desktop/packaging/linux/slapgene.apparmor",
    ".github/workflows/ci.yml",
  ]) {
    const result = classifyPaths([file], GRAPH);
    assert.equal(result.docsOnly, false, file);
    assert.equal(result.broad, true, file);
    assert.deepEqual(workspaceDirs(result).sort(), [...ALL_PRODUCT].sort(), file);
    assert.equal(result.electronSmoke, true, file);
  }
});

test("package verification follows desktop, package, licence and asset paths", () => {
  for (const file of [
    "apps/desktop/src/main/main.ts",
    "apps/desktop/package.json",
    "apps/desktop/packaging/linux/slapgene.apparmor",
    "packages/formats/src/index.ts",
    "packages/core/src/authority.ts",
    "web/ove/packages/ui/src/index.js",
    "assets/slapgene/icon.png",
    "LICENSE",
    "NOTICE",
    "THIRD-PARTY-LICENSE-TEXTS.txt",
    "THIRD-PARTY-NOTICES.md",
    "docs/sbom-npm.cdx.json",
    "docs/rewrite/third-party-notices.md",
    "package.json",
    "package-lock.json",
    "scripts/rewrite/generate-license-texts.mjs",
  ]) {
    assert.equal(classifyPaths([file], GRAPH).packageVerify, true, file);
  }
  for (const file of [
    "README.md",
    "docs/rewrite/baseline.md",
    ".github/workflows/ci.yml",
    "scripts/ci/classify.mjs",
    "tests/rewrite/science/test_golden.py",
  ]) {
    assert.equal(classifyPaths([file], GRAPH).packageVerify, false, file);
  }
});

test("ordinary source, test and test-tooling changes select four targets without macOS x64", () => {
  for (const file of [
    "apps/desktop/src/main/main.ts",
    "apps/desktop/test/e2e/about.spec.ts",
    "packages/formats/src/index.ts",
    "packages/science/test/cloning.test.ts",
    "packages/core/src/authority.ts",
    "tests/rewrite/science/test_golden.py",
    "packages/formats/vitest.config.ts",
    "packages/core/vitest.config.ts",
    "apps/desktop/vitest.config.mts",
    "apps/desktop/playwright.config.ts",
    "apps/desktop/tsconfig.test.json",
    "apps/desktop/tsconfig.test.renderer.json",
    "apps/desktop/test/perf/tsconfig.json",
    "apps/desktop/test/fixtures/package.json",
    "vitest.mutation.config.ts",
    "vitest.mutation.core.config.ts",
    "vitest.mutation.formats.config.ts",
    "eslint.config.mjs",
    ".prettierrc.json",
    "stryker.conf.json",
  ]) {
    const result = classifyPaths([file], GRAPH);
    assert.equal(result.docsOnly, false, file);
    assert.deepEqual(result.platformTargets, expectedTargets(), file);
    assert.equal(
      result.platformTargets.some(
        (target) => target.platform === "darwin" && target.arch === "x64",
      ),
      false,
      file,
    );
  }
});

test("packaging input changes include the macOS x64 target", () => {
  for (const file of [
    "apps/desktop/scripts/package.mjs",
    "apps/desktop/scripts/build-electron.mjs",
    "apps/desktop/packaging/linux/slapgene.apparmor",
    "apps/desktop/package.json",
    "apps/desktop/tsconfig.node.json",
    "apps/desktop/vite.config.mts",
    "web/ove/vite.config.ts",
    "web/ove/vite.react.config.ts",
    "Makefile",
    "tsconfig.base.json",
    "packages/formats/package.json",
    "package.json",
    "package-lock.json",
    "assets/slapgene/icon.png",
    "LICENSE",
    "NOTICE",
    "THIRD-PARTY-LICENSE-TEXTS.txt",
    "THIRD-PARTY-NOTICES.md",
    "docs/sbom-npm.cdx.json",
    "docs/rewrite/third-party-notices.md",
    "web/ove/LICENSE",
    "web/ove/VENDORED-SOURCE.json",
    ".github/workflows/ci.yml",
    "scripts/ci/classify.mjs",
    "scripts/rewrite/generate-license-texts.mjs",
    "scripts/rewrite/license-evidence.json",
    "scripts/rewrite/license-evidence/jsondiffpatch-0.7.7.txt",
    "scripts/rewrite/license-evidence.mjs",
  ]) {
    const result = classifyPaths([file], GRAPH);
    assert.deepEqual(result.platformTargets, expectedTargets({ includeMacosX64: true }), file);
  }
});

test("mixed test tooling and a packaging input select all five platform targets", () => {
  const mixed = classifyPaths(
    ["packages/formats/vitest.config.ts", "apps/desktop/playwright.config.ts", "package.json"],
    GRAPH,
  );
  assert.deepEqual(mixed.platformTargets, expectedTargets({ includeMacosX64: true }));
  const testOnlyMixed = classifyPaths(
    ["packages/formats/vitest.config.ts", "apps/desktop/playwright.config.ts"],
    GRAPH,
  );
  assert.deepEqual(testOnlyMixed.platformTargets, expectedTargets());
});

test("uncertain and manual classifications select all five platform targets", () => {
  const full = expectedTargets({ includeMacosX64: true });
  assert.deepEqual(classifyPaths([], GRAPH).platformTargets, full);
  assert.deepEqual(
    classifyPaths(["docs/guide.md"], GRAPH, { baseUsable: false }).platformTargets,
    full,
  );
  assert.deepEqual(classifyPaths(["mystery/unknown.bin"], GRAPH).platformTargets, full);
  const { directory } = miniRepo();
  const outputPath = path.join(directory, "manual-output.txt");
  writeFileSync(outputPath, "");
  const manual = runClassifier(directory, ["--all-platforms", "--json", "--github-output"], {
    GITHUB_OUTPUT: outputPath,
  });
  assert.equal(manual.status, 0, manual.stderr);
  const parsed = JSON.parse(manual.stdout);
  assert.equal(parsed.broad, true);
  assert.deepEqual(parsed.platformTargets, full);
  assert.match(readFileSync(outputPath, "utf8"), /^include_macos_x64=true$/m);
});

test("docs-only changes keep baseline platform targets and skip the job", () => {
  const result = classifyPaths(["README.md", "docs/rewrite/baseline.md"], GRAPH);
  assert.equal(result.scope, "docs");
  assert.equal(result.docsOnly, true);
  assert.deepEqual(result.platformTargets, expectedTargets());
});

test("root lock, global config, security and unknown paths select every maintained workspace", () => {
  for (const file of [
    "package-lock.json",
    "package.json",
    "Makefile",
    "tsconfig.base.json",
    "eslint.config.mjs",
    ".prettierrc.json",
    ".pre-commit-config.yaml",
    ".detect-secrets-excludes",
    "scripts/lint.mjs",
    "mystery/unknown.bin",
    "docs/rewrite/baseline-manifest.json",
  ]) {
    const result = classifyPaths([file], GRAPH);
    assert.equal(result.docsOnly, false, file);
    assert.equal(result.broad, true, file);
    assert.deepEqual(workspaceDirs(result).sort(), [...ALL_PRODUCT].sort(), file);
    assert.equal(result.electronSmoke, true, file);
  }
});

test("shared core and vendored OVE source select broad validation", () => {
  for (const file of ["packages/core/src/authority.ts", "web/ove/packages/ui/src/index.js"]) {
    const result = classifyPaths([file], GRAPH);
    assert.equal(result.broad, true, file);
    assert.deepEqual(workspaceDirs(result).sort(), [...ALL_PRODUCT].sort(), file);
  }
});

test("affected workspaces propagate to transitive dependents", () => {
  const cases = [
    ["packages/formats/src/index.ts", ["apps/desktop", "packages/formats"]],
    [
      "packages/science/src/cloning.ts",
      ["apps/desktop", "packages/ove-adapter", "packages/science"],
    ],
    ["packages/ove-adapter/src/surface.tsx", ["apps/desktop", "packages/ove-adapter"]],
    ["packages/ui/src/primitives.tsx", ["apps/desktop", "packages/ui"]],
    ["apps/desktop/src/main.ts", ["apps/desktop"]],
    ["packages/formats/package.json", ["apps/desktop", "packages/formats"]],
  ];
  for (const [file, expected] of cases) {
    const result = classifyPaths([file], GRAPH);
    assert.equal(result.scope, "affected", file);
    assert.deepEqual(workspaceDirs(result), expected, file);
    assert.equal(result.electronSmoke, true, file);
    assert.deepEqual(result.electronSpecs, ELECTRON_SMOKE_SPECS, file);
    assert.equal(result.packageVerify, true, file);
  }
});

test("historical tests/rewrite paths select broad validation without becoming product code", () => {
  const result = classifyPaths(["tests/rewrite/science/test_golden.py"], GRAPH);
  assert.equal(result.broad, true);
  assert.deepEqual(workspaceDirs(result).sort(), [...ALL_PRODUCT].sort());
  assert.equal(
    workspaceDirs(result).some((directory) => directory.includes("tests/rewrite")),
    false,
  );
});

test("mixed documentation and product changes run the affected product tier", () => {
  const result = classifyPaths(["docs/guide.md", "packages/formats/src/index.ts"], GRAPH);
  assert.equal(result.docsOnly, false);
  assert.equal(result.broad, false);
  assert.deepEqual(workspaceDirs(result), ["apps/desktop", "packages/formats"]);
  assert.equal(result.packageVerify, true);
});

test("empty changes and an unusable base fail broad with package verification", () => {
  const empty = classifyPaths([], GRAPH);
  assert.equal(empty.broad, true);
  assert.equal(empty.packageVerify, true);
  const missingBase = classifyPaths(["docs/guide.md"], GRAPH, { baseUsable: false });
  assert.equal(missingBase.docsOnly, false);
  assert.equal(missingBase.broad, true);
  assert.equal(missingBase.packageVerify, true);
  assert.deepEqual(workspaceDirs(missingBase).sort(), [...ALL_PRODUCT].sort());
});

test("CLI detects changed target files in a real diff and reports docs-only", () => {
  const { directory, base } = miniRepo();
  commitChange(directory, (root) => {
    write(root, "README.md", "# Fixture\n\nMore docs.\n");
    write(root, "docs/guide.md", "# Guide\n\nUpdated.\n");
  });
  const result = runClassifier(directory, ["--base", base, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.scope, "docs");
  assert.deepEqual(parsed.changedPaths.sort(), ["README.md", "docs/guide.md"]);
  assert.equal(parsed.docsOnly, true);
  assert.deepEqual(parsed.workspaces, []);
  assert.equal(parsed.packageVerify, false);
});

test("CLI detects a changed product file and its dependent workspaces", () => {
  const { directory, base } = miniRepo();
  commitChange(directory, (root) => {
    write(root, "packages/formats/src/index.ts", "export const value = 2;\n");
  });
  const result = runClassifier(directory, ["--base", base, "--json"]);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.changedPaths, ["packages/formats/src/index.ts"]);
  assert.equal(parsed.scope, "affected");
  assert.deepEqual(workspaceDirs(parsed), ["apps/desktop", "packages/formats"]);
  assert.deepEqual(parsed.electronSpecs, ELECTRON_SMOKE_SPECS);
  assert.equal(parsed.packageVerify, true);
  assert.deepEqual(parsed.platformTargets, expectedTargets());
});

test("CLI includes macOS x64 for a committed packaging input change", () => {
  const { directory, base } = miniRepo();
  commitChange(directory, (root) => {
    write(root, "apps/desktop/scripts/package.mjs", "export const packaging = true;\n");
  });
  const outputPath = path.join(directory, "github-output.txt");
  writeFileSync(outputPath, "");
  const result = runClassifier(directory, ["--base", base, "--json", "--github-output"], {
    GITHUB_OUTPUT: outputPath,
  });
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.changedPaths, ["apps/desktop/scripts/package.mjs"]);
  assert.deepEqual(parsed.platformTargets, expectedTargets({ includeMacosX64: true }));
  assert.match(readFileSync(outputPath, "utf8"), /^include_macos_x64=true$/m);
});

test("CLI sees deletions and writes GitHub outputs", () => {
  const { directory, base } = miniRepo();
  commitChange(directory, (root) => {
    write(root, "apps/desktop/src/removed.ts", "export const removed = true;\n");
  });
  const deletionBase = git(directory, "rev-parse", "HEAD");
  rmSync(path.join(directory, "apps/desktop/src/removed.ts"));
  git(directory, "add", "-A");
  git(directory, "commit", "-m", "delete");
  const outputPath = path.join(directory, "github-output.txt");
  writeFileSync(outputPath, "");
  const result = runClassifier(
    directory,
    ["--base", deletionBase, "--head", "HEAD", "--github-output"],
    { GITHUB_OUTPUT: outputPath },
  );
  assert.equal(result.status, 0, result.stderr);
  const output = readFileSync(outputPath, "utf8");
  assert.match(output, /^docs_only=false$/m);
  assert.match(output, /^broad=false$/m);
  assert.match(output, /^workspaces=apps\/desktop$/m);
  assert.match(output, /^workspace_names=@fixture\/desktop$/m);
  assert.match(output, /^electron_smoke=true$/m);
  assert.match(output, /^electron_specs=.*security\.spec\.ts/m);
  assert.match(output, /^package_verify=true$/m);
  assert.match(output, /^include_macos_x64=false$/m);
  assert.doesNotMatch(output, /^platform_targets=/m);
  assert.notEqual(base, deletionBase);
});

test("CLI classifies an unusable base as broad", () => {
  const { directory } = miniRepo();
  for (const base of [
    "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
    "",
    "0000000000000000000000000000000000000000",
  ]) {
    const result = runClassifier(directory, ["--base", base, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.broad, true);
    assert.equal(parsed.docsOnly, false);
    assert.match(parsed.reasons.join(" "), /base ref/i);
  }
});

test("committed workflow references the classifier's exact output keys", () => {
  const workflow = readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
  for (const key of [
    "docs_only",
    "broad",
    "workspaces",
    "workspace_names",
    "electron_smoke",
    "electron_specs",
    "package_verify",
    "include_macos_x64",
  ]) {
    assert.match(workflow, new RegExp(`steps\\.scope\\.outputs\\.${key}`), key);
  }
});
