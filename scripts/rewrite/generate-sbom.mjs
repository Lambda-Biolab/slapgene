#!/usr/bin/env node
/**
 * Generate a deterministic CycloneDX SBOM for the npm workspaces.
 *
 * `npm sbom` is the generator: it ships with the npm version pinned by the root
 * `devEngines` field and scans the lockfile in `--package-lock-only` mode, so no
 * new dependency is added and the component set is identical on Linux, macOS
 * and Windows (including every optional platform package in the lock graph).
 * npm emits two volatile fields (a random `serialNumber` and a wall-clock
 * `timestamp`) and derives the root component name from the checkout directory.
 * Lock-only mode also omits the package.json description/author metadata that an
 * installed-tree scan can read; the committed inventory carries lockfile-derived
 * metadata only. This wrapper normalises the volatile fields so the same
 * lockfile produces byte-identical output:
 *
 * - `metadata.timestamp` is omitted (the field is optional in CycloneDX 1.5;
 *   a wall-clock value would make every run differ).
 * - `serialNumber` is a UUIDv5 derived from the lockfile SHA-256 and the sorted
 *   component set, so it changes only when the inventory changes.
 * - the root component name is the root package name, not the directory name.
 * - components and the dependency graph are sorted.
 * - lock-only mode has no per-host `description` or `author` metadata; the
 *   wrapper does not merge installed package manifests, so hosts stay identical.
 * - per-component `hashes` arrays are removed. npm copies registry integrity
 *   digests into the SBOM, and detect-secrets flags every digest as a hex
 *   high-entropy string. Committing them would require a scanner exclusion or
 *   a baseline entry for every package, so the committed SBOM identifies
 *   components and licences while `package-lock.json` and `npm ci` remain the
 *   integrity authority. Pass `--with-hashes` for an on-demand supply-chain
 *   run; that mode is never used for the committed files.
 *
 * Usage (from the repository root):
 *
 *   node scripts/rewrite/generate-sbom.mjs
 *   node scripts/rewrite/generate-sbom.mjs --check
 *   node scripts/rewrite/generate-sbom.mjs --with-hashes --out /tmp/opencode/npm.cdx.json
 *   node scripts/rewrite/generate-sbom.mjs --out /tmp/opencode/npm.cdx.json
 *
 * `--check` exits 1 when the committed file no longer matches package-lock.json.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadLicenseEvidence } from "./license-evidence.mjs";
import {
  BUILD_TIME_ONLY,
  LICENSE_EVIDENCE_PROPERTY,
  VERDICT_PROPERTY,
  licenseSubject,
  verdictForExpression,
} from "./license-policy.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_OUT = "docs/sbom-npm.cdx.json";
const LOCK_PATH = "package-lock.json";
const ROOT_MANIFEST = "package.json";
// Reason: npm 11.8.0 refuses `npm sbom` when the lockfile has a peer problem
// (the adapter-local esbuild 0.25.0 is the nearest resolution for a nested
// vitest/vite peer range). The lockfile records that edge and this lane must
// not change manifests or locks, so the generator asks npm to skip peer
// validation. `--package-lock-only` makes the output independent of the host OS
// and installed tree instead of scanning whichever optional platform packages
// happened to be installed.
const NPM_SBOM_ARGS = [
  "sbom",
  "--sbom-format",
  "cyclonedx",
  "--legacy-peer-deps",
  "--package-lock-only",
];
// RFC 4122 DNS namespace, used only as a stable UUIDv5 namespace.
const UUID_NAMESPACE = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");

// Reason: npm cannot read a licence for a private workspace (no `license` field
// in the workspace manifests) and it drops the legacy `licenses` array that four
// validate.io packages still use. Both gaps are documented in
// docs/rewrite/sbom-and-licenses.md; this table records the audited evidence so
// the committed SBOM, not a per-run scanner, carries the verdict.
const FIRST_PARTY_LICENSE = {
  license: "Apache-2.0",
  evidence: "first-party workspace; repository LICENSE is Apache-2.0",
  verdict: "allowed",
};

const LICENSE_OVERRIDES = new Map([
  ["@slapgene/core@0.1.0", FIRST_PARTY_LICENSE],
  ["@slapgene/desktop@0.1.0", FIRST_PARTY_LICENSE],
  ["@slapgene/formats@0.1.0", FIRST_PARTY_LICENSE],
  ["@slapgene/ove-adapter@0.1.0", FIRST_PARTY_LICENSE],
  ["@slapgene/science@0.1.0", FIRST_PARTY_LICENSE],
  ["@slapgene/ui@0.1.0", FIRST_PARTY_LICENSE],
  [
    "validate.io-integer@1.0.5",
    { license: "MIT", evidence: "legacy licenses array; installed LICENSE file is MIT text" },
  ],
  [
    "validate.io-nonnegative-integer@1.0.0",
    { license: "MIT", evidence: "legacy licenses array; installed LICENSE file is MIT text" },
  ],
  [
    "validate.io-nonnegative-integer-array@1.0.1",
    { license: "MIT", evidence: "legacy licenses array; installed LICENSE file is MIT text" },
  ],
  [
    "validate.io-number@1.0.3",
    { license: "MIT", evidence: "legacy licenses array; installed LICENSE file is MIT text" },
  ],
  [
    "bufferpack@0.0.6",
    { license: "BSD-3-Clause", evidence: "installed LICENSE text matched BSD clause text" },
  ],
  [
    "combokeys@3.0.1",
    { license: "Apache-2.0", evidence: "installed LICENSE text matched Apache-2.0" },
  ],
  ["dom4@2.1.6", { license: "MIT", evidence: "package.json licenses array" }],
]);

const LICENSE_EVIDENCE = loadLicenseEvidence();
const ELECTION_OVERRIDES = new Map(
  [...LICENSE_EVIDENCE.licenseElections.values()].map((election) => [
    election.ref,
    { license: election.electedLicense, evidence: election.evidence },
  ]),
);
const FALLBACK_EVIDENCE = LICENSE_EVIDENCE.fallbackPackages;
const BUILD_TIME_ONLY_EVIDENCE = LICENSE_EVIDENCE.buildTimeOnlyPackages;

function parseArgs(argv) {
  const options = { check: false, out: DEFAULT_OUT, withHashes: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      options.check = true;
    } else if (argument === "--with-hashes") {
      options.withHashes = true;
    } else if (argument === "--out") {
      index += 1;
      if (!argv[index]) throw new Error("--out requires a path");
      options.out = argv[index];
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return options;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compare(left, right) {
  // Reason: code-point comparison is locale-independent. localeCompare would
  // make the order depend on the host's collation data.
  return left < right ? -1 : left > right ? 1 : 0;
}

function uuidV5(name) {
  const digest = createHash("sha1")
    .update(UUID_NAMESPACE)
    .update(Buffer.from(name, "utf8"))
    .digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function runNpmSbom() {
  // Reason: npm is a .cmd shim on Windows and Node refuses to execute it
  // directly without a shell. The argument list is fixed and contains no
  // user-controlled text, so shell quoting is not a concern.
  const windows = process.platform === "win32";
  try {
    return execFileSync(windows ? "npm.cmd" : "npm", NPM_SBOM_ARGS, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      // Keep npm's update notice and audit chatter out of the captured JSON.
      env: { ...process.env, npm_config_update_notifier: "false" },
      shell: windows,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    // Reason: a stray self-referential `node_modules` symlink inside an
    // installed tree (e.g. `apps/desktop/node_modules/node_modules ->
    // apps/desktop/node_modules`) makes arborist walk the loop as a package,
    // and npm exits 1 with `EINVALIDPACKAGENAME Invalid package name
    // "node_modules"`. That raw message does not say what to fix, so name the
    // cause and the command that finds the symlink. Every other failure
    // rethrows unchanged, keeping npm's stderr attached.
    const stderr = typeof error?.stderr === "string" ? error.stderr : "";
    const strayNodeModules =
      stderr.includes("EINVALIDPACKAGENAME") &&
      stderr.includes('Invalid package name "node_modules"');
    if (strayNodeModules) {
      throw new Error(
        "`npm sbom` rejected the installed tree: a `node_modules` symlink sits inside " +
          "an installed tree and arborist walks the self-reference as a package " +
          "(e.g. `apps/desktop/node_modules/node_modules -> apps/desktop/node_modules`). " +
          "Remove the stray symlink, then re-run. Find it with:\n" +
          "  find apps -path '*/node_modules/node_modules' -maxdepth 6\n" +
          `npm stderr:\n${stderr}`,
        { cause: error },
      );
    }
    throw error;
  }
}

