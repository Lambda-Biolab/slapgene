/**
 * Production-owned reusable native SnapGene History operation profiles.
 *
 * This module declares the bounded operation profiles that a production writer
 * may reason about: replace-complement and insert-literal-base linear
 * continuation of one verified native History source. It emits no bytes and
 * makes no reference-application acceptance claim. Profiles retain the existing
 * evidence, cardinality, snapshot availability, graph-shape, preservation
 * dependency, reference-acceptance and refusal-condition metadata so a caller
 * can validate a profile before source inspection or serialization.
 *
 * Branching, modifier records, unknown records and the other explicitly listed
 * features are unavailable to these linear continuation profiles.
 */
import { stableJson, type HistoryEvent, type MoleculeDocument } from "@slapgene/core";

export type ControlledHistoryDiagnosticCode =
  | "codec.history.native-positive-invalid"
  | "codec.history.native-positive-unsupported"
  | "codec.history.native-positive-unverified"
  | "codec.history.native-positive-too-large";

type ControlledHistoryOperationLabel = "replace" | "insert";

type ControlledHistoryCandidateEdit =
  | { readonly kind: "replace"; readonly position: number }
  | { readonly kind: "insert"; readonly position: number; readonly base: string };

type ControlledHistoryRepresentationKind =
  | "replace-complement-empty-summary"
  | "replace-complement-range-summary"
  | "insert-literal-base-position-summary";

interface ControlledHistoryRepresentation {
  readonly kind: ControlledHistoryRepresentationKind;
  readonly editKind: ControlledHistoryOperationLabel;
  readonly editEncoding: "complement-base" | "literal-base";
  readonly summary: "empty" | "replace-range" | "insert-position";
}

const CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION: ControlledHistoryRepresentation =
  Object.freeze({
    kind: "replace-complement-empty-summary",
    editKind: "replace",
    editEncoding: "complement-base",
    summary: "empty",
  });

const CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION: ControlledHistoryRepresentation =
  Object.freeze({
    kind: "replace-complement-range-summary",
    editKind: "replace",
    editEncoding: "complement-base",
    summary: "replace-range",
  });

const CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION: ControlledHistoryRepresentation =
  Object.freeze({
    kind: "insert-literal-base-position-summary",
    editKind: "insert",
    editEncoding: "literal-base",
    summary: "insert-position",
  });

interface ControlledHistoryRequiredEvidence {
  readonly sourceMolecule: "dna";
  readonly residueAlphabet: "GATC";
  readonly minimumSourceEvents: 2;
  readonly maximumSourceEvents: "derived-from-xml-nesting-limit";
  readonly availableSnapshotStates: "every-event-state";
  readonly currentSnapshotMatchesSourceDocument: true;
  readonly nativeTreeRootMatchesCurrentEvent: true;
  readonly preservedBasePackets: "known-layout-only";
}

const CONTROLLED_HISTORY_REQUIRED_EVIDENCE: ControlledHistoryRequiredEvidence = Object.freeze({
  sourceMolecule: "dna",
  residueAlphabet: "GATC",
  minimumSourceEvents: 2,
  maximumSourceEvents: "derived-from-xml-nesting-limit",
  availableSnapshotStates: "every-event-state",
  currentSnapshotMatchesSourceDocument: true,
  nativeTreeRootMatchesCurrentEvent: true,
  preservedBasePackets: "known-layout-only",
});

interface ControlledHistoryCardinality {
  readonly branches: 1;
  readonly statesPerEvent: 1;
  readonly rootInputs: 0;
  readonly inputsPerNonRootEvent: 1;
  readonly outputsPerEvent: 1;
  readonly newEventsPerEmission: 1;
  readonly newPriorCurrentNodePacketsPerEmission: 1;
}

const CONTROLLED_HISTORY_CARDINALITY: ControlledHistoryCardinality = Object.freeze({
  branches: 1,
  statesPerEvent: 1,
  rootInputs: 0,
  inputsPerNonRootEvent: 1,
  outputsPerEvent: 1,
  newEventsPerEmission: 1,
  newPriorCurrentNodePacketsPerEmission: 1,
});

interface ControlledHistorySnapshotAvailability {
  readonly requirement: "available";
  readonly scope: "every-event-state";
  readonly priorCurrentSnapshot: "encoded-as-prior-current-node-packet";
  readonly retainedSnapshotDocuments: "preserved";
}

const CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY: ControlledHistorySnapshotAvailability =
  Object.freeze({
    requirement: "available",
    scope: "every-event-state",
    priorCurrentSnapshot: "encoded-as-prior-current-node-packet",
    retainedSnapshotDocuments: "preserved",
  });

interface ControlledHistoryGraphShape {
  readonly kind: "single-branch-linear-root-to-current";
  readonly branching: false;
  readonly rootExecution: "root";
  readonly nonRootExecution: "unavailable";
  readonly extension: "append-single-child-to-current";
  readonly treePromotion: "promote-prior-current-root-resurrectable";
}

const CONTROLLED_HISTORY_GRAPH_SHAPE: ControlledHistoryGraphShape = Object.freeze({
  kind: "single-branch-linear-root-to-current",
  branching: false,
  rootExecution: "root",
  nonRootExecution: "unavailable",
  extension: "append-single-child-to-current",
  treePromotion: "promote-prior-current-root-resurrectable",
});

interface ControlledHistoryPreservationDependency {
  readonly id: string;
  readonly description: string;
}

const CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES: readonly ControlledHistoryPreservationDependency[] =
  Object.freeze([
    Object.freeze({
      id: "source-bytes-immutable",
      description: "The bound source bytes, document and History graph stay unchanged.",
    }),
    Object.freeze({
      id: "binding-fingerprints-match",
      description: "Bytes, document and History fingerprints match the source binding.",
    }),
    Object.freeze({
      id: "opaque-base-packets-byte-identical",
      description: "Retained non-tree, non-DNA, non-node base packets stay byte-identical.",
    }),
    Object.freeze({
      id: "prior-node-packets-byte-identical",
      description: "Prior node snapshot packets stay byte-identical before the appended node.",
    }),
    Object.freeze({
      id: "retained-history-tree-prefix-verbatim",
      description: "The retained current tree root node stays verbatim below the new root.",
    }),
    Object.freeze({
      id: "prior-current-node-promoted-resurrectable",
      description: "The promoted prior current root node gains resurrectable=1.",
    }),
    Object.freeze({
      id: "dna-packet-regenerated-from-edited-residues",
      description: "Only the 0x00 DNA packet residues change to the edited sequence.",
    }),
    Object.freeze({
      id: "tree-packet-regenerated-with-new-current-node",
      description: "The 0x07 tree packet wraps the retained root under the new node.",
    }),
  ]);

type ControlledHistoryReferenceAcceptanceStatus =
  | "internal-verification-only"
  | "external-manifest-gated";

interface ControlledHistoryReferenceAcceptance {
  readonly accepted: false;
  readonly status: ControlledHistoryReferenceAcceptanceStatus;
  readonly detail: string;
}

const CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE: ControlledHistoryReferenceAcceptance =
  Object.freeze({
    accepted: false,
    status: "internal-verification-only",
    detail:
      "Emitted bytes are internally verified only; no reference-application acceptance is claimed.",
  });

type ControlledHistoryRefusalStage =
  | "profile-selection"
  | "source-identity"
  | "document-support"
  | "revision-guard"
  | "graph-shape"
  | "container-preservation"
  | "snapshot-availability"
  | "edit-domain"
  | "serialization-limit"
  | "candidate-verification";

interface ControlledHistoryRefusalCondition {
  readonly id: string;
  readonly stage: ControlledHistoryRefusalStage;
  readonly code: ControlledHistoryDiagnosticCode;
  readonly paths: readonly string[];
  readonly detail: string;
}

interface ControlledHistoryUnavailableFeature {
  readonly feature: string;
  readonly available: false;
  readonly reason: string;
}

