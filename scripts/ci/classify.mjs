#!/usr/bin/env node
/**
 * Classify changed paths for the change-aware CI tiers.
 *
 * The classifier runs before dependency installation. It answers three
 * questions for a pull request:
 *
 * - is this documentation-only, so the job runs the lightweight docs checks
 *   without installing dependencies or building anything;
 * - which maintained workspaces are affected, including transitive dependents
 *   from the committed workspace manifests;
 * - does the change require broad validation and the mapped focused Electron
 *   smoke suite.
 *
 * Fail-broad is deliberate. Missing base evidence, root lock/config/security
 * changes, shared core or vendored OVE source, packaging assets, historical
 * test trees and unknown paths select every maintained workspace. Historical
 * `tests/rewrite/**` files are never classified as product workspace code.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// The focused Electron suite mapped for application, shared package, format
// and packaging changes. The full suite remains the main-branch gate; these
// specs keep pull-request coverage bounded and never claim full-suite success.
export const ELECTRON_SMOKE_SPECS = [
  "apps/desktop/test/e2e/security.spec.ts",
  "apps/desktop/test/e2e/document-creation.spec.ts",
  "apps/desktop/test/e2e/formats-workflows.spec.ts",
  "apps/desktop/test/e2e/about.spec.ts",
];

// Fixed native runner targets. Every ready code pull request validates the
// baseline targets; macOS x64 is added only for packaging inputs, manual
// dispatch and uncertain classification. The workflow owns the static target
// lists and uses a boolean output, so classifier output cannot choose runners.
export const PLATFORM_TARGETS = Object.freeze([
  { os: "ubuntu-24.04", platform: "linux", arch: "x64" },
  { os: "ubuntu-24.04-arm", platform: "linux", arch: "arm64" },
  { os: "windows-latest", platform: "win32", arch: "x64" },
  { os: "macos-latest", platform: "darwin", arch: "x64" },
  { os: "macos-latest", platform: "darwin", arch: "arm64" },
]);
export const BASELINE_PLATFORM_TARGETS = Object.freeze(
  PLATFORM_TARGETS.filter((target) => !(target.platform === "darwin" && target.arch === "x64")),
);

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

// Paths that can change the packaged Linux desktop artifact, its packaging
// inputs, its licence/notice/SBOM inventory or its shipped assets. These run a
// real Linux package build and verification after the desktop build.
const PACKAGE_VERIFY_PATTERNS = [
  /^apps\/desktop\//,
  /^packages\//,
  /^web\/ove\//,
  /^assets\//,
  /^(?:package\.json|package-lock\.json)$/,
  /^(?:LICENSE|NOTICE|THIRD-PARTY-LICENSE-TEXTS\.txt|THIRD-PARTY-NOTICES\.md)$/,
  /(?:^|\/)sbom[^/]*\.json$/i,
  /(?:^|\/)third-party-notices\.md$/i,
  /^scripts\/rewrite\/(?:generate-sbom|generate-ove-sbom|generate-license-texts|generate-notices|license-policy)\.mjs$/,
];

// Paths that change the native packaging inputs, even when ordinary package
// verification is not otherwise required. Ordinary source and test changes
// remain on the baseline targets. Deliberately narrower than
// PACKAGE_VERIFY_PATTERNS, which stays unchanged for existing verification.
const PACKAGING_INPUT_PATTERNS = [
  /^apps\/desktop\/scripts\//,
  /^apps\/desktop\/packaging\//,
  /(?:^|\/)package\.json$/,
  /(?:^|\/)package-lock\.json$/,
  /^(?:npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/,
  /^Makefile$/,
  /(?:^|\/)tsconfig(?!\.[^/]*(?:test|spec))[^/]*\.json$/,
  /(?:^|\/)vite(?:\.[^/]+)?\.config\.[cm]?[jt]s$/,
  /^\.github\//,
  /^scripts\/ci\//,
  /^assets\//,
  /^(?:LICENSE|NOTICE|THIRD-PARTY-LICENSE-TEXTS\.txt|THIRD-PARTY-NOTICES\.md)$/,
  /(?:^|\/)sbom[^/]*\.json$/i,
  /(?:^|\/)third-party-notices\.md$/i,
  /^web\/ove\/LICENSE$/,
  /^web\/ove\/VENDORED-SOURCE\.json$/,
  /^scripts\/rewrite\/(?:generate-sbom|generate-ove-sbom|generate-license-texts|generate-notices|license-policy)\.mjs$/,
  /^scripts\/rewrite\/license-evidence(?:\.json|\.mjs|\/)/,
];

// Paths that select broad validation even if the path itself looks like a
// document. Checked before the documentation-only classification.
const BROAD_PATTERNS = [
  { pattern: /^\.github\//, label: "GitHub workflow/config" },
  { pattern: /^\.pre-commit-config\.yaml$/, label: "hook config" },
  {
    pattern: /^\.(?:detect-secrets|gitleaks|semgrep|trufflehog)/,
    label: "security scanner config",
  },
  { pattern: /^templates\/git-hooks\//, label: "git hook template" },
  {
    pattern: /^(?:package\.json|package-lock\.json|npm-shrinkwrap\.json)$/,
    label: "root dependency manifest/lock",
  },
  { pattern: /^(?:pnpm-lock\.yaml|yarn\.lock)$/, label: "root lockfile" },
  { pattern: /^Makefile$/, label: "build recipe" },
  { pattern: /^tsconfig[^/]*\.json$/, label: "root TypeScript config" },
  { pattern: /^eslint\.config\.[cm]?[jt]s$/, label: "lint config" },
  { pattern: /^\.prettier[^/]*$/, label: "format config" },
  {
    pattern: /^(?:vitest|vite|playwright)(?:\.[^/]+)?\.config\.[cm]?[jt]s$/,
    label: "build/test config",
  },
  { pattern: /^stryker[^/]*\.json$/, label: "mutation config" },
  { pattern: /^scripts\//, label: "repo/CI tooling" },
  { pattern: /^tests\//, label: "historical/reference tests and fixtures" },
  { pattern: /^assets\//, label: "packaging assets" },
  { pattern: /^apps\/desktop\/packaging\//, label: "packaging assets" },
  { pattern: /^packages\/core\//, label: "shared core workspace" },
  { pattern: /^web\/ove\//, label: "shared vendored OVE source" },
  {
    pattern:
      /^(?:LICENSE|NOTICE|SECURITY\.md|THIRD-PARTY-LICENSE-TEXTS\.txt|THIRD-PARTY-NOTICES\.md)$/,
    label: "licence/security/generated notice",
  },
  { pattern: /(?:^|\/)sbom[^/]*\.json$/i, label: "SBOM" },
  { pattern: /(?:^|\/)third-party-notices\.md$/i, label: "generated notices" },
];

function listPaths(files) {
  const shown = files.slice(0, 5).join(", ");
  return files.length > 5 ? `${shown}, ... (${String(files.length)} total)` : shown;
}

function readManifest(root, directory) {
  return JSON.parse(readFileSync(path.join(root, directory, "package.json"), "utf8"));
}

function expandWorkspacePattern(root, pattern) {
  if (!pattern.includes("*")) {
    return existsSync(path.join(root, pattern, "package.json")) ? [pattern] : [];
  }
  if (!pattern.endsWith("/*")) {
    throw new Error(`unsupported workspace pattern: ${pattern}`);
  }
  const base = pattern.slice(0, -2);
  const basePath = path.join(root, base);
  if (!existsSync(basePath)) return [];
  return readdirSync(basePath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.posix.join(base, entry.name))
    .filter((directory) => existsSync(path.join(root, directory, "package.json")))
    .sort();
}

/** Discover root npm workspaces from the committed root manifest. */
export function discoverWorkspaces(root) {
  const rootManifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const patterns = Array.isArray(rootManifest.workspaces)
    ? rootManifest.workspaces
    : (rootManifest.workspaces?.packages ?? []);
  const directories = [
    ...new Set(patterns.flatMap((pattern) => expandWorkspacePattern(root, pattern))),
  ];
  return directories
    .map((directory) => {
      const manifest = readManifest(root, directory);
      return {
        directory,
        name: manifest.name,
        scripts: manifest.scripts ?? {},
        manifest,
      };
    })
    .filter((workspace) => typeof workspace.name === "string")
    .sort((left, right) => left.directory.localeCompare(right.directory));
}