function normaliseComponentName(component) {
  // npm names workspace components after their directory ("desktop") while the
  // bom-ref and purl carry the scoped package name ("@slapgene/desktop").
  const bomRef = component["bom-ref"] ?? "";
  if (bomRef.startsWith("@") && !component.name.includes("/")) {
    component.name = bomRef.slice(0, bomRef.lastIndexOf("@"));
  }
  return component;
}

function resolveLicenseAnnotation(ref) {
  const override = LICENSE_OVERRIDES.get(ref) ?? ELECTION_OVERRIDES.get(ref);
  const fallback = FALLBACK_EVIDENCE.get(ref);
  const buildTimeOnly = BUILD_TIME_ONLY_EVIDENCE.get(ref);
  const annotations = [override, fallback, buildTimeOnly].filter((entry) => entry !== undefined);
  if (annotations.length > 1) {
    throw new Error(`multiple license evidence annotations name ${ref}`);
  }
  return { override, fallback, buildTimeOnly };
}

function assertEvidenceLicense(component, fallback, buildTimeOnly, ref) {
  const expected = fallback?.license ?? buildTimeOnly?.license;
  if (expected === undefined) return;
  const declared = licenseSubject(component);
  if (declared !== expected) {
    throw new Error(`license evidence for ${ref} says ${expected} but npm SBOM says ${declared}`);
  }
}