const CONTROLLED_HISTORY_UNAVAILABLE_FEATURES: readonly ControlledHistoryUnavailableFeature[] =
  Object.freeze([
    Object.freeze({
      feature: "branching",
      available: false,
      reason: "Linear continuation profiles accept one branch and at most one child per event.",
    }),
    Object.freeze({
      feature: "modifier-records",
      available: false,
      reason:
        "Modifier-only or modifier-bearing node records are excluded from the linear profiles.",
    }),
    Object.freeze({
      feature: "unknown-records",
      available: false,
      reason:
        "Unknown tree elements, unknown packets, opaque spans and legacy blocks stay unavailable.",
    }),
    Object.freeze({
      feature: "multiple-input-occurrences",
      available: false,
      reason: "Linear continuation has one input occurrence on the current edge.",
    }),
    Object.freeze({
      feature: "transform-states",
      available: false,
      reason: "Transform states are not snapshot linear continuations.",
    }),
    Object.freeze({
      feature: "unavailable-snapshots",
      available: false,
      reason: "Every retained snapshot in a linear continuation must be available.",
    }),
    Object.freeze({
      feature: "retained-source-packets",
      available: false,
      reason: "Retained SnapGene source packets and opaque records are excluded from regeneration.",
    }),
  ]);

const CODES = Object.freeze({
  invalid: "codec.history.native-positive-invalid",
  unsupported: "codec.history.native-positive-unsupported",
  unverified: "codec.history.native-positive-unverified",
  tooLarge: "codec.history.native-positive-too-large",
}) as Readonly<
  Record<"invalid" | "unsupported" | "unverified" | "tooLarge", ControlledHistoryDiagnosticCode>
>;

const CONTROLLED_HISTORY_SHARED_REFUSAL_CONDITIONS: readonly ControlledHistoryRefusalCondition[] =
  Object.freeze([
    refusal("unknown-legacy-variant", "profile-selection", CODES.invalid, ["$.candidate.variant"]),
    refusal("malformed-operation-profile", "profile-selection", CODES.invalid, [
      "$.candidate.profile",
    ]),
    refusal("unparseable-source-bytes", "source-identity", CODES.unverified, ["$.source.bytes"]),
    refusal("source-document-not-encoded-by-bytes", "source-identity", CODES.unverified, [
      "$.source.document",
    ]),
    refusal("source-history-not-decodable", "source-identity", CODES.unsupported, [
      "$.source.history",
    ]),
    refusal("source-history-not-retained-by-bytes", "source-identity", CODES.unverified, [
      "$.source.history",
    ]),
    refusal("source-binding-mismatch", "source-identity", CODES.unverified, ["$.source.binding"]),
    refusal("unsupported-source-document", "document-support", CODES.unsupported, [
      "$.source.document",
    ]),
    refusal("unsafe-successor-revision", "revision-guard", CODES.unsupported, [
      "$.source.document.revision",
    ]),
    refusal("unsupported-history-graph-shape", "graph-shape", CODES.unsupported, [
      "$.source.history",
    ]),
    refusal("unavailable-or-inconsistent-snapshot", "snapshot-availability", CODES.unsupported, [
      "$.source.history",
    ]),
    refusal("unsupported-packet-layout", "container-preservation", CODES.unsupported, [
      "$.source.bytes",
      "$.source.history.tree",
    ]),
    refusal("source-packet-budget", "container-preservation", CODES.tooLarge, [
      "$.source.bytes",
      "$.source.history.tree",
    ]),
    refusal("history-tree-depth-exhausted", "container-preservation", CODES.unsupported, [
      "$.source.history.tree",
    ]),
    refusal("candidate-serialization-limit", "serialization-limit", CODES.tooLarge, [
      "$.candidate",
      "$.candidate.history.tree",
      "$.candidate.history.parentSnapshot",
      "$.candidate.history.priorCurrentSnapshot",
    ]),
    refusal("candidate-internal-verification-failure", "candidate-verification", CODES.unverified, [
      "$.candidate",
    ]),
  ]);

function refusal(
  id: string,
  stage: ControlledHistoryRefusalStage,
  code: ControlledHistoryDiagnosticCode,
  paths: readonly string[],
): ControlledHistoryRefusalCondition {
  return Object.freeze({
    id,
    stage,
    code,
    paths: Object.freeze([...paths]),
    detail: id.replaceAll("-", " "),
  });
}

export interface ControlledHistoryOperationProfile {
  readonly profile: string;
  readonly operation: {
    readonly label: ControlledHistoryOperationLabel;
    readonly representation: ControlledHistoryRepresentation;
  };
  readonly edit: ControlledHistoryCandidateEdit;
  readonly operationLabel: ControlledHistoryOperationLabel;
  readonly operationSummary: Readonly<Record<string, string>>;
  readonly requiredEvidence: ControlledHistoryRequiredEvidence;
  readonly cardinality: ControlledHistoryCardinality;
  readonly snapshotAvailability: ControlledHistorySnapshotAvailability;
  readonly graphShape: ControlledHistoryGraphShape;
  readonly preservationDependencies: readonly ControlledHistoryPreservationDependency[];
  readonly unavailableFeatures: readonly ControlledHistoryUnavailableFeature[];
  readonly referenceAcceptance: ControlledHistoryReferenceAcceptance;
  readonly refusalConditions: readonly ControlledHistoryRefusalCondition[];
}

