/**
 * Test-only controlled D native History source, identity, change classification
 * and external artifact helper.
 *
 * This module is intentionally not exported from the `@slapgene/formats`
 * package entry point and is not called by production code or the exchange
 * decision gate. It assembles one deterministic synthetic C-profile two-state
 * source bound to its exact bytes, document and History fingerprints so the D1,
 * D3, D4 and D5 test-only candidates share one controlled identity and refusal
 * path.
 *
 * The opt-in artifact hook is inert unless an explicit environment variable
 * names a directory outside the checkout and the exact manifest-bound C master
 * reference is configured. It writes the exact D1/D3/D4/D5 emitter bytes and a
 * SHA-256 manifest for independent reference observation only. A second opt-in
 * hook persists the exact D5b serializer output from the actual D4 SnapGene
 * cold-close return named by the private D4 manifest, with a source-bound
 * SHA-256 manifest; it is inert unless both explicit variables are configured.
 * Default test runs and ordinary repository validation write nothing.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  EMPTY_DOCUMENT_PROPERTIES,
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  type Feature,
  type HistoryGraph,
  type MoleculeDocument,
  type Primer,
} from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import {
  configuredDReferenceManifestPath,
  loadManifestBoundNativeHistorySource,
} from "./history-snapgene-d-reference-manifest.js";
import {
  bindNativeExchangeSource,
  decideNativeHistoryExchange,
  type NativeExchangeCandidate,
  type NativeExchangeSource,
} from "./history-snapgene-exchange.js";
import {
  CONTROLLED_HISTORY_CANDIDATE_PROFILES,
  emitControlledNativeHistoryCandidate,
  type ControlledHistoryCandidateVariant,
} from "./history-snapgene-positive-emitter.js";

const D4_VARIANT: ControlledHistoryCandidateVariant = "d4-insert-at-10";
const D5_VARIANT: ControlledHistoryCandidateVariant = "d5-insert-at-5";
import { writeSnapgeneNativeHistoryDna } from "./history-snapgene-writer.js";

export const CONTROLLED_ARTIFACT_OUTPUT_ENV = "SLAPGENE_NATIVE_HISTORY_D_CANDIDATE_OUTPUT_DIR";
export const CONTROLLED_ARTIFACT_MANIFEST_FILENAME = "d-controlled-candidate-manifest.json";
export const CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV =
  "SLAPGENE_NATIVE_HISTORY_D5B_CANDIDATE_OUTPUT_DIR";
export const CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME = "d5b-candidate-manifest.json";
export const CONTROLLED_D5B_ARTIFACT_FILENAME = "d5b-open-gene-from-reference-return.dna";

const D4_REFERENCE_RUN_MANIFEST_ENV = "SLAPGENE_D4_REFERENCE_RUN_MANIFEST";
const D4_SNAPGENE_COLD_CLOSE_CASE_ID = "D4-SNAPGENE-COLD-CLOSE-INSERT-10";
const CONTROLLED_D5B_ARTIFACT_DIRECTORY = "artifacts";
const CONTROLLED_D5B_ARTIFACT_RELATIVE_PATH = `${CONTROLLED_D5B_ARTIFACT_DIRECTORY}/${CONTROLLED_D5B_ARTIFACT_FILENAME}`;
const CONTROLLED_D5B_DOCUMENT_ID = "d5b-reference-returned-document";
const CONTROLLED_D5B_DOCUMENT_NAME = "D5b reference-returned document";

const DOCUMENT_ID = "positive-emitter-document";
const REPOSITORY_ROOT = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const ARTIFACT_FILENAMES: Readonly<Record<ControlledHistoryCandidateVariant, string>> =
  Object.freeze({
    "d1-empty-summary": "d-controlled-replace8-d1-empty-summary.dna",
    "d3-replace-operation-info": "d-controlled-replace8-d3-operation-info.dna",
    "d4-insert-at-10": "d-controlled-insert10-d4-insert-at-10.dna",
    "d5-insert-at-5": "d-controlled-insert5-d5-insert-at-5.dna",
  });

export interface ControlledSourceCase {
  readonly name: string;
  readonly residues: string;
  readonly featureName: string;
  readonly featureRange: readonly [number, number];
  readonly primerName: string;
  readonly primerSequence: string;
  readonly description: string;
}

export const CONTROLLED_PARENT_CASE: ControlledSourceCase = Object.freeze({
  name: "Positive parent",
  residues: "GATCTAGCGATCGTAA",
  featureName: "Positive parent feature",
  featureRange: Object.freeze([0, 4] as const),
  primerName: "Positive parent primer",
  primerSequence: "TAGCG",
  description: "Positive parent notes",
});

export const CONTROLLED_CURRENT_CASE: ControlledSourceCase = Object.freeze({
  name: "Positive current",
  residues: "GATCCTAGCATGCAGT",
  featureName: "Positive current feature",
  featureRange: Object.freeze([2, 8] as const),
  primerName: "Positive current primer",
  primerSequence: "ATGCA",
  description: "Positive current notes",
});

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

function requireValue<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`Missing ${label}`);
  return value;
}

function feature(spec: ControlledSourceCase): Feature {
  const [start, end] = spec.featureRange;
  return {
    id: "feature:positive",
    name: spec.featureName,
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: "#445566",
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function primer(spec: ControlledSourceCase): Primer {
  return {
    id: "primer:positive",
    name: spec.primerName,
    sequence: spec.primerSequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function documentFor(
  spec: ControlledSourceCase,
  revision: number,
  documentId = DOCUMENT_ID,
): MoleculeDocument {
  const draft = moleculeDocumentFromDraft({
    documentId,
    name: spec.name,
    molecule: "dna",
    topology: "linear",
    residues: spec.residues,
    features: [feature(spec)],
    primers: [primer(spec)],
    metadata: {
      properties: {
        ...EMPTY_DOCUMENT_PROPERTIES,
        description: spec.description,
      },
    },
  });
  return { ...draft, revision };
}

function historyFor(parent: MoleculeDocument, current: MoleculeDocument): HistoryGraph {
  let counter = 0;
  const clock = {
    nextId: (prefix: string): string => {
      counter += 1;
      return `${prefix}:positive:${String(counter)}`;
    },
  };
  const root = createRootHistory(parent, clock);
  const relabeled: HistoryGraph = {
    ...root,
    events: root.events.map((event) => ({
      ...event,
      operation: { ...event.operation, label: parent.name },
    })),
  };
  return appendSnapshotEvent(relabeled, {
    inputDocument: parent,
    outputDocument: current,
    label: "newFileFromSelection",
    parameters: {},
    clock,
  });
}

/** Plain current document used to prove source bytes without native History are refused. */
export function buildControlledPlainCurrentDocument(): MoleculeDocument {
  return documentFor(CONTROLLED_CURRENT_CASE, 1);
}

