// Tests for the lightweight docs link check used by the docs-only CI tier.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { findBrokenLinks } from "./check-docs.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(REPO_ROOT, "scripts/ci/check-docs.mjs");
const tempDirs = [];

after(() => {
  for (const directory of tempDirs) rmSync(directory, { recursive: true, force: true });
});

function tempDir() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "ci-docs-"));
  tempDirs.push(directory);
  return directory;
}

function write(directory, relative, content) {
  const file = path.join(directory, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function run(directory, args = []) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: directory,
    encoding: "utf8",
  });
}

test("relative links, anchors, external URLs and code examples are accepted", () => {
  const directory = tempDir();
  write(directory, "docs/guide.md", "# Guide\n\n[readme](../README.md#start)\n");
  write(directory, "README.md", "# Readme\n");
  const content = [
    "# Doc",
    "[readme](../README.md)",
    "[external](https://example.com/page)",
    "[anchor](#section)",
    "`[not a link](missing.md)`",
    "```md",
    "[also code](missing-too.md)",
    "```",
    "",
  ].join("\n");
  const file = path.join(directory, "docs/check.md");
  write(directory, "docs/check.md", content);
  assert.deepEqual(findBrokenLinks(content, file, directory), []);
});

test("broken local links are reported with their line number", () => {
  const directory = tempDir();
  write(directory, "README.md", "# Readme\n");
  const content = "# Doc\n\n[ok](../README.md)\n[broken](missing.md)\n";
  const file = path.join(directory, "docs/guide.md");
  write(directory, "docs/guide.md", content);
  const broken = findBrokenLinks(content, file, directory);
  assert.equal(broken.length, 1);
  assert.equal(broken[0].target, "missing.md");
  assert.equal(broken[0].line, 4);
});

test("CLI exits zero on valid positional Markdown and non-zero on a broken link", () => {
  const directory = tempDir();
  write(directory, "README.md", "# Readme\n");
  write(directory, "valid.md", "# Valid\n\n[readme](README.md)\n");
  const valid = run(directory, ["valid.md"]);
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /docs-check: 1 markdown file\(s\), 1 link\(s\) checked/);

  write(directory, "broken.md", "# Broken\n\n[missing](missing.md)\n");
  const broken = run(directory, ["broken.md"]);
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /broken\.md:3: broken link missing\.md/);
});

test("CLI diff mode checks only changed Markdown files", () => {
  const directory = tempDir();
  const env = { ...process.env };
  const gitEnv = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" });
  if (gitEnv.status === 0) {
    for (const name of gitEnv.stdout.trim().split("\n").filter(Boolean)) delete env[name];
  }
  for (const name of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_/.test(name)) delete env[name];
  }
  const git = (...args) => {
    const result = spawnSync("git", ["-C", directory, ...args], { encoding: "utf8", env });
    assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  write(directory, "README.md", "# Readme\n");
  write(directory, "unchanged.md", "[broken](never-created.md)\n");
  git("add", "-A");
  git("commit", "-m", "base");
  const base = git("rev-parse", "HEAD");
  write(directory, "README.md", "# Readme\n\n[missing](missing.md)\n");
  git("add", "-A");
  git("commit", "-m", "change");
  const result = spawnSync(process.execPath, [SCRIPT, "--base", base], {
    cwd: directory,
    encoding: "utf8",
    env,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /README\.md:3: broken link missing\.md/);
  assert.doesNotMatch(result.stderr, /unchanged\.md/);
});