interface ControlledHistoryOperationProfileSpec {
  readonly profile: string;
  readonly operationLabel: ControlledHistoryOperationLabel;
  readonly representation: ControlledHistoryRepresentation;
  readonly edit: ControlledHistoryCandidateEdit;
  readonly referenceAcceptance?: ControlledHistoryReferenceAcceptance;
}

const COMPLEMENT_BY_BASE: Readonly<Record<string, string>> = Object.freeze({
  G: "C",
  A: "T",
  T: "A",
  C: "G",
});

function isControlledHistoryBase(base: string): boolean {
  return base.length === 1 && "GATC".includes(base);
}

function controlledHistoryEditRequirement(edit: ControlledHistoryCandidateEdit): string {
  if (edit.kind === "replace") {
    return `Fixed Replace ${String(edit.position)} requires a GATC sequence of at least ${String(edit.position)} bases`;
  }
  return `Fixed insert ${edit.base} at 0-based position ${String(edit.position)} requires a GATC sequence of at least ${String(edit.position)} bases`;
}

function applyReplaceEdit(
  residues: string,
  edit: Extract<ControlledHistoryCandidateEdit, { readonly kind: "replace" }>,
): string | null {
  if (!Number.isInteger(edit.position) || edit.position < 1 || residues.length < edit.position) {
    return null;
  }
  const index = edit.position - 1;
  const base = residues.charAt(index);
  const replacement = COMPLEMENT_BY_BASE[base];
  if (replacement === undefined || replacement === base) return null;
  return `${residues.slice(0, index)}${replacement}${residues.slice(index + 1)}`;
}

function applyInsertEdit(
  residues: string,
  edit: Extract<ControlledHistoryCandidateEdit, { readonly kind: "insert" }>,
): string | null {
  if (!Number.isInteger(edit.position) || edit.position < 0 || edit.position > residues.length) {
    return null;
  }
  if (!isControlledHistoryBase(edit.base)) return null;
  return `${residues.slice(0, edit.position)}${edit.base}${residues.slice(edit.position)}`;
}

function applyControlledHistoryEdit(
  residues: string,
  edit: ControlledHistoryCandidateEdit,
): string | null {
  if (!/^[GATC]+$/u.test(residues)) return null;
  if (edit.kind === "replace") return applyReplaceEdit(residues, edit);
  return applyInsertEdit(residues, edit);
}

function controlledHistoryOperationSummary(
  representation: ControlledHistoryRepresentation,
  edit: ControlledHistoryCandidateEdit,
): Readonly<Record<string, string>> {
  if (representation.summary === "empty") return Object.freeze({});
  if (representation.summary === "replace-range") {
    const position = String(edit.position - 1);
    return Object.freeze({ manipulation: "replace", val1: position, val2: position });
  }
  return Object.freeze({ manipulation: "insertAt", val1: String(edit.position) });
}

function editRefusalCondition(
  edit: ControlledHistoryCandidateEdit,
): ControlledHistoryRefusalCondition {
  return Object.freeze({
    id: edit.kind === "replace" ? "edit-domain-replace" : "edit-domain-insert",
    stage: "edit-domain",
    code: CODES.unsupported,
    paths: Object.freeze(["$.source.document.residues"]),
    detail: controlledHistoryEditRequirement(edit),
  });
}

function replaceRepresentationKind(
  summary: ControlledHistoryRepresentation["summary"],
): ControlledHistoryRepresentationKind | null {
  if (summary === "empty") return "replace-complement-empty-summary";
  if (summary === "replace-range") return "replace-complement-range-summary";
  return null;
}

function replaceRepresentationIssue(
  representation: ControlledHistoryRepresentation,
): string | null {
  const expectedKind = replaceRepresentationKind(representation.summary);
  if (
    expectedKind === null ||
    representation.editEncoding !== "complement-base" ||
    representation.kind !== expectedKind
  ) {
    return "replace operation requires a complement-base replace representation";
  }
  return null;
}

