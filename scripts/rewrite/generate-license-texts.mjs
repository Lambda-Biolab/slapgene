#!/usr/bin/env node
/**
 * Render the bundled third-party licence and attribution texts.
 *
 * Inputs: the committed npm and OVE SBOMs (shipped package set and licences),
 * `package-lock.json` (installed package directories), the installed package
 * licence files, `web/ove/LICENSE` for the vendored OVE MIT grant, and the
 * audited `scripts/rewrite/license-evidence.json` manifest for packages whose
 * published tarballs omit a license file.
 *
 * The output is deterministic and checked in so the packaged artifact copies a
 * reviewed file. `--check` exits 1 when the committed file is stale.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadSourceData } from "./generate-notices.mjs";
import { loadLicenseEvidence } from "./license-evidence.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_OUT = "THIRD-PARTY-LICENSE-TEXTS.txt";
const LOCK_PATH = "package-lock.json";
const OVE_LICENSE_PATH = "web/ove/LICENSE";

function compare(left, right) {
  // Reason: code-point comparison is locale-independent; localeCompare would
  // make the bytes depend on the host's collation data.
  return left < right ? -1 : left > right ? 1 : 0;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function parseArgs(argv) {
  const options = { check: false, out: DEFAULT_OUT, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      options.check = true;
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

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, relativePath), "utf8"));
}

function normalizeText(value) {
  return value
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    .trimEnd();
}

function lockEntryRef(key, entry) {
  if (
    !key.includes("node_modules/") ||
    entry?.link === true ||
    typeof entry?.version !== "string"
  ) {
    return null;
  }
  const name =
    typeof entry.name === "string"
      ? entry.name
      : key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  return `${name}@${entry.version}`;
}

function lockIndex(lock) {
  const result = new Map();
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    const ref = lockEntryRef(key, entry);
    if (ref === null) continue;
    const keys = result.get(ref) ?? [];
    keys.push(key);
    result.set(ref, keys);
  }
  for (const keys of result.values()) keys.sort(compare);
  return result;
}

function shippedPackages(sourceData) {
  const packages = new Map();
  for (const source of sourceData) {
    for (const record of source.records) {
      const key = record.bomRef;
      const label = `${record.name}@${record.version}`;
      if (source.id === "ove" && record.firstParty) {
        packages.set(key, { key, label, oveFirstParty: true });
      } else if (!record.firstParty && record.shipped) {
        const existing = packages.get(key);
        if (existing !== undefined && existing.subject !== record.subject) {
          throw new Error(`shipped ${label} has conflicting licences across inventories`);
        }
        packages.set(key, { key, label, subject: record.subject, oveFirstParty: false });
      }
    }
  }
  return [...packages.values()].sort((left, right) => compare(left.label, right.label));
}

function isLicenseFile(name) {
  const lower = name.toLowerCase();
  if (/\.(?:js|mjs|cjs|jsx|ts|tsx|json|map|png|svg|gif|jpg|jpeg|webp)$/u.test(lower)) {
    return false;
  }
  return /^(?:licen[cs]e|copying|notice|copyright|authors|patents|third[_-]?party)/u.test(lower);
}

function readPackageLicenseFiles(ref, keys) {
  const found = [];
  const seen = new Set();
  for (const key of keys) {
    if (key === undefined) continue;
    const directory = path.join(REPO_ROOT, key);
    if (!existsSync(directory)) {
      throw new Error(`installed package directory is missing for ${ref}: ${key}`);
    }
    const names = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isLicenseFile(entry.name))
      .map((entry) => entry.name)
      .sort(compare);
    for (const name of names) {
      const text = normalizeText(readFileSync(path.join(directory, name), "utf8"));
      if (text === "") continue;
      const fingerprint = `${name}\u0000${text}`;
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      found.push({ path: `${key}/${name}`, text });
    }
  }
  return found;
}

function packageTexts(entry, keys, fallbackPackages, usedFallbacks) {
  if (entry.oveFirstParty) {
    const text = normalizeText(readFileSync(path.join(REPO_ROOT, OVE_LICENSE_PATH), "utf8"));
    return [{ path: OVE_LICENSE_PATH, text }];
  }
  if (keys === undefined) {
    throw new Error(`package-lock.json has no installed entry for shipped ${entry.label}`);
  }
  const files = readPackageLicenseFiles(entry.label, keys);
  if (files.length > 0) return files;
  const fallback = fallbackPackages.get(entry.label);
  if (fallback === undefined) {
    throw new Error(`shipped package ${entry.label} has no license file or documented fallback`);
  }
  if (entry.subject !== fallback.license) {
    throw new Error(
      `shipped package ${entry.label} license ${entry.subject} disagrees with ` +
        `evidence license ${fallback.license}`,
    );
  }
  usedFallbacks.add(entry.label);
  return [
    {
      path:
        `fallback evidence: published package omits a LICENSE file; ` +
        `${fallback.textFile} sha256 ${fallback.textSha256}`,
      text: normalizeText(fallback.text),
    },
  ];
}

function render(entries) {
  const groups = new Map();
  for (const entry of entries) {
    for (const file of entry.files) {
      let group = groups.get(file.text);
      if (group === undefined) {
        group = { text: file.text, packages: [] };
        groups.set(file.text, group);
      }
      if (!group.packages.some((pkg) => pkg.ref === entry.label)) {
        group.packages.push({ ref: entry.label, path: file.path });
      }
    }
  }

  const lines = [
    "SlapGene third-party license texts",
    "==================================",
    "",
    "Generated file. Do not edit by hand. This file is rendered from the committed",
    "CycloneDX SBOMs, package-lock.json and the installed package license files by",
    "`scripts/rewrite/generate-license-texts.mjs`; use `--check` to detect drift.",
    "",
    "It reproduces the license and attribution texts for every third-party package",
    "shipped in the packaged Electron application, plus the vendored OVE MIT",
    "license. Project code is covered by LICENSE; Electron and Chromium notices",
    "ship at the artifact root. Packages whose published npm tarball omits a",
    "LICENSE file are marked as fallback entries below with their exact upstream",
    "release, evidence source URL and SHA-256, and the license and copyright text",
    "established from that source (scripts/rewrite/license-evidence.json).",
    "",
  ];

  let counter = 0;
  for (const group of groups.values()) {
    counter += 1;
    lines.push("=".repeat(80));
    lines.push(`License text ${counter} of ${groups.size}`);
    lines.push("Applies to:");
    for (const pkg of group.packages) lines.push(`  - ${pkg.ref} (${pkg.path})`);
    lines.push("=".repeat(80));
    lines.push("");
    lines.push(group.text);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

function buildOutput() {
  const sourceData = loadSourceData();
  const evidence = loadLicenseEvidence();
  const lock = readJson(LOCK_PATH);
  const keysByRef = lockIndex(lock);
  const usedFallbacks = new Set();
  const entries = shippedPackages(sourceData).map((entry) => ({
    ...entry,
    files: packageTexts(entry, keysByRef.get(entry.key), evidence.fallbackPackages, usedFallbacks),
  }));
  const unusedFallbacks = [...evidence.fallbackPackages.keys()].filter(
    (ref) => !usedFallbacks.has(ref),
  );
  if (unusedFallbacks.length > 0) {
    throw new Error(
      `license evidence fallback entries are unused by shipped packages: ${unusedFallbacks.join(", ")}`,
    );
  }
  return { count: entries.length, rendered: render(entries) };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(
      "Usage: node scripts/rewrite/generate-license-texts.mjs [--check] [--out <path>]\n",
    );
    return;
  }
  const { count, rendered } = buildOutput();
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
      `License texts up to date: ${options.out} (${count} packages, sha256 ${sha256(rendered)})\n`,
    );
    return;
  }

  writeFileSync(outputPath, rendered);
  process.stdout.write(`Wrote ${options.out}: ${count} packages, sha256 ${sha256(rendered)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
