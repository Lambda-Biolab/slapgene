/**
 * Load and verify the audited dependency-license evidence manifest.
 *
 * The manifest records authoritative upstream sources for shipped packages
 * whose published npm tarballs omit a license file, plus the exact-version
 * evidence for any explicit license election (currently JSZip MIT). The
 * fallback notice texts are checked-in files whose SHA-256 must match the
 * manifest so generated notices cannot silently drift from their evidence.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BUILD_TIME_ONLY } from "./license-policy.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const EVIDENCE_MANIFEST_PATH = "scripts/rewrite/license-evidence.json";
export const EVIDENCE_TEXT_DIRECTORY = "scripts/rewrite/license-evidence/";
export const FALLBACK_NOTICE_LOCATION = {
  source: "THIRD-PARTY-LICENSE-TEXTS.txt",
  packaged: "resources/licences/third-party-license-texts.txt",
};

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function fail(message) {
  throw new Error(`license evidence: ${message}`);
}

function assertString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${label} must be a non-empty string`);
  }
}

function assertSha256(value, label) {
  if (!/^[0-9a-f]{64}$/u.test(value ?? "")) {
    fail(`${label} must be a 64-character lowercase SHA-256`);
  }
}

function validateSource(source, ref) {
  assertString(source?.path, `${ref} source path`);
  assertString(source?.role, `${ref} source role`);
  assertString(source?.url, `${ref} source URL`);
  if (!/^https:\/\//u.test(source.url)) {
    fail(`${ref} source URL must be https: ${source.url}`);
  }
  assertSha256(source?.sha256, `${ref} source ${source.path} SHA-256`);
}

function validateUpstream(upstream, ref) {
  assertString(upstream?.repository, `${ref} upstream repository`);
  assertString(upstream?.revision, `${ref} upstream revision`);
  assertString(upstream?.revisionKind, `${ref} upstream revisionKind`);
  if (!Array.isArray(upstream?.sources) || upstream.sources.length === 0) {
    fail(`${ref} lists no upstream sources`);
  }
  for (const source of upstream.sources) validateSource(source, ref);
}

function validateTarball(tarball, ref) {
  assertString(tarball?.url, `${ref} tarball URL`);
  assertString(tarball?.integrity, `${ref} tarball integrity`);
}

function evidenceSummary(entry) {
  const sources = entry.upstream.sources.map((source) => source.url).join("; ");
  const fallbackText =
    entry.textFile === undefined ? "" : ` Fallback notice text: ${entry.textFile}.`;
  const electionText =
    entry.declaredExpression === undefined
      ? ""
      : ` Declared expression: ${entry.declaredExpression}; elected license: ${entry.electedLicense}.`;
  return (
    `${entry.basis}${electionText} Evidence sources: ${sources}. ` +
    `Manifest: ${EVIDENCE_MANIFEST_PATH}#${entry.ref}. ` +
    `Notice location: ${entry.noticeLocation}.${fallbackText}`
  );
}

function resolveTextFile(relativePath, ref) {
  if (path.isAbsolute(relativePath) || relativePath.split(/[\\/]/u).includes("..")) {
    fail(`${ref} textFile escapes the repository: ${relativePath}`);
  }
  const absolute = path.join(REPO_ROOT, relativePath);
  if (!existsSync(absolute)) fail(`${ref} textFile is missing: ${relativePath}`);
  return absolute;
}

function readVerifiedTextFile(entry) {
  const textBytes = readFileSync(resolveTextFile(entry.textFile, entry.ref));
  const actualSha256 = sha256(textBytes);
  if (actualSha256 !== entry.textSha256) {
    fail(
      `${entry.ref} textFile hash mismatch ` +
        `(manifest ${entry.textSha256}, file ${actualSha256})`,
    );
  }
  return textBytes;
}

function parseFallbackEntry(entry) {
  const ref = entry?.ref ?? "";
  assertString(ref, "fallback ref");
  assertString(entry?.license, `${ref} license`);
  assertString(entry?.basis, `${ref} basis`);
  assertString(entry?.noticeLocation, `${ref} noticeLocation`);
  assertString(entry?.textFile, `${ref} textFile`);
  assertSha256(entry?.textSha256, `${ref} textSha256`);
  validateUpstream(entry?.upstream, ref);
  validateTarball(entry?.publishedTarball, ref);
  const textBytes = readVerifiedTextFile({ ...entry, ref });
  return {
    ...entry,
    ref,
    text: textBytes.toString("utf8").trimEnd(),
    evidence: evidenceSummary(entry),
  };
}

function validateStringList(value, label) {
  if (!Array.isArray(value) || value.length === 0) fail(`${label} must be a non-empty array`);
  for (const item of value) assertString(item, label);
}

function validateLicenseFilePath(file, ref) {
  assertString(file?.path, `${ref} license file path`);
  if (path.isAbsolute(file.path) || file.path.split(/[\\/]/u).includes("..")) {
    fail(`${ref} license file path escapes the repository: ${file.path}`);
  }
  const installed = file.path.startsWith("node_modules/");
  const checkedIn = file.path.startsWith(EVIDENCE_TEXT_DIRECTORY);
  if (!installed && !checkedIn) {
    fail(
      `${ref} license file path must be under node_modules/ or ${EVIDENCE_TEXT_DIRECTORY}: ${file.path}`,
    );
  }
  return checkedIn;
}

function verifyCheckedInLicenseEvidence(file, ref) {
  const absolute = path.join(REPO_ROOT, file.path);
  if (!existsSync(absolute)) fail(`${ref} checked-in license evidence is missing: ${file.path}`);
  const actual = sha256(readFileSync(absolute));
  if (actual !== file.sha256) {
    fail(
      `${ref} checked-in license evidence hash mismatch for ${file.path} ` +
        `(manifest ${file.sha256}, file ${actual})`,
    );
  }
}

function validateLicenseFile(file, ref) {
  const checkedIn = validateLicenseFilePath(file, ref);
  assertString(file?.role, `${ref} license file role`);
  assertSha256(file?.sha256, `${ref} license file ${file.path} SHA-256`);
  if (checkedIn) verifyCheckedInLicenseEvidence(file, ref);
}

function buildTimeOnlySummary(entry) {
  const tarball =
    entry.publishedTarball === undefined
      ? ""
      : ` Published tarball: ${entry.publishedTarball.url} (${entry.publishedTarball.integrity}). `;
  return (
    `Verified build-time-only/not redistributed; exact license ${entry.license} preserved. ` +
    "Development dependency source remains in the public manifest and lockfile, " +
    "but its package code is not shipped by SlapGene. " +
    `Evidence: ${entry.evidence.join("; ")}. ` +
    `License evidence files: ${entry.licenseFiles.map((file) => file.path).join("; ")}. ` +
    tarball +
    `Manifest: ${EVIDENCE_MANIFEST_PATH}#${entry.ref}. ` +
    `Notice location: ${entry.noticeLocation}.`
  );
}

function validateLicenseFiles(files, ref) {
  if (!Array.isArray(files) || files.length === 0) {
    fail(`${ref} licenseFiles must be a non-empty array`);
  }
  for (const file of files) validateLicenseFile(file, ref);
}

function parseBuildTimeOnlyEntry(rawEntry) {
  const entry = rawEntry ?? {};
  const ref = entry.ref ?? "";
  assertString(ref, "build-time-only ref");
  assertString(entry.license, `${ref} license`);
  assertString(entry.noticeLocation, `${ref} noticeLocation`);
  if (entry.status !== BUILD_TIME_ONLY) fail(`${ref} status must be ${BUILD_TIME_ONLY}`);
  if (entry.redistributed !== false) fail(`${ref} redistributed must be false`);
  validateStringList(entry.declaredIn, `${ref} declaredIn`);
  validateStringList(entry.evidence, `${ref} evidence`);
  if (entry.publishedTarball !== undefined) validateTarball(entry.publishedTarball, ref);
  validateLicenseFiles(entry.licenseFiles, ref);
  return { ...entry, ref, evidence: buildTimeOnlySummary(entry) };
}

function parseElectionEntry(entry) {
  const ref = entry?.ref ?? "";
  assertString(ref, "election ref");
  assertString(entry?.declaredExpression, `${ref} declaredExpression`);
  assertString(entry?.electedLicense, `${ref} electedLicense`);
  assertString(entry?.basis, `${ref} basis`);
  assertString(entry?.noticeLocation, `${ref} noticeLocation`);
  validateUpstream(entry?.upstream, ref);
  validateTarball(entry?.publishedTarball, ref);
  return { ...entry, ref, evidence: evidenceSummary(entry) };
}

function buildEvidenceMap(entries, parse, kind) {
  const result = new Map();
  for (const entry of entries) {
    const parsed = parse(entry);
    if (result.has(parsed.ref)) fail(`duplicate ${kind} ref ${parsed.ref}`);
    result.set(parsed.ref, parsed);
  }
  return result;
}

function assertManifestShape(manifest) {
  if (manifest?.schemaVersion !== 2) {
    fail(`unsupported schemaVersion ${String(manifest?.schemaVersion)}`);
  }
  if (JSON.stringify(manifest.noticeLocation) !== JSON.stringify(FALLBACK_NOTICE_LOCATION)) {
    fail("noticeLocation does not match the packaged notice paths");
  }
  if (!Array.isArray(manifest.fallbackPackages)) fail("fallbackPackages must be an array");
  if (!Array.isArray(manifest.licenseElections)) fail("licenseElections must be an array");
  if (!Array.isArray(manifest.buildTimeOnlyPackages)) {
    fail("buildTimeOnlyPackages must be an array");
  }
}

export function loadLicenseEvidence() {
  const manifestPath = path.join(REPO_ROOT, EVIDENCE_MANIFEST_PATH);
  const rawManifest = readFileSync(manifestPath);
  const manifest = JSON.parse(rawManifest.toString("utf8"));
  assertManifestShape(manifest);
  return {
    manifest,
    manifestPath: EVIDENCE_MANIFEST_PATH,
    manifestSha256: sha256(rawManifest),
    fallbackPackages: buildEvidenceMap(manifest.fallbackPackages, parseFallbackEntry, "fallback"),
    licenseElections: buildEvidenceMap(manifest.licenseElections, parseElectionEntry, "election"),
    buildTimeOnlyPackages: buildEvidenceMap(
      manifest.buildTimeOnlyPackages,
      parseBuildTimeOnlyEntry,
      "build-time-only",
    ),
  };
}