function insertRepresentationIssue(representation: ControlledHistoryRepresentation): string | null {
  if (
    representation.kind !== "insert-literal-base-position-summary" ||
    representation.editEncoding !== "literal-base" ||
    representation.summary !== "insert-position"
  ) {
    return "insert operation requires the literal-base position representation";
  }
  return null;
}

function representationIssue(
  operationLabel: ControlledHistoryOperationLabel,
  representation: ControlledHistoryRepresentation,
  edit: ControlledHistoryCandidateEdit,
): string | null {
  if (operationLabel !== edit.kind || representation.editKind !== edit.kind) {
    return "operation label, edit and representation edit kind must agree";
  }
  return edit.kind === "replace"
    ? replaceRepresentationIssue(representation)
    : insertRepresentationIssue(representation);
}

function editParameterIssue(edit: ControlledHistoryCandidateEdit): string | null {
  if (!Number.isInteger(edit.position)) return "edit position must be an integer";
  if (edit.kind === "replace" && edit.position < 1) return "replace position must be 1-based";
  if (edit.kind === "insert") {
    if (edit.position < 0) return "insert position must be non-negative";
    if (!isControlledHistoryBase(edit.base)) return "insert base must be one of G, A, T, C";
  }
  return null;
}

function sameStringRecord(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  const leftEntries = Object.entries(left).sort(([a], [b]) => a.localeCompare(b));
  const rightEntries = Object.entries(right).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(leftEntries) === JSON.stringify(rightEntries);
}

function summaryIssue(
  profile: ControlledHistoryOperationProfile,
  expectedSummary: Readonly<Record<string, string>>,
): string | null {
  return sameStringRecord(profile.operationSummary, expectedSummary)
    ? null
    : "operation summary does not match the declared representation and edit";
}

function unavailableFeaturesIssue(
  features: readonly ControlledHistoryUnavailableFeature[],
): string | null {
  if (features.length === 0) return "profiles must declare unavailable features";
  for (const feature of features) {
    if (feature.available !== false) {
      return "profiles must keep unavailable features unavailable";
    }
    if (feature.feature.trim().length === 0 || feature.reason.trim().length === 0) {
      return "unavailable features must declare a feature and reason";
    }
  }
  return null;
}

function profileMetadataIssue(profile: ControlledHistoryOperationProfile): string | null {
  if (profile.profile.trim().length === 0) return "profile id must be non-empty";
  if (profile.operationLabel !== profile.operation.label) {
    return "operationLabel alias must match operation.label";
  }
  if (profile.referenceAcceptance.accepted !== false) {
    return "profiles must not claim reference acceptance";
  }
  if (profile.refusalConditions.length === 0) return "profiles must declare refusal conditions";
  if (profile.preservationDependencies.length === 0) {
    return "profiles must declare preservation dependencies";
  }
  return unavailableFeaturesIssue(profile.unavailableFeatures);
}

function controlledHistoryProfileIssue(profile: ControlledHistoryOperationProfile): string | null {
  const metadataIssue = profileMetadataIssue(profile);
  if (metadataIssue !== null) return metadataIssue;
  const representationIssueValue = representationIssue(
    profile.operation.label,
    profile.operation.representation,
    profile.edit,
  );
  if (representationIssueValue !== null) return representationIssueValue;
  const parameterIssue = editParameterIssue(profile.edit);
  if (parameterIssue !== null) return parameterIssue;
  const expectedSummary = controlledHistoryOperationSummary(
    profile.operation.representation,
    profile.edit,
  );
  return summaryIssue(profile, expectedSummary);
}

function operationProfileFromSpec(
  spec: ControlledHistoryOperationProfileSpec,
): ControlledHistoryOperationProfile {
  const operationSummary = controlledHistoryOperationSummary(spec.representation, spec.edit);
  return Object.freeze({
    profile: spec.profile,
    operation: Object.freeze({
      label: spec.operationLabel,
      representation: spec.representation,
    }),
    edit: Object.freeze({ ...spec.edit }),
    operationLabel: spec.operationLabel,
    operationSummary,
    requiredEvidence: CONTROLLED_HISTORY_REQUIRED_EVIDENCE,
    cardinality: CONTROLLED_HISTORY_CARDINALITY,
    snapshotAvailability: CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY,
    graphShape: CONTROLLED_HISTORY_GRAPH_SHAPE,
    preservationDependencies: CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES,
    unavailableFeatures: CONTROLLED_HISTORY_UNAVAILABLE_FEATURES,
    referenceAcceptance:
      spec.referenceAcceptance ?? CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE,
    refusalConditions: Object.freeze([
      ...CONTROLLED_HISTORY_SHARED_REFUSAL_CONDITIONS,
      editRefusalCondition(spec.edit),
    ]),
  });
}

