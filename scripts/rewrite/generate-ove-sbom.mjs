#!/usr/bin/env node
/**
 * Generate a deterministic CycloneDX inventory for the vendored OVE workspace
 * subgraph from the checked-in lockfile and the vendored source manifest.
 *
 * The OVE workspaces are npm workspaces in the root lock. Their production
 * dependency closure is resolved directly from `package-lock.json` (no Yarn
 * lock or network), then joined to the root npm SBOM for licence metadata and
 * verdicts. The source manifest supplies public upstream provenance and the
 * OVE licence; no Git/submodule metadata is read.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { VERDICT_PROPERTY, verdictForExpression } from "./license-policy.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LOCK_PATH = "package-lock.json";
const NPM_SBOM_PATH = "docs/sbom-npm.cdx.json";
const VENDOR_MANIFEST_PATH = "web/ove/VENDORED-SOURCE.json";
const DEFAULT_OUT = "docs/sbom-ove.cdx.json";
const SCHEMA_URL = "http://cyclonedx.org/schema/bom-1.5.schema.json";
const UUID_NAMESPACE = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");
const VENDOR_WORKSPACES = [
  "@teselagen/bio-parsers",
  "@teselagen/file-utils",
  "@teselagen/ove",
  "@teselagen/range-utils",
  "@teselagen/sequence-utils",
  "@teselagen/ui",
];
const MAIN_WORKSPACES = [
  "@teselagen/bio-parsers",
  "@teselagen/range-utils",
  "@teselagen/sequence-utils",
];
const RENDERER_WORKSPACES = ["@teselagen/ove", "@teselagen/ui"];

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

function parseArgs(argv) {
  const options = { check: false, out: DEFAULT_OUT };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") options.check = true;
    else if (argument === "--out") {
      index += 1;
      if (!argv[index]) throw new Error("--out requires a path");
      options.out = argv[index];
    } else if (argument === "--help" || argument === "-h") options.help = true;
    else throw new Error(`unknown argument: ${argument}`);
  }
  return options;
}

function asObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function propertyMap(properties) {
  const result = new Map();
  if (!Array.isArray(properties)) return result;
  for (const property of properties) {
    const record = asObject(property);
    if (typeof record?.name === "string" && typeof record.value === "string") {
      result.set(record.name, record.value);
    }
  }
  return result;
}

function licenseText(directory) {
  for (const name of ["LICENSE", "LICENCE", "LICENSE.md", "LICENSE.txt", "COPYING"]) {
    const candidate = path.join(directory, name);
    if (existsSync(candidate)) return readFileSync(candidate, "utf8");
  }
  return null;
}

function licenseFromManifest(manifest) {
  if (typeof manifest.license === "string") {
    return { id: manifest.license, evidence: "package.json license field" };
  }
  if (!Array.isArray(manifest.licenses)) return null;
  const ids = manifest.licenses
    .map((entry) => entry?.type)
    .filter((value) => typeof value === "string");
  if (ids.length === 0) return null;
  return { id: ids.join(" OR "), evidence: "package.json licenses array" };
}

function licenseFromText(text) {
  if (/Apache License\s+Version 2\.0/u.test(text)) {
    return { id: "Apache-2.0", evidence: "installed LICENSE text matched Apache-2.0" };
  }
  if (/Permission is hereby granted, free of charge, to any person obtaining a copy/u.test(text)) {
    return { id: "MIT", evidence: "installed LICENSE text matched MIT" };
  }
  if (/Redistribution and use in source and binary forms/u.test(text)) {
    return {
      id: text.includes("Neither the name") ? "BSD-3-Clause" : "BSD-2-Clause",
      evidence: "installed LICENSE text matched BSD clause text",
    };
  }
  if (/Permission to use, copy, modify, and\/or distribute this software/u.test(text)) {
    return { id: "ISC", evidence: "installed LICENSE text matched ISC" };
  }
  return null;
}

function licenseFromInstalledPackage(directory) {
  const packageJson = path.join(directory, "package.json");
  if (!existsSync(packageJson)) return null;
  const manifest = JSON.parse(readFileSync(packageJson, "utf8"));
  const declared = licenseFromManifest(manifest);
  if (declared !== null) return declared;
  const text = licenseText(directory);
  return text === null ? null : licenseFromText(text);
}

function workspaceKeys(lock) {
  const result = new Map();
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (key === "" || key.includes("node_modules/")) continue;
    if (typeof entry?.name === "string") result.set(entry.name, key);
  }
  return result;
}

function canonicalKey(lock, key) {
  const entry = lock.packages?.[key];
  if (entry === undefined) throw new Error(`package-lock.json has no entry for ${key}`);
  if (entry.link === true) {
    if (typeof entry.resolved !== "string" || lock.packages?.[entry.resolved] === undefined) {
      throw new Error(`package-lock.json link ${key} has no resolved workspace entry`);
    }
    return entry.resolved;
  }
  return key;
}

function refForKey(lock, key) {
  const canonical = canonicalKey(lock, key);
  const entry = lock.packages[canonical];
  const name = typeof entry.name === "string" ? entry.name : canonical.split("node_modules/").pop();
  if (typeof name !== "string" || typeof entry.version !== "string") {
    throw new Error(`package-lock.json entry ${canonical} lacks a name or version`);
  }
  return `${name}@${entry.version}`;
}

function resolveWorkspaceDependency(lock, from, dependency) {
  const candidates = [`${from}/node_modules/${dependency}`, `node_modules/${dependency}`];
  const found = candidates.find((candidate) => lock.packages?.[candidate] !== undefined);
  if (found === undefined) throw new Error(`cannot resolve ${dependency} from workspace ${from}`);
  return canonicalKey(lock, found);
}

function resolveDependency(lock, fromKey, dependency) {
  const from = canonicalKey(lock, fromKey);
  if (!from.startsWith("node_modules/")) {
    return resolveWorkspaceDependency(lock, from, dependency);
  }
  let base = from;
  while (base !== "") {
    const candidate = `${base}/node_modules/${dependency}`;
    if (lock.packages?.[candidate] !== undefined) return canonicalKey(lock, candidate);
    const index = base.lastIndexOf("/node_modules/");
    base = index === -1 ? "" : base.slice(0, index);
  }
  const rootCandidate = `node_modules/${dependency}`;
  if (lock.packages?.[rootCandidate] !== undefined) return canonicalKey(lock, rootCandidate);
  throw new Error(`cannot resolve ${dependency} from ${from}`);
}

function productionClosure(lock, rootKeys) {
  const keys = new Set();
  const edges = new Map();
  const stack = rootKeys.map((key) => canonicalKey(lock, key));
  while (stack.length > 0) {
    const key = stack.pop();
    if (keys.has(key)) continue;
    keys.add(key);
    const entry = lock.packages[key];
    const dependencies = {
      ...(asObject(entry.dependencies) ?? {}),
      ...(asObject(entry.optionalDependencies) ?? {}),
    };
    const targets = [];
    for (const dependency of Object.keys(dependencies)) {
      const target = resolveDependency(lock, key, dependency);
      targets.push(target);
      stack.push(target);
    }
    edges.set(key, [...new Set(targets)].sort(compare));
  }
  return { keys, edges };
}

function refsOf(lock, keys) {
  return new Set([...keys].map((key) => refForKey(lock, key)));
}

function edgesByRef(lock, closure) {
  const result = new Map();
  for (const [key, targets] of closure.edges) {
    const ref = refForKey(lock, key);
    const targetRefs = result.get(ref) ?? new Set();
    for (const target of targets) targetRefs.add(refForKey(lock, target));
    result.set(ref, targetRefs);
  }
  return result;
}

function requireWorkspace(workspaces, name) {
  const key = workspaces.get(name);
  if (key === undefined) throw new Error(`package-lock.json has no workspace entry for ${name}`);
  return key;
}

function bundleFor(ref, mainRefs, rendererRefs) {
  if (mainRefs.has(ref) && rendererRefs.has(ref)) return "both";
  if (mainRefs.has(ref)) return "main";
  if (rendererRefs.has(ref)) return "renderer";
  return "not-bundled";
}

function inferredLicense(lock, refToKey, ref) {
  const key = refToKey.get(ref);
  if (key === undefined) return null;
  return licenseFromInstalledPackage(path.join(REPO_ROOT, canonicalKey(lock, key)));
}

function buildComponent(ref, source, context) {
  const { vendor, lock, refToKey, mainRefs, rendererRefs } = context;
  const firstParty = VENDOR_WORKSPACES.includes(source.name);
  const properties = propertyMap(source.properties);
  properties.set("slapgene:bundles", bundleFor(ref, mainRefs, rendererRefs));
  properties.set(
    "slapgene:source",
    firstParty ? VENDOR_MANIFEST_PATH : "package-lock.json (OVE workspace dependency graph)",
  );
  if (firstParty) {
    properties.set("slapgene:first-party", "true");
    properties.set("slapgene:license-verdict", "allowed");
    properties.set(
      "slapgene:license-evidence",
      `vendored workspace package license: ${vendor.license}`,
    );
  }
  const copy = { ...source };
  if (firstParty) copy.licenses = [{ license: { id: vendor.license } }];
  if (!firstParty && properties.get(VERDICT_PROPERTY) === "needs-owner-decision") {
    const inferred = inferredLicense(lock, refToKey, ref);
    if (inferred !== null) {
      copy.licenses = [{ license: { id: inferred.id } }];
      properties.set(VERDICT_PROPERTY, verdictForExpression(inferred.id));
      properties.set("slapgene:license-evidence", inferred.evidence);
    }
  }
  return {
    ...copy,
    properties: [...properties.entries()]
      .map(([name, value]) => ({ name, value }))
      .sort((left, right) => compare(left.name, right.name)),
  };
}

function buildSbom(npmSbom, vendor, lock, lockSha) {
  const workspaces = workspaceKeys(lock);
  const vendorWorkspaceKeys = VENDOR_WORKSPACES.map((name) => requireWorkspace(workspaces, name));
  const mainKeys = MAIN_WORKSPACES.map((name) => requireWorkspace(workspaces, name));
  const rendererKeys = RENDERER_WORKSPACES.map((name) => requireWorkspace(workspaces, name));

  const allClosure = productionClosure(lock, vendorWorkspaceKeys);
  const mainClosure = productionClosure(lock, mainKeys);
  const rendererClosure = productionClosure(lock, rendererKeys);
  const allRefs = refsOf(lock, allClosure.keys);
  const mainRefs = refsOf(lock, mainClosure.keys);
  const rendererRefs = refsOf(lock, rendererClosure.keys);
  const dependencyEdges = edgesByRef(lock, allClosure);
  const refToKey = new Map([...allClosure.keys].map((key) => [refForKey(lock, key), key]));
  const vendorRefs = new Map(
    VENDOR_WORKSPACES.map((name) => [name, refForKey(lock, requireWorkspace(workspaces, name))]),
  );

  const byRef = new Map(
    (npmSbom.components ?? []).map((component) => [component["bom-ref"], component]),
  );
  const context = { vendor, lock, refToKey, mainRefs, rendererRefs };
  const components = [...allRefs].sort(compare).map((ref) => {
    const source = byRef.get(ref);
    if (source === undefined) throw new Error(`root npm SBOM is missing OVE dependency ${ref}`);
    return buildComponent(ref, source, context);
  });

  const rootRef = `${vendor.sourcePackageName}@${vendor.sourcePackageVersion}`;
  const root = {
    "bom-ref": rootRef,
    type: "library",
    name: vendor.sourcePackageName,
    version: vendor.sourcePackageVersion,
    scope: "required",
    purl: `pkg:npm/${vendor.sourcePackageName.replace(/^@/u, "%40")}@${vendor.sourcePackageVersion}`,
    licenses: [{ license: { id: vendor.license } }],
    properties: [
      { name: "slapgene:upstream-revision", value: vendor.upstreamRevision },
      { name: "slapgene:source-manifest", value: VENDOR_MANIFEST_PATH },
      { name: "slapgene:patch-inventory", value: String(vendor.patchInventory.length) },
    ],
    externalReferences: [{ type: "vcs", url: vendor.upstreamRepository }],
  };
  const workspaceRoots = [...vendorRefs.values()].sort(compare);
  const dependencies = [
    { ref: rootRef, dependsOn: workspaceRoots },
    ...[...allRefs].sort(compare).map((ref) => ({
      ref,
      dependsOn: [...(dependencyEdges.get(ref) ?? [])]
        .filter((next) => allRefs.has(next))
        .sort(compare),
    })),
  ];
  const componentDigest = sha256(components.map((component) => component["bom-ref"]).join("\n"));
  return {
    $schema: SCHEMA_URL,
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    serialNumber: `urn:uuid:${uuidV5(`slapgene:ove-workspaces:${lockSha}:${vendor.upstreamRevision}:${componentDigest}`)}`,
    version: 1,
    metadata: {
      lifecycles: [{ phase: "build" }],
      tools: [{ vendor: "SlapGene", name: "generate-ove-sbom", version: "2" }],
      component: root,
    },
    components,
    dependencies,
  };
}

function assertInputsExist(paths) {
  if (paths.some((candidate) => !existsSync(candidate))) {
    throw new Error("generate the root npm SBOM before the OVE subgraph SBOM");
  }
}

function assertVendorManifest(vendor) {
  const stringFields = [
    "upstreamRevision",
    "sourcePackageName",
    "sourcePackageVersion",
    "license",
    "upstreamRepository",
  ];
  const valid =
    stringFields.every((field) => typeof vendor[field] === "string") &&
    Array.isArray(vendor.patchInventory);
  if (!valid) throw new Error("vendored OVE source manifest lacks public upstream provenance");
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      "Usage: node scripts/rewrite/generate-ove-sbom.mjs [--check] [--out <path>]\n",
    );
    return;
  }
  const npmPath = path.join(REPO_ROOT, NPM_SBOM_PATH);
  const vendorPath = path.join(REPO_ROOT, VENDOR_MANIFEST_PATH);
  const lockPath = path.join(REPO_ROOT, LOCK_PATH);
  assertInputsExist([npmPath, vendorPath, lockPath]);
  const npmSbom = JSON.parse(readFileSync(npmPath, "utf8"));
  const vendor = JSON.parse(readFileSync(vendorPath, "utf8"));
  assertVendorManifest(vendor);
  const lockText = readFileSync(lockPath);
  const lock = JSON.parse(lockText.toString("utf8"));
  const sbom = buildSbom(npmSbom, vendor, lock, sha256(lockText));
  const rendered = `${JSON.stringify(sbom, null, 2)}\n`;
  const outputPath = path.resolve(REPO_ROOT, options.out);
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
      `OVE workspace SBOM up to date: ${options.out} (${sbom.components.length} components, sha256 ${sha256(rendered)})\n`,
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