/**
 * Build one deterministic synthetic source from caller-supplied case specs.
 * Its identity binds exact bytes, parsed document and decoded History graph.
 */
export function buildControlledNativeHistorySourceForCases(
  parentCase: ControlledSourceCase,
  currentCase: ControlledSourceCase,
  documentId = DOCUMENT_ID,
): NativeExchangeSource {
  if (documentId.trim().length === 0) {
    throw new Error("Controlled native History source requires a non-empty document id");
  }
  const parent = documentFor(parentCase, 0, documentId);
  const current = documentFor(currentCase, 1, documentId);
  const history = historyFor(parent, current);
  const bytes = requireOk(writeSnapgeneNativeHistoryDna(current, history), "write native source");
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: current.documentId,
      revision: current.revision,
      name: current.name,
    }),
    "parse native source",
  );
  const sourceHistory = requireOk(
    decodeSnapgeneNativeDocumentHistory(document),
    "decode native source",
  );
  if (sourceHistory === null) {
    throw new Error("decode native source: expected decoded native History");
  }
  return bindNativeExchangeSource(bytes, document, sourceHistory);
}

/**
 * Build the one deterministic synthetic source used by both D1 and D3 paths.
 * Its identity binds exact bytes, parsed document and decoded History graph.
 */
export function buildControlledNativeHistorySource(): NativeExchangeSource {
  return buildControlledNativeHistorySourceForCases(
    CONTROLLED_PARENT_CASE,
    CONTROLLED_CURRENT_CASE,
    DOCUMENT_ID,
  );
}