function createControlledHistoryOperationProfile(
  spec: ControlledHistoryOperationProfileSpec,
): ControlledHistoryOperationProfile {
  const profile = operationProfileFromSpec(spec);
  const issue = controlledHistoryProfileIssue(profile);
  if (issue !== null) {
    throw new RangeError(`Invalid controlled History operation profile: ${issue}`);
  }
  return profile;
}

const NATIVE_HISTORY_REPLACE_COMPLEMENT_EMPTY_SUMMARY_PROFILE =
  "snapgene-native-history-replace-complement-empty-summary-linear-v1" as const;
const NATIVE_HISTORY_REPLACE_COMPLEMENT_RANGE_SUMMARY_PROFILE =
  "snapgene-native-history-replace-complement-range-summary-linear-v1" as const;
const NATIVE_HISTORY_INSERT_LITERAL_BASE_PROFILE =
  "snapgene-native-history-insert-literal-base-linear-v1" as const;

interface NativeHistoryProfileRegistryEntry {
  readonly family: "replace-complement" | "insert-literal-base";
  readonly profile: string;
  readonly operationLabel: ControlledHistoryOperationLabel;
  readonly representation: ControlledHistoryRepresentation;
  readonly editKind: ControlledHistoryOperationLabel;
  readonly editEncoding: "complement-base" | "literal-base";
  readonly summary: ControlledHistoryRepresentation["summary"];
  readonly linearContinuation: true;
  readonly referenceAcceptance: ControlledHistoryReferenceAcceptance;
  readonly unavailableFeatures: readonly ControlledHistoryUnavailableFeature[];
}

const NATIVE_HISTORY_PROFILE_REGISTRY: readonly NativeHistoryProfileRegistryEntry[] = Object.freeze(
  [
    Object.freeze({
      family: "replace-complement",
      profile: NATIVE_HISTORY_REPLACE_COMPLEMENT_EMPTY_SUMMARY_PROFILE,
      operationLabel: "replace",
      representation: CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION,
      editKind: "replace",
      editEncoding: "complement-base",
      summary: "empty",
      linearContinuation: true as const,
      referenceAcceptance: CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE,
      unavailableFeatures: CONTROLLED_HISTORY_UNAVAILABLE_FEATURES,
    }),
    Object.freeze({
      family: "replace-complement",
      profile: NATIVE_HISTORY_REPLACE_COMPLEMENT_RANGE_SUMMARY_PROFILE,
      operationLabel: "replace",
      representation: CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
      editKind: "replace",
      editEncoding: "complement-base",
      summary: "replace-range",
      linearContinuation: true as const,
      referenceAcceptance: CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE,
      unavailableFeatures: CONTROLLED_HISTORY_UNAVAILABLE_FEATURES,
    }),
    Object.freeze({
      family: "insert-literal-base",
      profile: NATIVE_HISTORY_INSERT_LITERAL_BASE_PROFILE,
      operationLabel: "insert",
      representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
      editKind: "insert",
      editEncoding: "literal-base",
      summary: "insert-position",
      linearContinuation: true as const,
      referenceAcceptance: CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE,
      unavailableFeatures: CONTROLLED_HISTORY_UNAVAILABLE_FEATURES,
    }),
  ],
);

interface NativeHistoryContinuationMatchInput {
  readonly importedDocument: MoleculeDocument;
  readonly currentDocument: MoleculeDocument;
  readonly event: HistoryEvent;
}

type NativeHistoryContinuationMatch =
  | {
      readonly ok: true;
      readonly profile: ControlledHistoryOperationProfile;
    }
  | {
      readonly ok: false;
      readonly reason: "malformed" | "unsupported";
      readonly detail: string;
    };

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isStringRecord(value: unknown): value is Readonly<Record<string, string>> {
  const record = asRecord(value);
  if (record === null) return false;
  return Object.values(record).every((entry) => typeof entry === "string");
}