/** Build the workspace dependency graph and the maintained product set. */
export function buildWorkspaceGraph(root) {
  const workspaces = discoverWorkspaces(root);
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));
  const byDirectory = new Map(workspaces.map((workspace) => [workspace.directory, workspace]));
  const dependencies = new Map();
  for (const workspace of workspaces) {
    const dependencyDirectories = new Set();
    for (const field of DEPENDENCY_FIELDS) {
      const declared = workspace.manifest[field] ?? {};
      for (const dependencyName of Object.keys(declared)) {
        const dependency = byName.get(dependencyName);
        if (dependency !== undefined) dependencyDirectories.add(dependency.directory);
      }
    }
    dependencies.set(workspace.directory, dependencyDirectories);
  }
  const maintained = workspaces
    .filter((workspace) =>
      ["typecheck", "test", "check", "build"].some(
        (name) => typeof workspace.scripts[name] === "string",
      ),
    )
    .map((workspace) => workspace.directory);
  return { workspaces, byName, byDirectory, dependencies, maintained };
}

function broadReasonForPath(file) {
  return BROAD_PATTERNS.find((rule) => rule.pattern.test(file)) ?? null;
}

function pathNeedsPackageVerify(file) {
  return PACKAGE_VERIFY_PATTERNS.some((pattern) => pattern.test(file));
}