export type ControlledExchangeChangeClassification =
  | {
      readonly kind: "unchanged-preservation";
      readonly bytes: Uint8Array;
      readonly historyFingerprint: string;
    }
  | {
      readonly kind: "changed-existing-source-refusal";
      readonly changedPaths: readonly string[];
      readonly historyFingerprint: string | null;
    }
  | {
      readonly kind: "source-identity-refusal";
      readonly changedPaths: readonly string[];
      readonly historyFingerprint: string | null;
    };

/**
 * Classify one controlled source/candidate exchange through the existing
 * test-only production refusal path. Changed existing History remains a
 * refusal with no candidate bytes.
 */
export function classifyControlledExchangeChange(
  source: NativeExchangeSource,
  candidate: NativeExchangeCandidate,
): ControlledExchangeChangeClassification {
  const decision = decideNativeHistoryExchange({ source, candidate });
  if (decision.outcome === "unchanged-preservation") {
    return {
      kind: "unchanged-preservation",
      bytes: decision.bytes,
      historyFingerprint: decision.historyFingerprint,
    };
  }
  if (decision.outcome === "verified-regeneration") {
    throw new Error("Controlled existing-source classification must not regenerate bytes");
  }
  if (decision.changedPaths.length > 0) {
    return {
      kind: "changed-existing-source-refusal",
      changedPaths: decision.changedPaths,
      historyFingerprint: decision.historyFingerprint,
    };
  }
  return {
    kind: "source-identity-refusal",
    changedPaths: decision.changedPaths,
    historyFingerprint: decision.historyFingerprint,
  };
}

export interface ControlledCandidateArtifact {
  readonly case: "D1" | "D3" | "D4" | "D5" | "D5b";
  readonly variant: ControlledHistoryCandidateVariant;
  readonly filename: string;
  readonly profile: string;
  readonly operationSummary: Readonly<Record<string, string>>;
  readonly sourceSha256: string;
  readonly sha256: string;
}