function malformedMatch(detail: string): NativeHistoryContinuationMatch {
  return { ok: false, reason: "malformed", detail };
}

function unsupportedMatch(detail: string): NativeHistoryContinuationMatch {
  return { ok: false, reason: "unsupported", detail };
}

function readContributionSummary(event: HistoryEvent): {
  readonly ok: boolean;
  readonly summary: Readonly<Record<string, string>> | null;
} {
  const contribution = event.inputs[0]?.contribution;
  if (contribution?.kind !== "unknown") return { ok: true, summary: null };
  if (!isStringRecord(contribution.raw)) return { ok: false, summary: null };
  return { ok: true, summary: contribution.raw };
}

function readSnapgeneInputSummary(event: HistoryEvent): {
  readonly ok: boolean;
  readonly summary: Readonly<Record<string, string>> | null;
} {
  const snapgene = asRecord(event.operation.parameters["snapgene"]);
  const inputSummaries = snapgene?.["inputSummaries"];
  if (inputSummaries === undefined) return { ok: true, summary: null };
  if (!Array.isArray(inputSummaries) || inputSummaries.length !== 1) {
    return { ok: false, summary: null };
  }
  const rawSummary = asRecord(inputSummaries[0]);
  if (rawSummary === null || !isStringRecord(rawSummary)) return { ok: false, summary: null };
  return { ok: true, summary: rawSummary };
}

function eventOperationSummary(event: HistoryEvent): Readonly<Record<string, string>> | null {
  const contribution = readContributionSummary(event);
  if (!contribution.ok) return null;
  const inputSummary = readSnapgeneInputSummary(event);
  if (!inputSummary.ok) return null;
  if (
    contribution.summary !== null &&
    inputSummary.summary !== null &&
    stableJson(contribution.summary) !== stableJson(inputSummary.summary)
  ) {
    return null;
  }
  if (contribution.summary !== null) return contribution.summary;
  if (inputSummary.summary !== null) return inputSummary.summary;
  return isStringRecord(event.operation.parameters) ? event.operation.parameters : null;
}

function matchReplaceProfile(
  before: string,
  after: string,
  summary: Readonly<Record<string, string>>,
  event: HistoryEvent,
): NativeHistoryContinuationMatch {
  let mismatchIndex = -1;
  for (let index = 0; index < before.length; index += 1) {
    if (before.charAt(index) === after.charAt(index)) continue;
    if (mismatchIndex !== -1) {
      return unsupportedMatch("Residue change is not a single-base replace complement operation");
    }
    mismatchIndex = index;
  }
  if (mismatchIndex === -1) return unsupportedMatch("Residue change has no replaced base");
  const original = before.charAt(mismatchIndex);
  const replacement = after.charAt(mismatchIndex);
  if (!isControlledHistoryBase(original) || COMPLEMENT_BY_BASE[original] !== replacement) {
    return unsupportedMatch("Residue change is not a GATC base-complement replacement");
  }
  if (event.operation.label !== "replace") {
    return unsupportedMatch("Replace residue change requires the replace operation label");
  }
  const edit: ControlledHistoryCandidateEdit = { kind: "replace", position: mismatchIndex + 1 };
  if (Object.keys(summary).length === 0) {
    return {
      ok: true,
      profile: createControlledHistoryOperationProfile({
        profile: NATIVE_HISTORY_REPLACE_COMPLEMENT_EMPTY_SUMMARY_PROFILE,
        operationLabel: "replace",
        representation: CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION,
        edit,
      }),
    };
  }
  const expectedRange = {
    manipulation: "replace",
    val1: String(mismatchIndex),
    val2: String(mismatchIndex),
  };
  if (!sameStringRecord(summary, expectedRange)) {
    return unsupportedMatch(
      "Replace summary does not match an empty or matching replace-range profile",
    );
  }
  return {
    ok: true,
    profile: createControlledHistoryOperationProfile({
      profile: NATIVE_HISTORY_REPLACE_COMPLEMENT_RANGE_SUMMARY_PROFILE,
      operationLabel: "replace",
      representation: CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
      edit,
    }),
  };
}