function pathIsPackagingInput(file) {
  // Test-tree fixtures and configs stay on the baseline matrix even when their
  // filename matches a packaging pattern such as tsconfig.json or package.json.
  if (/(?:^|\/)(?:test|tests)\//.test(file)) return false;
  return PACKAGING_INPUT_PATTERNS.some((pattern) => pattern.test(file));
}

function platformTargetsFor({ uncertain = false, packagingInput = false } = {}) {
  const targets = uncertain || packagingInput ? PLATFORM_TARGETS : BASELINE_PLATFORM_TARGETS;
  return targets.map((target) => ({ ...target }));
}

export function isDocsPath(file) {
  if (!file.endsWith(".md")) return false;
  if (file.startsWith(".github/") || file.startsWith("assets/")) return false;
  if (file.startsWith("apps/desktop/packaging/")) return false;
  return true;
}

function workspaceForPath(file, graph) {
  const matches = graph.workspaces
    .filter((workspace) => file.startsWith(`${workspace.directory}/`))
    .sort((left, right) => right.directory.length - left.directory.length);
  return matches[0] ?? null;
}

function affectedProductWorkspaces(seeds, graph) {
  const affected = new Set(seeds);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [directory, dependencies] of graph.dependencies) {
      if (affected.has(directory)) continue;
      if ([...dependencies].some((dependency) => affected.has(dependency))) {
        affected.add(directory);
        changed = true;
      }
    }
  }
  const product = new Set(graph.maintained);
  return [...affected]
    .filter((directory) => product.has(directory))
    .sort()
    .map((directory) => ({
      directory,
      name: graph.byDirectory.get(directory).name,
    }));
}

function allProductWorkspaces(graph) {
  return [...graph.maintained].sort().map((directory) => ({
    directory,
    name: graph.byDirectory.get(directory).name,
  }));
}