export interface ControlledCandidateArtifactManifest {
  readonly schemaVersion: 1;
  readonly source: {
    readonly bytesSha256: string;
    readonly documentFingerprint: string;
    readonly historyFingerprint: string;
  };
  readonly candidates: readonly ControlledCandidateArtifact[];
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isInsideRepository(directory: string): boolean {
  const path = relative(REPOSITORY_ROOT, directory);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function outsideCheckoutError(envName = CONTROLLED_ARTIFACT_OUTPUT_ENV): Error {
  return new Error(`${envName} must name an explicit external directory outside the checkout`);
}

function lstatIfExists(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

function canonicalExternalDirectory(
  directory: string,
  envName = CONTROLLED_ARTIFACT_OUTPUT_ENV,
): string {
  let ancestor = directory;
  const missingSegments: string[] = [];
  let stats = lstatIfExists(ancestor);
  while (stats === null && ancestor !== dirname(ancestor)) {
    missingSegments.unshift(basename(ancestor));
    ancestor = dirname(ancestor);
    stats = lstatIfExists(ancestor);
  }
  if (stats === null) throw outsideCheckoutError(envName);
  let resolvedAncestor: string;
  try {
    resolvedAncestor = realpathSync(ancestor);
  } catch {
    throw outsideCheckoutError(envName);
  }
  const canonical =
    missingSegments.length === 0 ? resolvedAncestor : join(resolvedAncestor, ...missingSegments);
  if (isInsideRepository(canonical)) throw outsideCheckoutError(envName);
  return canonical;
}

function validateArtifactDestination(
  directory: string,
  filename: string,
  envName = CONTROLLED_ARTIFACT_OUTPUT_ENV,
): void {
  const target = join(directory, filename);
  const stats = lstatIfExists(target);
  if (stats === null) return;
  if (stats.isSymbolicLink()) {
    throw new Error(
      `${envName} destination ${filename} must be a regular file outside the checkout, not a symbolic link`,
    );
  }
  if (!stats.isFile()) {
    throw new Error(
      `${envName} destination ${filename} must be a regular file outside the checkout`,
    );
  }
}

function validateExistingArtifactDestinations(directory: string): void {
  const stats = lstatIfExists(directory);
  if (stats === null || !stats.isDirectory()) return;
  for (const filename of [
    ...Object.values(ARTIFACT_FILENAMES),
    CONTROLLED_ARTIFACT_MANIFEST_FILENAME,
  ]) {
    validateArtifactDestination(directory, filename);
  }
}

function writeArtifactFile(directory: string, filename: string, data: Uint8Array | string): void {
  const target = join(directory, filename);
  const temporary = join(
    directory,
    `.${filename}.${String(process.pid)}.${randomBytes(8).toString("hex")}.tmp`,
  );
  try {
    if (typeof data === "string") {
      writeFileSync(temporary, data, { encoding: "utf8", flag: "wx" });
    } else {
      writeFileSync(temporary, data, { flag: "wx" });
    }
    renameSync(temporary, target);
  } catch (error) {
    try {
      unlinkSync(temporary);
    } catch {
      // The temporary file may not exist when its creation failed.
    }
    throw error;
  }
}

function configuredArtifactOutputDirectory(): string | null {
  const configured = process.env[CONTROLLED_ARTIFACT_OUTPUT_ENV]?.trim() ?? "";
  if (configured.length === 0) return null;
  const requestedDirectory = resolve(configured);
  if (isInsideRepository(requestedDirectory)) throw outsideCheckoutError();
  const outputDirectory = canonicalExternalDirectory(requestedDirectory);
  validateExistingArtifactDestinations(outputDirectory);
  return outputDirectory;
}

function configuredManifestBoundSource(): NativeExchangeSource | null {
  const manifestPath = configuredDReferenceManifestPath();
  return manifestPath === null ? null : loadManifestBoundNativeHistorySource(manifestPath);
}

function bindEmittedCandidateSource(
  bytes: Uint8Array,
  inputSource: NativeExchangeSource,
  label: string,
): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: inputSource.document.documentId,
      revision: inputSource.document.revision + 1,
      name: inputSource.document.name,
    }),
    `${label} parse`,
  );
  const history = requireOk(decodeSnapgeneNativeDocumentHistory(document), `${label} decode`);
  if (history === null) {
    throw new Error(`${label}: expected decoded native History`);
  }
  const bound = bindNativeExchangeSource(bytes, document, history);
  if (bound.binding.bytesSha256 !== sha256Hex(bytes)) {
    throw new Error(`${label}: bound source hash disagrees with emitted candidate bytes`);
  }
  return bound;
}

/**
 * Opt-in test-only artifact hook. Returns null unless both the explicit output
 * directory variable and the manifest-bound D reference source are configured.
 * Refuses any destination inside the checkout, including symlinked paths or
 * target files, and writes the exact manifest-bound D1/D3/D4/D5 emitter bytes
 * plus a SHA-256 manifest binding each candidate to its input source hash.
 */
