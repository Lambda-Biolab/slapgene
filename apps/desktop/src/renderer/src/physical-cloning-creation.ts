/**
 * Physical-end cloning annotation remap, create payload and History projection.
 *
 * Both substrates are whole opened linear documents, so the vector's feature
 * window is `[0, vector.length)` at product offset 0 and the insert's feature
 * window is `[0, insert.length)` at `vector.length`. A reverse-oriented insert
 * flips strand and product offset. Product feature ids embed the substrate role
 * and source document id, so using one document for both roles stays distinct;
 * a duplicate id inside one occurrence or an unrepresentable location refuses
 * by name. No primer is fabricated and no residue is added, trimmed or changed.
 */
import {
  featureIssues,
  remapProjectedFeature,
  type Feature,
  type FeatureLocation,
  type FeatureSegment,
  type JsonObject,
  type MoleculeDocument,
  type ProvenanceRecord,
} from "@slapgene/core";

import { createPayloadFromProduct } from "../../shared/document-creation";
import type { CreateDocumentPayload } from "../../shared/ipc";
import {
  declarationRefusal,
  type DeclaredSource,
  type PhysicalCloningRole,
} from "./prepared-end-declaration";
import {
  PHYSICAL_CLONING_MODES,
  defaultPhysicalCloningProductName,
  type PhysicalCloningCandidate,
  type PhysicalCloningMode,
  type PhysicalCloningReadiness,
} from "./physical-cloning-model";

interface PhysicalCloningExcludedFeature {
  readonly id: string;
  readonly name: string;
  readonly role: PhysicalCloningRole;
  readonly occurrenceId: string;
  readonly documentId: string;
  readonly reason: "outside-window";
}

interface PhysicalCloningPartialFeature {
  readonly id: string;
  readonly name: string;
  readonly role: PhysicalCloningRole;
  readonly occurrenceId: string;
  readonly documentId: string;
  readonly reason: "crosses-junction" | "segment-outside-window";
}

interface PhysicalCloningFeatureIdentity {
  readonly occurrenceId: string;
  readonly role: PhysicalCloningRole;
  readonly documentId: string;
  readonly sourceFeatureId: string;
  readonly name: string;
  readonly productFeatureId: string;
}

interface PhysicalCloningClippedFeatureWindow {
  readonly occurrenceId: string;
  readonly role: PhysicalCloningRole;
  readonly documentId: string;
  readonly featureId: string;
  readonly productFeatureId: string;
  readonly name: string;
  readonly reason: "crosses-junction" | "segment-outside-window";
  readonly windows: readonly { readonly start: number; readonly end: number }[];
}