function assertBuildTimeOnlyDevelopment(component, buildTimeOnly, ref) {
  if (buildTimeOnly === undefined) return;
  const development = (component.properties ?? []).some(
    (property) => property.name === "cdx:npm:package:development" && property.value === "true",
  );
  if (!development) {
    throw new Error(
      `build-time-only evidence for ${ref} requires cdx:npm:package:development=true`,
    );
  }
}

function pushEvidenceProperties(properties, override, fallback, buildTimeOnly) {
  const evidence = [override?.evidence, fallback?.evidence, buildTimeOnly?.evidence].filter(
    (value) => value !== undefined,
  );
  for (const value of evidence) {
    properties.push({ name: LICENSE_EVIDENCE_PROPERTY, value });
  }
}

function annotateLicense(component) {
  const ref = component["bom-ref"];
  const { override, fallback, buildTimeOnly } = resolveLicenseAnnotation(ref);
  if (override !== undefined) {
    component.licenses = [{ license: { id: override.license } }];
  }
  assertEvidenceLicense(component, fallback, buildTimeOnly, ref);
  assertBuildTimeOnlyDevelopment(component, buildTimeOnly, ref);
  const properties = [...(component.properties ?? [])];
  pushEvidenceProperties(properties, override, fallback, buildTimeOnly);
  const verdict =
    buildTimeOnly === undefined
      ? (override?.verdict ?? verdictForExpression(licenseSubject(component)))
      : BUILD_TIME_ONLY;
  properties.push({ name: VERDICT_PROPERTY, value: verdict });
  component.properties = properties.sort((left, right) => compare(left.name, right.name));
  return component;
}