function classifyOnePath(file, graph) {
  const broadRule = broadReasonForPath(file);
  if (broadRule !== null) {
    return {
      kind: "broad",
      reason: `${broadRule.label}: ${file}`,
      packageVerify: pathNeedsPackageVerify(file),
      packagingInput: pathIsPackagingInput(file),
    };
  }
  if (isDocsPath(file)) return { kind: "docs" };
  const workspace = workspaceForPath(file, graph);
  if (workspace === null) {
    return {
      kind: "broad",
      reason: `unrecognised path: ${file}`,
      packageVerify: true,
      packagingInput: true,
      uncertain: true,
    };
  }
  if (graph.maintained.includes(workspace.directory)) {
    return {
      kind: "workspace",
      directory: workspace.directory,
      reason: `workspace affected: ${workspace.directory} (${file})`,
      packageVerify: pathNeedsPackageVerify(file),
      packagingInput: pathIsPackagingInput(file),
    };
  }
  return {
    kind: "broad",
    reason: `unmaintained workspace input: ${workspace.directory} (${file})`,
    packageVerify: true,
    packagingInput: true,
    uncertain: true,
  };
}

function broadResult(base, head, paths, graph, reasons, packageVerify, platformTargets) {
  return {
    scope: "broad",
    base,
    head,
    changedPaths: paths,
    docsOnly: false,
    broad: true,
    workspaces: allProductWorkspaces(graph),
    electronSmoke: true,
    electronSpecs: [...ELECTRON_SMOKE_SPECS],
    packageVerify,
    platformTargets,
    reasons: [...new Set(reasons)],
  };
}

function docsResult(base, head, paths) {
  return {
    scope: "docs",
    base,
    head,
    changedPaths: paths,
    docsOnly: true,
    broad: false,
    workspaces: [],
    electronSmoke: false,
    electronSpecs: [],
    packageVerify: false,
    platformTargets: platformTargetsFor(),
    reasons: [`documentation-only change (${String(paths.length)} file(s)): ${listPaths(paths)}`],
  };
}

function affectedResult(base, head, paths, graph, seeds, reasons, packageVerify, platformTargets) {
  const workspaces = affectedProductWorkspaces(seeds, graph);
  return {
    scope: "affected",
    base,
    head,
    changedPaths: paths,
    docsOnly: false,
    broad: false,
    workspaces,
    electronSmoke: workspaces.length > 0,
    electronSpecs: workspaces.length > 0 ? [...ELECTRON_SMOKE_SPECS] : [],
    packageVerify,
    platformTargets,
    reasons: [...new Set(reasons)],
  };
}

/**
 * Pure path classification over the changed path list and workspace graph.
 *
 * @param {string[]} paths repo-relative changed paths
 * @param {ReturnType<typeof buildWorkspaceGraph>} graph
 * @param {{baseUsable?: boolean, base?: string, head?: string}} [options]
 */
function collectClassification(paths, graph) {
  const state = {
    broad: false,
    docsCount: 0,
    packageVerify: false,
    packagingInput: false,
    uncertain: false,
    reasons: [],
    seeds: new Set(),
  };
  for (const file of [...paths].sort()) {
    const classified = classifyOnePath(file, graph);
    if (classified.kind === "docs") {
      state.docsCount += 1;
      continue;
    }
    if (classified.packageVerify) state.packageVerify = true;
    if (classified.packagingInput) state.packagingInput = true;
    if (classified.uncertain) state.uncertain = true;
    if (classified.kind === "workspace") {
      state.seeds.add(classified.directory);
      state.reasons.push(classified.reason);
    } else {
      state.broad = true;
      state.reasons.push(classified.reason);
    }
  }
  return state;
}

export function classifyPaths(paths, graph, options = {}) {
  const base = options.base ?? "";
  const head = options.head ?? "HEAD";
  if (options.baseUsable === false) {
    return broadResult(
      base,
      head,
      [],
      graph,
      ["base ref missing or unusable; unknown changes select broad validation"],
      true,
      platformTargetsFor({ uncertain: true }),
    );
  }
  if (paths.length === 0) {
    return broadResult(
      base,
      head,
      [],
      graph,
      ["no changed paths visible; failing broad"],
      true,
      platformTargetsFor({ uncertain: true }),
    );
  }
  const { broad, docsCount, packageVerify, packagingInput, uncertain, reasons, seeds } =
    collectClassification(paths, graph);
  if (broad) {
    return broadResult(
      base,
      head,
      paths,
      graph,
      reasons,
      packageVerify,
      platformTargetsFor({ packagingInput, uncertain }),
    );
  }
  if (seeds.size > 0) {
    return affectedResult(
      base,
      head,
      paths,
      graph,
      seeds,
      reasons,
      packageVerify,
      platformTargetsFor({ packagingInput, uncertain }),
    );
  }
  if (docsCount === paths.length) return docsResult(base, head, paths);
  return broadResult(
    base,
    head,
    paths,
    graph,
    ["mixed or unrecognised change set; failing broad"],
    true,
    platformTargetsFor({ uncertain: true }),
  );
}

