/**
 * Test-only manifest-bound loader for the exact C master native History source.
 *
 * This module is intentionally not exported from the `@slapgene/formats`
 * package entry point and is not called by production code or the exchange
 * decision gate. It reads only the `HV04-D-SYN-C-BASELINE` fixture from the
 * external `SLAPGENE_NATIVE_HISTORY_D_REFERENCE_MANIFEST`, verifies its
 * manifest case, path and expected SHA-256 before parsing, and binds the parsed
 * document and decoded History graph to the exact source bytes.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { stableJson, type HistoryGraph, type MoleculeDocument } from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import {
  bindNativeExchangeSource,
  type NativeExchangeSource,
} from "./history-snapgene-exchange.js";

export const D_REFERENCE_MANIFEST_ENV = "SLAPGENE_NATIVE_HISTORY_D_REFERENCE_MANIFEST";
export const D_REFERENCE_SOURCE_CASE_ID = "HV04-D-SYN-C-BASELINE";

const DOCUMENT_ID = "manifest-bound-d-reference-source";
const SOURCE_REVISION = 1;
// The accepted D1 candidate document name is not stored in the C master file;
// binding it preserves the historical emitted-output identity for this source.
const SOURCE_DOCUMENT_NAME = "HV04 D fixed Replace 8 candidate";

export function configuredDReferenceManifestPath(): string | null {
  const value = process.env[D_REFERENCE_MANIFEST_ENV]?.trim() ?? "";
  return value.length === 0 ? null : value;
}

interface ManifestFixture {
  readonly path?: unknown;
  readonly sha256?: unknown;
  readonly computed_sha256?: unknown;
  readonly hash_status?: unknown;
}

interface ManifestEntry {
  readonly case_id?: unknown;
  readonly fixture?: ManifestFixture;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function requireOk<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly diagnostics: readonly { readonly message: string }[] },
  label: string,
): T {
  if (!result.ok) {
    throw new Error(`${label}: ${result.diagnostics.map((entry) => entry.message).join("; ")}`);
  }
  return result.value;
}

function manifestEntries(value: unknown): readonly ManifestEntry[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("D reference manifest root must be an object");
  }
  const entries = (value as { readonly entries?: unknown }).entries;
  if (!Array.isArray(entries)) {
    throw new Error("D reference manifest entries must be an array");
  }
  return entries as readonly ManifestEntry[];
}

function manifestEntryForSource(manifestPath: string): ManifestEntry {
  const parsedManifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  const entry = manifestEntries(parsedManifest).find(
    (candidate) => candidate.case_id === D_REFERENCE_SOURCE_CASE_ID,
  );
  if (entry === undefined) {
    throw new Error(`D reference manifest is missing case ${D_REFERENCE_SOURCE_CASE_ID}`);
  }
  return entry;
}

function manifestFixtureForSource(entry: ManifestEntry): ManifestFixture {
  const fixture = entry.fixture;
  if (fixture === undefined) {
    throw new Error(
      `D reference manifest case ${D_REFERENCE_SOURCE_CASE_ID} has no fixture record`,
    );
  }
  return fixture;
}

function manifestString(value: unknown, suffix: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`D reference manifest case ${D_REFERENCE_SOURCE_CASE_ID} has ${suffix}`);
  }
  return value;
}

function verifyManifestShaDeclaration(fixture: ManifestFixture, expectedSha256: string): void {
  if (fixture.hash_status !== undefined && fixture.hash_status !== "verified") {
    throw new Error(
      `D reference manifest case ${D_REFERENCE_SOURCE_CASE_ID} declares unmatched hash status`,
    );
  }
  if (fixture.computed_sha256 !== undefined && fixture.computed_sha256 !== expectedSha256) {
    throw new Error(
      `D reference manifest case ${D_REFERENCE_SOURCE_CASE_ID} computed SHA-256 disagrees with its expected SHA-256`,
    );
  }
}

export interface VerifiedDReferenceSource {
  readonly bytes: Uint8Array;
  readonly expectedSha256: string;
  readonly fixturePath: string;
}

/**
 * Read the `HV04-D-SYN-C-BASELINE` manifest record and verify its declared
 * fixture path, expected SHA-256 declaration fields and actual file hash.
 */
export function loadVerifiedDReferenceSource(manifestPath: string): VerifiedDReferenceSource {
  const fixture = manifestFixtureForSource(manifestEntryForSource(manifestPath));
  const fixturePath = manifestString(fixture.path, "no fixture path");
  const expectedSha256 = manifestString(fixture.sha256, "no sha256");
  verifyManifestShaDeclaration(fixture, expectedSha256);
  const bytes = new Uint8Array(readFileSync(fixturePath));
  if (sha256Hex(bytes) !== expectedSha256) {
    throw new Error(`D reference manifest case ${D_REFERENCE_SOURCE_CASE_ID} SHA-256 mismatch`);
  }
  return { bytes, expectedSha256, fixturePath };
}

function parseBoundSource(
  bytes: Uint8Array,
  name: string,
): { readonly document: MoleculeDocument; readonly history: HistoryGraph } {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: DOCUMENT_ID,
      revision: SOURCE_REVISION,
      name,
    }),
    "parse manifest-bound D reference source",
  );
  const decoded = requireOk(
    decodeSnapgeneNativeDocumentHistory(document),
    "decode manifest-bound D reference History",
  );
  if (decoded === null) {
    throw new Error("decode manifest-bound D reference History: expected decoded native History");
  }
  return { document, history: decoded };
}

/**
 * Load the exact manifest-bound C master source for `HV04-D-SYN-C-BASELINE`.
 * The manifest case, fixture path and SHA-256 are verified before parsing.
 */
export function loadManifestBoundNativeHistorySource(manifestPath: string): NativeExchangeSource {
  const { bytes } = loadVerifiedDReferenceSource(manifestPath);
  const parsed = parseBoundSource(bytes, SOURCE_DOCUMENT_NAME);
  const currentState = parsed.history.states.find(
    (state) => state.stateId === parsed.history.currentStateId,
  );
  if (
    currentState?.kind !== "snapshot" ||
    currentState.availability !== "available" ||
    stableJson(currentState.document) !== stableJson(parsed.document)
  ) {
    throw new Error(
      "Manifest-bound D reference current History snapshot does not match the parsed document",
    );
  }
  return bindNativeExchangeSource(bytes, parsed.document, parsed.history);
}