export function emitControlledCandidateArtifactsIfConfigured(): ControlledCandidateArtifactManifest | null {
  const outputDirectory = configuredArtifactOutputDirectory();
  if (outputDirectory === null) return null;
  const source = configuredManifestBoundSource();
  if (source === null) return null;
  const sourceBytesSha256 = sha256Hex(source.bytes);
  if (sourceBytesSha256 !== source.binding.bytesSha256) {
    throw new Error("Controlled source bytes do not match the bound source identity");
  }
  const emittedBytes = new Map<ControlledHistoryCandidateVariant, Uint8Array>();
  const generated = CONTROLLED_HISTORY_CANDIDATE_PROFILES.map((candidateProfile) => {
    const inputSource =
      candidateProfile.variant === D5_VARIANT
        ? bindEmittedCandidateSource(
            requireValue(emittedBytes.get(D4_VARIANT), "D4 candidate bytes"),
            source,
            "bind D4 emitted source for D5",
          )
        : source;
    const bytes = requireOk(
      emitControlledNativeHistoryCandidate(inputSource, candidateProfile.variant),
      `emit ${candidateProfile.caseId} controlled candidate`,
    );
    emittedBytes.set(candidateProfile.variant, bytes);
    return {
      candidateProfile,
      bytes,
      filename: ARTIFACT_FILENAMES[candidateProfile.variant],
      sourceSha256: inputSource.binding.bytesSha256,
    };
  });
  if (sha256Hex(source.bytes) !== sourceBytesSha256) {
    throw new Error("Controlled emitter mutated the immutable source bytes");
  }
  const manifest: ControlledCandidateArtifactManifest = {
    schemaVersion: 1,
    source: {
      bytesSha256: source.binding.bytesSha256,
      documentFingerprint: source.binding.documentFingerprint,
      historyFingerprint: source.binding.historyFingerprint,
    },
    candidates: generated.map(({ candidateProfile, bytes, filename, sourceSha256 }) => ({
      case: candidateProfile.caseId,
      variant: candidateProfile.variant,
      filename,
      profile: candidateProfile.profile,
      operationSummary: { ...candidateProfile.operationSummary },
      sourceSha256,
      sha256: sha256Hex(bytes),
    })),
  };
  mkdirSync(outputDirectory, { recursive: true });
  const committedDirectory = realpathSync(outputDirectory);
  if (isInsideRepository(committedDirectory)) throw outsideCheckoutError();
  const artifactFilenames = generated.map(({ filename }) => filename);
  for (const filename of [...artifactFilenames, CONTROLLED_ARTIFACT_MANIFEST_FILENAME]) {
    validateArtifactDestination(committedDirectory, filename);
  }
  for (const { bytes, filename } of generated) {
    writeArtifactFile(committedDirectory, filename, bytes);
  }
  writeArtifactFile(
    committedDirectory,
    CONTROLLED_ARTIFACT_MANIFEST_FILENAME,
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return manifest;
}

interface LoadedD4ReferenceReturn {
  readonly bytes: Uint8Array;
  readonly expectedSha256: string;
}

function isRecordValue(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function d4ColdCloseFixture(manifestPath: string): Readonly<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isRecordValue(parsed) || parsed["schema_version"] !== 1) {
    throw new Error("D4 reference run manifest must use schema_version 1");
  }
  const entries = parsed["entries"];
  if (!Array.isArray(entries)) {
    throw new Error("D4 reference run manifest entries must be an array");
  }
  const entry = entries.find(
    (candidate) =>
      isRecordValue(candidate) && candidate["case_id"] === D4_SNAPGENE_COLD_CLOSE_CASE_ID,
  );
  if (entry === undefined || !isRecordValue(entry)) {
    throw new Error(`D4 reference run manifest is missing case ${D4_SNAPGENE_COLD_CLOSE_CASE_ID}`);
  }
  const fixture = entry["fixture"];
  if (!isRecordValue(fixture)) {
    throw new Error(
      `D4 reference run manifest case ${D4_SNAPGENE_COLD_CLOSE_CASE_ID} has no fixture record`,
    );
  }
  return fixture;
}