type PhysicalCloningFeatureRemapOutcome =
  | {
      readonly ok: true;
      readonly features: readonly Feature[];
      readonly excluded: readonly PhysicalCloningExcludedFeature[];
      readonly partial: readonly PhysicalCloningPartialFeature[];
      readonly clipped: readonly PhysicalCloningClippedFeatureWindow[];
      readonly identities: readonly PhysicalCloningFeatureIdentity[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

const PARTIAL_NOTE =
  "Partial feature: part of this annotation lay outside the prepared linear source and was clipped; only the bases retained in the product are shown.";

function refusal(code: string, message: string) {
  return { ok: false as const, code, message };
}

function occurrenceIdOf(role: PhysicalCloningRole, document: MoleculeDocument): string {
  return `${role}:${document.documentId}`;
}

function productFeatureIdOf(
  role: PhysicalCloningRole,
  document: MoleculeDocument,
  feature: Feature,
): string {
  return `physical:${role}:${document.documentId}:${feature.id}`;
}

type MappedSourceFeature =
  | { readonly ok: false }
  | { readonly ok: true; readonly excluded: true }
  | {
      readonly ok: true;
      readonly excluded: false;
      readonly location: FeatureLocation;
      readonly partial: boolean;
    };

interface BoundedSegment {
  readonly start: number;
  readonly end: number;
  readonly clipped: boolean;
}

function boundedSegment(segment: FeatureSegment, sourceLength: number): BoundedSegment | null {
  if (
    !Number.isInteger(segment.start) ||
    !Number.isInteger(segment.end) ||
    segment.end <= segment.start
  ) {
    return null;
  }
  const start = Math.max(0, Math.min(segment.start, sourceLength));
  const end = Math.max(0, Math.min(segment.end, sourceLength));
  if (end <= start) return null;
  return {
    start,
    end,
    clipped: start !== segment.start || end !== segment.end,
  };
}

function mappedSegment(
  segment: FeatureSegment,
  sourceLength: number,
  productStart: number,
  reversed: boolean,
): FeatureSegment | null {
  const bounded = boundedSegment(segment, sourceLength);
  if (bounded === null) return null;
  const start = reversed
    ? productStart + (sourceLength - bounded.end)
    : productStart + bounded.start;
  const end = reversed ? productStart + (sourceLength - bounded.start) : productStart + bounded.end;
  return { start, end };
}

function mappedSegments(
  feature: Feature,
  sourceLength: number,
  productStart: number,
  reversed: boolean,
): {
  readonly pieces: FeatureSegment[];
  readonly partial: boolean;
  readonly excluded: boolean;
} | null {
  const pieces: FeatureSegment[] = [];
  let partial = false;
  const sourceSpans = feature.location.segments;
  if (sourceSpans.length === 0) return { pieces, partial: false, excluded: true };
  for (const segment of sourceSpans) {
    const bounded = boundedSegment(segment, sourceLength);
    if (bounded === null) {
      if (!Number.isInteger(segment.start) || !Number.isInteger(segment.end)) return null;
      if (segment.end <= segment.start) return null;
      continue;
    }
    partial ||= bounded.clipped;
    const mapped = mappedSegment(segment, sourceLength, productStart, reversed);
    if (mapped !== null) pieces.push(mapped);
  }
  pieces.sort((left, right) => left.start - right.start);
  return { pieces, partial, excluded: pieces.length === 0 };
}

function mapFeature(
  feature: Feature,
  sourceLength: number,
  productStart: number,
  reversed: boolean,
): MappedSourceFeature {
  if (feature.location.kind === "circular-wrap") return { ok: false };
  const mapped = mappedSegments(feature, sourceLength, productStart, reversed);
  if (mapped === null) return { ok: false };
  if (mapped.excluded) return { ok: true, excluded: true };
  const decision = remapProjectedFeature({
    policy: "clip",
    template: feature.location.kind,
    pieces: mapped.pieces.map((piece) => ({ start: piece.start, end: piece.end })),
    exact: !mapped.partial,
    originCrossing: [],
    productLength: Math.max(0, ...mapped.pieces.map((piece) => piece.end)),
  });
  if (decision.kind !== "keep") return { ok: false };
  return {
    ok: true,
    excluded: false,
    location: decision.location,
    partial: mapped.partial,
  };
}

interface RemapSink {
  readonly features: Feature[];
  readonly excluded: PhysicalCloningExcludedFeature[];
  readonly partial: PhysicalCloningPartialFeature[];
  readonly clipped: PhysicalCloningClippedFeatureWindow[];
  readonly identities: PhysicalCloningFeatureIdentity[];
  readonly ids: Set<string>;
}

type RemapRefusal = { readonly ok: false; readonly code: string; readonly message: string };

function remapSourceIssue(
  role: PhysicalCloningRole,
  document: MoleculeDocument,
): RemapRefusal | null {
  if (document.molecule !== "dna") {
    return refusal(
      "physical-cloning.source.non-dna",
      `The ${role} source "${document.name}" is a ${document.molecule} document; choose an opened DNA document.`,
    );
  }
  if (document.topology !== "linear") {
    return refusal(
      "physical-cloning.source.circular",
      `The ${role} source "${document.name}" is circular; linearise it explicitly and declare its ends before cloning.`,
    );
  }
  return null;
}

function mappedStrand(reversed: boolean, strand: Feature["strand"]): Feature["strand"] {
  if (!reversed) return strand;
  return strand === "forward" ? "reverse" : "forward";
}

function mappedQualifiers(feature: Feature, partial: boolean): Feature["qualifiers"] {
  return partial
    ? [...feature.qualifiers, { key: "note", value: PARTIAL_NOTE }]
    : feature.qualifiers;
}

function placeDocumentFeature(args: {
  readonly role: PhysicalCloningRole;
  readonly document: MoleculeDocument;
  readonly feature: Feature;
  readonly occurrenceId: string;
  readonly productStart: number;
  readonly reversed: boolean;
  readonly productLength: number;
  readonly sink: RemapSink;
}): RemapRefusal | null {
  const { role, document, feature, occurrenceId, productStart, reversed, productLength, sink } =
    args;
  const mapped = mapFeature(feature, document.residues.length, productStart, reversed);
  if (!mapped.ok) {
    return refusal(
      "physical-cloning.feature.unrepresentable",
      `Feature ${JSON.stringify(feature.name)} on the ${role} source "${document.name}" has a location that cannot be expressed on the product.`,
    );
  }
  if (mapped.excluded) {
    sink.excluded.push({
      id: feature.id,
      name: feature.name,
      role,
      occurrenceId,
      documentId: document.documentId,
      reason: "outside-window",
    });
    return null;
  }
  const productFeatureId = productFeatureIdOf(role, document, feature);
  if (sink.ids.has(productFeatureId)) {
    return refusal(
      "physical-cloning.feature.duplicate-id",
      `Two source features on the ${role} source "${document.name}" share the product id ${JSON.stringify(
        productFeatureId,
      )} (${JSON.stringify(feature.name)}); the product cannot keep both.`,
    );
  }
  sink.ids.add(productFeatureId);
  const mappedFeature: Feature = {
    ...feature,
    id: productFeatureId,
    strand: mappedStrand(reversed, feature.strand),
    location: mapped.location,
    qualifiers: mappedQualifiers(feature, mapped.partial),
  };
  const issue = featureIssues(mappedFeature, productLength, "circular", productFeatureId).find(
    (entry) => entry.severity === "error",
  );
  if (issue !== undefined) {
    return refusal(
      "physical-cloning.feature.unrepresentable",
      `Feature ${JSON.stringify(feature.name)} on the ${role} source "${document.name}" cannot be represented on the product: ${issue.message}`,
    );
  }
  sink.features.push(mappedFeature);
  sink.identities.push({
    occurrenceId,
    role,
    documentId: document.documentId,
    sourceFeatureId: feature.id,
    name: feature.name,
    productFeatureId,
  });
  if (mapped.partial) {
    const reason = "segment-outside-window";
    sink.partial.push({
      id: feature.id,
      name: feature.name,
      role,
      occurrenceId,
      documentId: document.documentId,
      reason,
    });
    sink.clipped.push({
      occurrenceId,
      role,
      documentId: document.documentId,
      featureId: feature.id,
      productFeatureId,
      name: feature.name,
      reason,
      windows: mapped.location.segments.map((segment) => ({
        start: segment.start,
        end: segment.end,
      })),
    });
  }
  return null;
}

function mapRoleWindow(args: {
  readonly role: PhysicalCloningRole;
  readonly document: MoleculeDocument;
  readonly productStart: number;
  readonly reversed: boolean;
  readonly productLength: number;
  readonly sink: RemapSink;
}): RemapRefusal | null {
  const { role, document, productStart, reversed, productLength, sink } = args;
  const sourceIssue = remapSourceIssue(role, document);
  if (sourceIssue !== null) return sourceIssue;
  const occurrenceId = occurrenceIdOf(role, document);
  for (const feature of document.features) {
    const problem = placeDocumentFeature({
      role,
      document,
      feature,
      occurrenceId,
      productStart,
      reversed,
      productLength,
      sink,
    });
    if (problem !== null) return problem;
  }
  return null;
}

/**
 * Remap both source documents' features onto one physical-end cloning product.
 *
 * The vector window starts at 0 and the insert window at the vector length; a
 * reverse insert flips its features' strand and offsets. Product ids embed the
 * role, source document and source feature id, so one document used for both
 * roles stays distinct. Duplicates in one occurrence and unrepresentable
 * locations refuse by name; features that cannot survive are reported.
 */
function mapPhysicalCloningFeatures(args: {
  readonly vectorDocument: MoleculeDocument;
  readonly insertDocument: MoleculeDocument;
  readonly insertOrientation: 1 | -1;
  readonly productLength: number;
}): PhysicalCloningFeatureRemapOutcome {
  if (args.productLength < 0) {
    return refusal("physical-cloning.feature.unrepresentable", "The product length is invalid");
  }
  const sink: RemapSink = {
    features: [],
    excluded: [],
    partial: [],
    clipped: [],
    identities: [],
    ids: new Set<string>(),
  };
  const vectorProblem = mapRoleWindow({
    role: "vector",
    document: args.vectorDocument,
    productStart: 0,
    reversed: false,
    productLength: args.productLength,
    sink,
  });
  if (vectorProblem !== null) return vectorProblem;
  const insertProblem = mapRoleWindow({
    role: "insert",
    document: args.insertDocument,
    productStart: args.vectorDocument.residues.length,
    reversed: args.insertOrientation === -1,
    productLength: args.productLength,
    sink,
  });
  if (insertProblem !== null) return insertProblem;
  return {
    ok: true,
    features: sink.features,
    excluded: sink.excluded,
    partial: sink.partial,
    clipped: sink.clipped,
    identities: sink.identities,
  };
}

function endJson(end: DeclaredSource["leftEnd"]): JsonObject {
  return { kind: end.kind, sequence: end.sequence };
}

function sourceFacts(document: MoleculeDocument, declaration: DeclaredSource): JsonObject {
  return {
    documentId: document.documentId,
    documentName: document.name,
    revision: document.revision,
    molecule: document.molecule,
    topology: document.topology,
    length: document.residues.length,
    leftEnd: endJson(declaration.leftEnd),
    rightEnd: endJson(declaration.rightEnd),
  };
}

interface PhysicalCloningHistory {
  readonly label: string;
  readonly parameters: JsonObject;
}

interface PhysicalCloningCreationInput {
  readonly mode: PhysicalCloningMode;
  readonly vectorDocument: MoleculeDocument;
  readonly insertDocument: MoleculeDocument;
  readonly vectorDeclaration: DeclaredSource;
  readonly insertDeclaration: DeclaredSource;
  readonly candidate: PhysicalCloningCandidate;
  readonly productName: string;
}

export type PhysicalCloningCreationOutcome =
  | {
      readonly ok: true;
      readonly payload: CreateDocumentPayload;
      readonly name: string;
      readonly defaultName: string;
      readonly features: readonly Feature[];
      readonly excluded: readonly PhysicalCloningExcludedFeature[];
      readonly partial: readonly PhysicalCloningPartialFeature[];
      readonly clipped: readonly PhysicalCloningClippedFeatureWindow[];
      readonly identities: readonly PhysicalCloningFeatureIdentity[];
      readonly history: PhysicalCloningHistory;
      readonly provenance: readonly ProvenanceRecord[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * Build the exact create payload, occurrence-scoped annotations, History label
 * and compact provenance for one selected physical-end cloning candidate.
 */
export function physicalCloningCreation(
  input: PhysicalCloningCreationInput,
): PhysicalCloningCreationOutcome {
  if (input.vectorDeclaration.role !== "vector" || input.insertDeclaration.role !== "insert") {
    return refusal(
      "physical-cloning.declaration.source-changed",
      "The declared ends are not bound to the vector and insert roles; declare both ends again.",
    );
  }
  const vectorIssue = declarationRefusal(input.vectorDeclaration, input.vectorDocument);
  if (vectorIssue !== null) return refusal(vectorIssue.code, vectorIssue.message);
  const insertIssue = declarationRefusal(input.insertDeclaration, input.insertDocument);
  if (insertIssue !== null) return refusal(insertIssue.code, insertIssue.message);
  const spec = PHYSICAL_CLONING_MODES[input.mode];
  if (spec.candidateMode === "forward-only" && input.candidate.orientation !== 1) {
    return refusal(
      "physical-cloning.candidate.orientation",
      "Directional TOPO accepts only the forward candidate.",
    );
  }
  const mapped = mapPhysicalCloningFeatures({
    vectorDocument: input.vectorDocument,
    insertDocument: input.insertDocument,
    insertOrientation: input.candidate.orientation,
    productLength: input.candidate.length,
  });
  if (!mapped.ok) return refusal(mapped.code, mapped.message);

  const defaultName = defaultPhysicalCloningProductName({
    mode: input.mode,
    vectorName: input.vectorDocument.name,
    insertName: input.insertDocument.name,
    orientation: input.candidate.orientation,
  });
  const name = input.productName.trim() === "" ? defaultName : input.productName;
  const parameters: JsonObject = {
    operation: spec.operation,
    mode: input.mode,
    vector: sourceFacts(input.vectorDocument, input.vectorDeclaration),
    insert: sourceFacts(input.insertDocument, input.insertDeclaration),
    orientation: input.candidate.orientationLabel,
    insertOrientation: input.candidate.orientation,
    vectorLength: input.vectorDocument.residues.length,
    insertLength: input.insertDocument.residues.length,
    productLength: input.candidate.length,
    topology: input.candidate.topology,
  };
  const history: PhysicalCloningHistory = { label: spec.historyLabel, parameters };
  const provenance: readonly ProvenanceRecord[] = [
    {
      id: `physical-cloning:${spec.operation}:${input.vectorDocument.documentId}:${input.insertDocument.documentId}:${input.candidate.orientationLabel}`,
      source: "physical-cloning",
      timestamp: null,
      detail: {
        ...parameters,
        vectorName: input.vectorDocument.name,
        insertName: input.insertDocument.name,
      },
    },
  ];
  const payload = createPayloadFromProduct({
    product: input.candidate.residues,
    name,
    topology: input.candidate.topology,
    molecule: "dna",
    features: mapped.features,
    provenance,
    creation: history,
  });
  return {
    ok: true,
    payload,
    name,
    defaultName,
    features: mapped.features,
    excluded: mapped.excluded,
    partial: mapped.partial,
    clipped: mapped.clipped,
    identities: mapped.identities,
    history,
    provenance,
  };
}

/** Stable signature of a create payload and its History for the duplicate guard. */
export function physicalCloningCreateSignature(
  payload: CreateDocumentPayload,
  history: PhysicalCloningHistory,
): string {
  return JSON.stringify({ payload, history });
}

type PhysicalCloningCreateGuard =
  | { readonly allowed: true; readonly reason: null }
  | {
      readonly allowed: false;
      readonly reason: { readonly code: string; readonly message: string };
    };

/** The one create gate: readiness, in-flight busy state and duplicate create. */
export function physicalCloningCreateGuard(input: {
  readonly readiness: PhysicalCloningReadiness;
  readonly busy: boolean;
  readonly submitting: boolean;
  readonly createdSame: boolean;
}): PhysicalCloningCreateGuard {
  if (input.busy || input.submitting) {
    return {
      allowed: false,
      reason: {
        code: "physical-cloning.busy",
        message: "A create is already in progress; wait for it to finish.",
      },
    };
  }
  if (input.readiness.phase !== "ready") {
    const blocker = input.readiness.blocker;
    return {
      allowed: false,
      reason:
        blocker === null
          ? { code: "physical-cloning.not-ready", message: "The product is not ready to create." }
          : { code: blocker.code, message: blocker.message },
    };
  }
  if (input.createdSame) {
    return {
      allowed: false,
      reason: {
        code: "physical-cloning.product-created",
        message:
          "This product has already been created; change the candidate, declarations or product name before creating another.",
      },
    };
  }
  return { allowed: true, reason: null };
}
