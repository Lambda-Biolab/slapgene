/**
 * Bundle the R1c browser harness.
 *
 * The bundle resolves every ``@teselagen/*`` import to the vendored public
 * upstream source under ``web/ove`` (never a registry build) and resolves the
 * React runtime from the root npm workspace install so exactly one React copy
 * exists.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { sharedAliases } from "./aliases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const oveRoot = join(repoRoot, "web/ove");
const ovePackages = join(oveRoot, "packages");
const oveNodeModules = join(repoRoot, "node_modules");
const outdir = join(here, "dist/browser");
const expectedReact = "18.3.1";

function fail(message) {
  console.error(`[ove-adapter build] ${message}`);
  process.exit(1);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function packageVersion(base, name) {
  const manifest = JSON.parse(readFileSync(join(base, name, "package.json"), "utf8"));
  return manifest.version;
}

function resolveHarnessPackage(name) {
  for (const base of [join(repoRoot, "node_modules")]) {
    const candidate = join(base, name);
    if (existsSync(join(candidate, "package.json"))) {
      return candidate;
    }
  }
  fail(`harness dependency ${name} is missing from both the package and repository node_modules`);
}

function provenanceFor(relativePath) {
  const absolute = join(repoRoot, relativePath);
  if (!existsSync(absolute)) {
    fail(`missing provenance fixture ${relativePath}`);
  }
  return {
    path: relativePath,
    sha256: sha256File(absolute),
    bytes: readFileSync(absolute).byteLength,
  };
}

const vendorManifestPath = join(oveRoot, "VENDORED-SOURCE.json");
if (!existsSync(vendorManifestPath)) {
  fail("web/ove vendored-source manifest is missing");
}
const vendorManifest = JSON.parse(readFileSync(vendorManifestPath, "utf8"));
const ovePin = vendorManifest.upstreamRevision;
if (ovePin !== "a72264c8e681c3aa91050abbeafc635c429cbbae") {
  fail(`web/ove upstream revision ${String(ovePin)} does not match the approved vendor manifest`);
}
const oveRemote = vendorManifest.upstreamRepository;
if (oveRemote !== "https://github.com/TeselaGen/tg-oss") {
  fail(`web/ove upstream repository ${String(oveRemote)} is not the approved public source`);
}
if (!existsSync(oveNodeModules)) {
  fail("web/ove dependencies are missing from the clean npm workspace install");
}
const reactRuntimeVersion = packageVersion(oveNodeModules, "react");
const reactLocalVersion = JSON.parse(
  readFileSync(join(resolveHarnessPackage("react"), "package.json"), "utf8"),
).version;
const reactDomRuntimeVersion = packageVersion(oveNodeModules, "react-dom");
if (reactRuntimeVersion !== expectedReact || reactLocalVersion !== expectedReact) {
  fail(
    `expected React ${expectedReact} in both trees, found runtime=${reactRuntimeVersion} local=${reactLocalVersion}`,
  );
}
if (reactDomRuntimeVersion !== expectedReact) {
  fail(`expected React DOM ${expectedReact}, found ${reactDomRuntimeVersion}`);
}

const provenance = {
  ovePin,
  oveRemote,
  fixtures: {
    circular: provenanceFor("tests/ove/fixtures/annotated_circular.dna"),
    linear: provenanceFor("tests/ove/fixtures/annotated_linear.gb"),
  },
  primerFixture: provenanceFor("tests/ove/fixtures/annotated_primers.sdna"),
  coreFixtures: {
    circular: provenanceFor("packages/core/test/fixtures/annotated-circular.document.json"),
    linear: provenanceFor("packages/core/test/fixtures/annotated-linear.document.json"),
  },
  reactVersion: reactRuntimeVersion,
};

mkdirSync(outdir, { recursive: true });
copyFileSync(join(here, "index.html"), join(outdir, "index.html"));

// esbuild applies Node ESM -> CJS interop (default = module.exports), while the
// pinned OVE toolchain (Rollup/CommonJS) honours ``__esModule``. Some pinned
// dependencies publish ``exports.default = Ctor``; resolve the constructor
// explicitly so the pinned source runs unchanged.
const CJS_DEFAULT_ENTRIES = new Map([
  ["node-interval-tree", join(oveNodeModules, "node-interval-tree/lib/index.js")],
  ["@teselagen/react-list", join(oveNodeModules, "@teselagen/react-list/react-list.js")],
]);

const cjsDefaultInterop = {
  name: "r1c-cjs-default-interop",
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      const entry = CJS_DEFAULT_ENTRIES.get(args.path);
      return entry ? { path: entry, namespace: "r1c-cjs-default-interop" } : null;
    });
    build.onLoad({ filter: /.*/, namespace: "r1c-cjs-default-interop" }, (args) => ({
      contents: [
        `import * as mod from ${JSON.stringify(args.path)};`,
        "const candidate = mod.default && mod.default.default ? mod.default.default : mod.default;",
        "export default candidate;",
        "",
      ].join("\n"),
      loader: "js",
      resolveDir: here,
    }));
  },
};