function fixtureString(
  fixture: Readonly<Record<string, unknown>>,
  field: string,
  label: string,
): string {
  const value = fixture[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} has no ${field}`);
  }
  return value;
}

function loadVerifiedD4ColdCloseArtifact(manifestPath: string): LoadedD4ReferenceReturn {
  const fixture = d4ColdCloseFixture(manifestPath);
  const label = `D4 reference run manifest case ${D4_SNAPGENE_COLD_CLOSE_CASE_ID}`;
  const fixturePath = fixtureString(fixture, "path", label);
  const expectedSha256 = fixtureString(fixture, "sha256", label);
  if (!/^[0-9a-f]{64}$/u.test(expectedSha256)) {
    throw new Error(`${label} has invalid sha256`);
  }
  if (fixture["hash_status"] !== undefined && fixture["hash_status"] !== "verified") {
    throw new Error(`${label} declares unmatched hash status`);
  }
  if (fixture["computed_sha256"] !== undefined && fixture["computed_sha256"] !== expectedSha256) {
    throw new Error(`${label} computed SHA-256 disagrees with its expected SHA-256`);
  }
  const bytes = new Uint8Array(readFileSync(fixturePath));
  if (sha256Hex(bytes) !== expectedSha256) {
    throw new Error(`${label} SHA-256 mismatch`);
  }
  return { bytes, expectedSha256 };
}

function bindD4ReferenceReturnSource(bytes: Uint8Array): NativeExchangeSource {
  const document = requireOk(
    parseSnapGeneDna(bytes, {
      documentId: CONTROLLED_D5B_DOCUMENT_ID,
      revision: 0,
      name: CONTROLLED_D5B_DOCUMENT_NAME,
    }),
    "parse D4 SnapGene cold-close returned document",
  );
  const history = requireOk(
    decodeSnapgeneNativeDocumentHistory(document),
    "decode D4 SnapGene cold-close returned History",
  );
  if (history === null) {
    throw new Error("D4 SnapGene cold-close return must retain native History");
  }
  const source = bindNativeExchangeSource(bytes, document, history);
  if (source.binding.bytesSha256 !== sha256Hex(bytes)) {
    throw new Error("D4 returned source binding disagrees with returned bytes");
  }
  return source;
}

function validateD5bArtifactDestinations(directory: string): void {
  const stats = lstatIfExists(directory);
  if (stats === null) return;
  if (!stats.isDirectory()) {
    throw new Error(
      `${CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV} destination directory must be a regular directory outside the checkout`,
    );
  }
  validateArtifactDestination(
    directory,
    CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME,
    CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV,
  );
  const artifactsDirectory = join(directory, CONTROLLED_D5B_ARTIFACT_DIRECTORY);
  const artifactsStats = lstatIfExists(artifactsDirectory);
  if (artifactsStats === null) return;
  if (artifactsStats.isSymbolicLink() || !artifactsStats.isDirectory()) {
    throw new Error(
      `${CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV} destination ${CONTROLLED_D5B_ARTIFACT_DIRECTORY} must be a regular directory outside the checkout`,
    );
  }
  const canonicalArtifactsDirectory = realpathSync(artifactsDirectory);
  if (isInsideRepository(canonicalArtifactsDirectory)) {
    throw outsideCheckoutError(CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV);
  }
  validateArtifactDestination(
    canonicalArtifactsDirectory,
    CONTROLLED_D5B_ARTIFACT_FILENAME,
    CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV,
  );
}

function configuredD5bArtifactOutputDirectory(): string | null {
  const configured = process.env[CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV]?.trim() ?? "";
  if (configured.length === 0) return null;
  const requestedDirectory = resolve(configured);
  if (isInsideRepository(requestedDirectory)) {
    throw outsideCheckoutError(CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV);
  }
  const outputDirectory = canonicalExternalDirectory(
    requestedDirectory,
    CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV,
  );
  validateD5bArtifactDestinations(outputDirectory);
  return outputDirectory;
}

function ensureExternalD5bArtifactsDirectory(outputDirectory: string): string {
  const artifactsDirectory = join(outputDirectory, CONTROLLED_D5B_ARTIFACT_DIRECTORY);
  const stats = lstatIfExists(artifactsDirectory);
  if (stats === null) {
    mkdirSync(artifactsDirectory);
  } else if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(
      `${CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV} destination ${CONTROLLED_D5B_ARTIFACT_DIRECTORY} must be a regular directory outside the checkout`,
    );
  }
  const canonicalArtifactsDirectory = realpathSync(artifactsDirectory);
  if (isInsideRepository(canonicalArtifactsDirectory)) {
    throw outsideCheckoutError(CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV);
  }
  return canonicalArtifactsDirectory;
}

function persistControlledD5bArtifact(
  outputDirectory: string,
  bytes: Uint8Array,
  manifest: ControlledCandidateArtifactManifest,
): void {
  mkdirSync(outputDirectory, { recursive: true });
  const committedDirectory = realpathSync(outputDirectory);
  if (isInsideRepository(committedDirectory)) {
    throw outsideCheckoutError(CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV);
  }
  validateArtifactDestination(
    committedDirectory,
    CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME,
    CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV,
  );
  const committedArtifactsDirectory = ensureExternalD5bArtifactsDirectory(committedDirectory);
  validateArtifactDestination(
    committedArtifactsDirectory,
    CONTROLLED_D5B_ARTIFACT_FILENAME,
    CONTROLLED_D5B_ARTIFACT_OUTPUT_ENV,
  );
  writeArtifactFile(committedArtifactsDirectory, CONTROLLED_D5B_ARTIFACT_FILENAME, bytes);
  writeArtifactFile(
    committedDirectory,
    CONTROLLED_D5B_ARTIFACT_MANIFEST_FILENAME,
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

/**
 * Opt-in test-only hook that persists the exact D5b serializer output from the
 * actual D4 SnapGene cold-close return named by the private D4 manifest. It
 * stays inert unless both the explicit external acceptance directory and D4
 * manifest variables are configured. The manifest binds the D5b candidate and
 * its sourceSha256 to the returned artifact, never the separate D4 emitter.
 */
export function emitControlledD5bReferenceReturnArtifactIfConfigured(): ControlledCandidateArtifactManifest | null {
  const outputDirectory = configuredD5bArtifactOutputDirectory();
  if (outputDirectory === null) return null;
  const manifestPath = process.env[D4_REFERENCE_RUN_MANIFEST_ENV]?.trim() ?? "";
  if (manifestPath.length === 0) return null;
  const verified = loadVerifiedD4ColdCloseArtifact(manifestPath);
  const source = bindD4ReferenceReturnSource(verified.bytes);
  if (source.binding.bytesSha256 !== verified.expectedSha256) {
    throw new Error("D4 cold-close source bytes conflict with manifest expected SHA-256");
  }
  const d5Profile = CONTROLLED_HISTORY_CANDIDATE_PROFILES.find(
    (profile) => profile.variant === D5_VARIANT,
  );
  if (d5Profile === undefined) {
    throw new Error("Controlled D5 profile is missing");
  }
  const bytes = requireOk(
    emitControlledNativeHistoryCandidate(source, D5_VARIANT),
    "emit controlled D5b candidate from D4 SnapGene cold-close return",
  );
  const manifest: ControlledCandidateArtifactManifest = {
    schemaVersion: 1,
    source: {
      bytesSha256: source.binding.bytesSha256,
      documentFingerprint: source.binding.documentFingerprint,
      historyFingerprint: source.binding.historyFingerprint,
    },
    candidates: [
      {
        case: "D5b",
        variant: D5_VARIANT,
        filename: CONTROLLED_D5B_ARTIFACT_RELATIVE_PATH,
        profile: d5Profile.profile,
        operationSummary: { ...d5Profile.operationSummary },
        sourceSha256: source.binding.bytesSha256,
        sha256: sha256Hex(bytes),
      },
    ],
  };
  persistControlledD5bArtifact(outputDirectory, bytes, manifest);
  return manifest;
}