function changedPaths(root, base, head) {
  try {
    execFileSync("git", ["-C", root, "rev-parse", "--verify", `${base}^{commit}`], {
      stdio: "ignore",
    });
  } catch {
    return { baseUsable: false, paths: [] };
  }
  try {
    const diff = execFileSync(
      "git",
      ["-C", root, "diff", "--name-only", "--no-renames", base, head],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    return {
      baseUsable: true,
      paths: diff
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    };
  } catch {
    return { baseUsable: false, paths: [] };
  }
}

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (value === undefined) throw new Error(`--${name} needs a value`);
  return value;
}

function writeGitHubOutput(result) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath === undefined || outputPath === "") {
    throw new Error("--github-output requires GITHUB_OUTPUT");
  }
  const includeMacosX64 = result.platformTargets.some(
    (target) => target.platform === "darwin" && target.arch === "x64",
  );
  const lines = [
    `docs_only=${String(result.docsOnly)}`,
    `broad=${String(result.broad)}`,
    `workspaces=${result.workspaces.map((workspace) => workspace.directory).join(" ")}`,
    `workspace_names=${result.workspaces.map((workspace) => workspace.name).join(" ")}`,
    `electron_smoke=${String(result.electronSmoke)}`,
    `electron_specs=${result.electronSpecs.join(" ")}`,
    `package_verify=${String(result.packageVerify)}`,
    `include_macos_x64=${String(includeMacosX64)}`,
  ];
  appendFileSync(outputPath, `${lines.join("\n")}\n`);
}

function classifyForCli(root, graph) {
  const allPlatforms = process.argv.includes("--all-platforms");
  const base = arg("base", undefined);
  if (!allPlatforms && base === undefined) throw new Error("--base <ref> is required");
  const head = arg("head", "HEAD");
  if (allPlatforms) {
    return broadResult(
      "",
      head,
      [],
      graph,
      ["manual dispatch or explicit full selection; all platform targets selected"],
      true,
      platformTargetsFor({ uncertain: true }),
    );
  }
  const { baseUsable, paths } = changedPaths(root, base, head);
  return classifyPaths(paths, graph, { baseUsable, base, head });
}

function main() {
  const root = path.resolve(arg("root", process.cwd()));
  const graph = buildWorkspaceGraph(root);
  const result = classifyForCli(root, graph);
  if (process.argv.includes("--github-output")) writeGitHubOutput(result);
  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(`ci-scope: ${result.scope}\n`);
    process.stdout.write(`  changed: ${listPaths(result.changedPaths) || "(none)"}\n`);
    for (const reason of result.reasons) process.stdout.write(`  reason: ${reason}\n`);
    if (result.workspaces.length > 0) {
      process.stdout.write(
        `  workspaces: ${result.workspaces
          .map((workspace) => `${workspace.directory} (${workspace.name})`)
          .join(", ")}\n`,
      );
    }
    if (result.electronSpecs.length > 0) {
      process.stdout.write(`  electron-smoke: ${result.electronSpecs.join(", ")}\n`);
    }
    if (result.packageVerify) process.stdout.write("  package-verify: true\n");
    if (result.platformTargets.length > 0) {
      process.stdout.write(
        `  platform-targets: ${result.platformTargets
          .map((target) => `${target.platform}/${target.arch}`)
          .join(", ")}\n`,
      );
    }
  }
  return 0;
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