const result = await build({
  entryPoints: [join(here, "src/browser/main.tsx")],
  outdir,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120"],
  entryNames: "main",
  assetNames: "assets/[name]-[hash]",
  loader: {
    ".js": "jsx",
    ".jsx": "jsx",
    ".ts": "ts",
    ".tsx": "tsx",
    ".css": "css",
    ".png": "file",
    ".jpg": "file",
    ".gif": "file",
    ".svg": "file",
    ".ttf": "file",
    ".woff": "file",
    ".woff2": "file",
    ".eot": "file",
  },
  jsx: "automatic",
  jsxImportSource: "react",
  alias: sharedAliases(repoRoot),
  // Package-local installs are the standalone proof; the repository root
  // install is the workspace consumer. Both must resolve the same harness
  // dependencies while React stays aliased to the root lockfile's single copy.
  nodePaths: [join(here, "node_modules"), join(repoRoot, "node_modules"), oveNodeModules],
  plugins: [cjsDefaultInterop],
  define: {
    __R1C_PROVENANCE__: JSON.stringify(provenance),
    "process.env": '{"NODE_ENV":"production"}',
    global: "globalThis",
  },
  logLevel: "warning",
  metafile: true,
  legalComments: "none",
});

const inputs = Object.keys(result.metafile.inputs);
const approvedRuntimeRoot = join(repoRoot, "node_modules");
const localRuntime = inputs.filter((input) => {
  const normalized = resolve(here, input);
  return (
    /[\\/]node_modules[\\/](react|react-dom|react-redux|redux)(?:[\\/]|$)/u.test(normalized) &&
    !normalized.startsWith(approvedRuntimeRoot + sep)
  );
});
if (localRuntime.length > 0) {
  fail(
    `the bundle includes a React runtime outside the approved root lock copy: ${localRuntime.join(", ")}`,
  );
}

const oveInputs = inputs.filter((input) => resolve(here, input).startsWith(ovePackages + sep));
if (oveInputs.length < 400) {
  fail(
    `expected the pinned OVE source tree to contribute at least 400 modules, found ${oveInputs.length}`,
  );
}

const mainBundle = readFileSync(join(outdir, "main.js"), "utf8");
for (const forbidden of ["window.createVectorEditor", "window.__OVE_EXTERNAL_AUTHORITY__ ="]) {
  if (mainBundle.includes(forbidden)) {
    fail(`bundle must not publish the legacy host contract: ${forbidden}`);
  }
}
const builtFiles = Object.keys(result.metafile.outputs).filter(
  (output) => !output.endsWith(".map"),
);
const summary = {
  ovePin,
  reactRuntimeVersion,
  oveInputModules: oveInputs.length,
  totalInputModules: inputs.length,
  outputs: Object.fromEntries(
    builtFiles.map((file) => [file, result.metafile.outputs[file].bytes]),
  ),
};
writeFileSync(join(outdir, "build-meta.json"), `${JSON.stringify(summary, null, 2)}\n`);
writeFileSync(join(outdir, "conditions-source.json"), `${JSON.stringify(provenance, null, 2)}\n`);

console.log(
  `[ove-adapter build] OVE upstream revision ${ovePin}, React ${reactRuntimeVersion}, ${oveInputs.length} OVE source modules`,
);
console.log(`[ove-adapter build] wrote ${outdir}`);