function normalise(sbom, { rootName, lockSha256, withHashes }) {
  // CycloneDX 1.5: metadata.timestamp is optional. Omit it so two runs on the
  // same lockfile are byte-identical.
  delete sbom.metadata.timestamp;
  if (!withHashes) delete sbom.metadata.component.hashes;

  sbom.metadata.component.name = rootName;
  sbom.metadata.component["bom-ref"] = `${rootName}@${sbom.metadata.component.version}`;
  sbom.metadata.component.purl = `pkg:npm/${rootName}@${sbom.metadata.component.version}`;

  sbom.components = (sbom.components ?? [])
    .map(normaliseComponentName)
    .map(annotateLicense)
    .map((component) => {
      // Reason: detect-secrets treats every registry digest as a hex
      // high-entropy secret. The committed files omit them; the lockfile and
      // `npm ci` remain the integrity authority. `--with-hashes` is the
      // explicit on-demand supply-chain mode.
      if (!withHashes) delete component.hashes;
      return component;
    })
    .sort((left, right) => {
      const key = (component) =>
        [component.name, component.version ?? "", component.bomRef].join("\u0000");
      return compare(key(left), key(right));
    });

  const componentRefs = new Set(sbom.components.map((component) => component["bom-ref"]));
  const overrideRefs = new Set([...LICENSE_OVERRIDES.keys(), ...ELECTION_OVERRIDES.keys()]);
  const staleOverrides = [...overrideRefs].filter((ref) => !componentRefs.has(ref));
  if (staleOverrides.length > 0) {
    throw new Error(
      `license overrides name components absent from the npm SBOM: ${staleOverrides.join(", ")}`,
    );
  }
  const evidenceRefs = new Set([...FALLBACK_EVIDENCE.keys(), ...BUILD_TIME_ONLY_EVIDENCE.keys()]);
  const staleEvidence = [...evidenceRefs].filter((ref) => !componentRefs.has(ref));
  if (staleEvidence.length > 0) {
    throw new Error(
      `license evidence names components absent from the npm SBOM: ${staleEvidence.join(", ")}`,
    );
  }

  sbom.dependencies = (sbom.dependencies ?? [])
    .map((entry) => ({
      ...entry,
      dependsOn: [...(entry.dependsOn ?? [])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    }))
    .sort((left, right) => (left.ref < right.ref ? -1 : left.ref > right.ref ? 1 : 0));

  const componentDigest = sha256(sbom.components.map((component) => component.bomRef).join("\n"));
  sbom.serialNumber = `urn:uuid:${uuidV5(`slapgene:npm-sbom:${lockSha256}:${componentDigest}`)}`;
  return sbom;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      "Usage: node scripts/rewrite/generate-sbom.mjs [--check] [--with-hashes] [--out <path>]\n",
    );
    return;
  }

  const lock = readFileSync(path.join(REPO_ROOT, LOCK_PATH));
  const root = JSON.parse(readFileSync(path.join(REPO_ROOT, ROOT_MANIFEST), "utf8"));
  const lockSha256 = sha256(lock);
  const sbom = normalise(JSON.parse(runNpmSbom()), {
    rootName: root.name,
    lockSha256,
    withHashes: options.withHashes,
  });
  const rendered = `${JSON.stringify(sbom, null, 2)}\n`;
  const outputPath = path.resolve(REPO_ROOT, options.out);

  if (options.withHashes && outputPath === path.resolve(REPO_ROOT, DEFAULT_OUT)) {
    throw new Error(
      "--with-hashes refuses to write the committed SBOM; pass --out <temporary path>",
    );
  }

  if (options.check) {
    if (!existsSync(outputPath)) {
      throw new Error(`${options.out} does not exist; run without --check first`);
    }
    const current = readFileSync(outputPath, "utf8");
    if (current !== rendered) {
      throw new Error(
        `${options.out} is stale (expected ${sha256(rendered)}, found ${sha256(current)})`,
      );
    }
    process.stdout.write(
      `SBOM up to date: ${options.out} (${sbom.components.length} components, sha256 ${sha256(rendered)})\n`,
    );
    return;
  }

  writeFileSync(outputPath, rendered);
  process.stdout.write(
    `Wrote ${options.out}: ${sbom.components.length} components, ${sbom.dependencies.length} dependency nodes, sha256 ${sha256(rendered)}\n`,
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