function parseInsertPosition(summary: Readonly<Record<string, string>>): number | null {
  if (Object.keys(summary).length !== 2 || summary["manipulation"] !== "insertAt") return null;
  const rawPosition = summary["val1"];
  if (rawPosition === undefined || !/^\d+$/u.test(rawPosition)) return null;
  const position = Number(rawPosition);
  if (!Number.isSafeInteger(position) || String(position) !== rawPosition) return null;
  return position;
}

function matchInsertProfile(
  before: string,
  after: string,
  summary: Readonly<Record<string, string>>,
  event: HistoryEvent,
): NativeHistoryContinuationMatch {
  const position = parseInsertPosition(summary);
  if (position === null || position > before.length) {
    return malformedMatch("Insert summary must carry one non-negative insertAt position");
  }
  const base = after.charAt(position);
  if (
    !isControlledHistoryBase(base) ||
    after.slice(0, position) !== before.slice(0, position) ||
    after.slice(position + 1) !== before.slice(position)
  ) {
    return unsupportedMatch("Residue change is not the summarized literal-base insertion");
  }
  if (event.operation.label !== "insert") {
    return unsupportedMatch("Insert residue change requires the insert operation label");
  }
  return {
    ok: true,
    profile: createControlledHistoryOperationProfile({
      profile: NATIVE_HISTORY_INSERT_LITERAL_BASE_PROFILE,
      operationLabel: "insert",
      representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
      edit: { kind: "insert", position, base },
    }),
  };
}

function continuationDocumentIssue(
  importedDocument: MoleculeDocument,
  currentDocument: MoleculeDocument,
): string | null {
  if (importedDocument.molecule !== "dna" || currentDocument.molecule !== "dna") {
    return "Linear continuation profiles support DNA documents only";
  }
  if (
    !/^[GATC]*$/u.test(importedDocument.residues) ||
    !/^[GATC]*$/u.test(currentDocument.residues)
  ) {
    return "Linear continuation profiles require the GATC residue alphabet";
  }
  return null;
}

function continuationEventIssue(event: HistoryEvent): string | null {
  if (
    event.operation.execution.kind !== "unavailable" ||
    event.operation.execution.reason !== null
  ) {
    return "Linear continuation requires unavailable non-root execution";
  }
  if (event.legacyBlocks.length > 0) {
    return "Unknown or opaque legacy records are unavailable to linear profiles";
  }
  const snapgene = asRecord(event.operation.parameters["snapgene"]);
  if (snapgene?.["modifier"] !== undefined && snapgene["modifier"] !== null) {
    return "Modifier-bearing node records are unavailable to linear profiles";
  }
  return null;
}

function matchLinearContinuationEvent(
  input: NativeHistoryContinuationMatchInput,
): NativeHistoryContinuationMatch {
  const { importedDocument, currentDocument, event } = input;
  const documentIssue = continuationDocumentIssue(importedDocument, currentDocument);
  if (documentIssue !== null) return unsupportedMatch(documentIssue);
  const eventIssue = continuationEventIssue(event);
  if (eventIssue !== null) return unsupportedMatch(eventIssue);
  const summary = eventOperationSummary(event);
  if (summary === null) {
    return malformedMatch("Operation summary is malformed or conflicting");
  }
  const before = importedDocument.residues;
  const after = currentDocument.residues;
  if (before === after) return unsupportedMatch("Linear continuation requires a residue change");
  if (before.length === after.length) return matchReplaceProfile(before, after, summary, event);
  if (after.length === before.length + 1) return matchInsertProfile(before, after, summary, event);
  return unsupportedMatch("Residue change is outside the supported linear profiles");
}

export const nativeHistoryProfiles = Object.freeze({
  CODES,
  CONTROLLED_HISTORY_DIAGNOSTIC_CODES: CODES,
  CONTROLLED_HISTORY_REQUIRED_EVIDENCE,
  CONTROLLED_HISTORY_CARDINALITY,
  CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY,
  CONTROLLED_HISTORY_GRAPH_SHAPE,
  CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES,
  CONTROLLED_HISTORY_UNAVAILABLE_FEATURES,
  CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION,
  CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
  CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
  CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE,
  NATIVE_HISTORY_PROFILE_REGISTRY,
  createControlledHistoryOperationProfile,
  controlledHistoryProfileIssue,
  applyControlledHistoryEdit,
  controlledHistoryEditRequirement,
  controlledHistoryOperationSummary,
  matchLinearContinuationEvent,
});
