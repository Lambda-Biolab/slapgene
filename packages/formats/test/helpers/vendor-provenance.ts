import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const APPROVED_OVE_UPSTREAM_REPOSITORY = "https://github.com/TeselaGen/tg-oss";
export const APPROVED_OVE_UPSTREAM_REVISION = "a72264c8e681c3aa91050abbeafc635c429cbbae";

const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;

export interface VendorManifest {
  readonly upstreamRepository: string;
  readonly upstreamRevision: string;
  readonly license: string;
  readonly patchInventory: readonly string[];
  readonly excludedPatterns: readonly string[];
  readonly files: Readonly<Record<string, string>>;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("vendored-source manifest must be a JSON object");
  }
  return value as Record<string, unknown>;
}

export function validateUpstreamRepository(value: unknown): string {
  if (typeof value !== "string" || value !== APPROVED_OVE_UPSTREAM_REPOSITORY) {
    throw new Error(
      `vendored OVE upstreamRepository must be ${APPROVED_OVE_UPSTREAM_REPOSITORY}, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function validateUpstreamRevision(value: unknown): string {
  if (typeof value !== "string" || !COMMIT_SHA_PATTERN.test(value)) {
    throw new Error(
      `vendored OVE upstreamRevision must be a 40-character lowercase commit SHA, got ${JSON.stringify(value)}`,
    );
  }
  if (value !== APPROVED_OVE_UPSTREAM_REVISION) {
    throw new Error(
      `vendored OVE upstreamRevision must be ${APPROVED_OVE_UPSTREAM_REVISION}, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

function validateManifestIdentity(manifest: Record<string, unknown>): void {
  validateUpstreamRepository(manifest.upstreamRepository);
  validateUpstreamRevision(manifest.upstreamRevision);
  if (manifest.license !== "MIT") {
    throw new Error(`vendored OVE license must be MIT, got ${JSON.stringify(manifest.license)}`);
  }
  if ("branch" in manifest || "upstreamBranch" in manifest) {
    throw new Error("vendored OVE manifest must not record a private fork branch");
  }
}

function validatePatchInventory(value: unknown): void {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((entry) => typeof entry === "string" && entry.length > 0)
  ) {
    throw new Error("vendored OVE patchInventory must be a non-empty string array");
  }
}

function validateExcludedPatterns(value: unknown): void {
  if (!Array.isArray(value)) {
    throw new Error("vendored OVE excludedPatterns must be an array of relative glob patterns");
  }
  for (const pattern of value) {
    if (
      typeof pattern !== "string" ||
      pattern.length === 0 ||
      pattern.startsWith("/") ||
      pattern
        .split("/")
        .some((segment) => segment.length === 0 || segment === "." || segment === "..")
    ) {
      throw new Error(
        `vendored OVE excludedPatterns contains an invalid pattern: ${JSON.stringify(pattern)}`,
      );
    }
  }
}

function validateFileManifest(value: unknown): void {
  const files = asRecord(value);
  const paths = Object.keys(files);
  if (paths.length === 0) {
    throw new Error("vendored OVE manifest lists no files");
  }
  for (const relativePath of paths) {
    if (
      relativePath.length === 0 ||
      relativePath.startsWith("/") ||
      relativePath.split("/").includes("..") ||
      relativePath === "VENDORED-SOURCE.json"
    ) {
      throw new Error(`vendored OVE manifest contains an invalid file path: ${relativePath}`);
    }
    const digest = files[relativePath];
    if (typeof digest !== "string" || !SHA256_PATTERN.test(digest)) {
      throw new Error(`vendored OVE manifest has an invalid sha256 for ${relativePath}`);
    }
  }
}

function globSegmentMatches(segment: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replace(/\*/gu, ".*")
    .replace(/\?/gu, ".");
  return new RegExp(`^${escaped}$`, "u").test(segment);
}

function matchPathSegments(
  pathParts: readonly string[],
  patternParts: readonly string[],
  pathIndex = 0,
  patternIndex = 0,
): boolean {
  const patternPart = patternParts[patternIndex];
  if (patternPart === undefined) {
    return pathIndex === pathParts.length;
  }
  if (patternPart === "**") {
    return (
      matchPathSegments(pathParts, patternParts, pathIndex, patternIndex + 1) ||
      (pathIndex < pathParts.length &&
        matchPathSegments(pathParts, patternParts, pathIndex + 1, patternIndex))
    );
  }
  const pathPart = pathParts[pathIndex];
  if (pathPart === undefined) {
    return false;
  }
  return (
    globSegmentMatches(pathPart, patternPart) &&
    matchPathSegments(pathParts, patternParts, pathIndex + 1, patternIndex + 1)
  );
}

function isExcludedPath(relativePath: string, manifest: VendorManifest): boolean {
  return manifest.excludedPatterns.some((pattern) =>
    matchPathSegments(relativePath.split("/"), pattern.split("/")),
  );
}

export function validateVendorManifest(value: unknown): VendorManifest {
  const manifest = asRecord(value);
  validateManifestIdentity(manifest);
  validatePatchInventory(manifest.patchInventory);
  validateExcludedPatterns(manifest.excludedPatterns);
  validateFileManifest(manifest.files);
  return manifest as unknown as VendorManifest;
}

async function listFiles(directory: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const relativePath = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".nx") {
          return [];
        }
        return listFiles(join(directory, entry.name), relativePath);
      }
      return relativePath === "VENDORED-SOURCE.json" ? [] : [relativePath];
    }),
  );
  return nested.flat().sort();
}

async function sha256(path: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

export async function validateVendoredTree(root: string, manifest: VendorManifest): Promise<void> {
  const expected = Object.keys(manifest.files).sort();
  const actual = (await listFiles(root)).filter(
    (relativePath) => !isExcludedPath(relativePath, manifest),
  );
  const missing = expected.filter((path) => !actual.includes(path));
  const extra = actual.filter((path) => !expected.includes(path));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `vendored OVE tree does not match manifest: missing=[${missing.join(", ")}] extra=[${extra.join(", ")}]`,
    );
  }
  for (const relativePath of expected) {
    const actualHash = await sha256(join(root, relativePath));
    const expectedHash = manifest.files[relativePath];
    if (actualHash !== expectedHash) {
      throw new Error(
        `vendored OVE hash mismatch for ${relativePath}: expected ${String(expectedHash)}, got ${actualHash}`,
      );
    }
  }
}
