/**
 * Test-only adapter for the legacy controlled candidate profiles.
 *
 * Reusable operation profile metadata, validation and edit helpers live in the
 * production-owned `history-snapgene-profiles.ts` registry. This module keeps
 * only the historical D1/D3/D4/D5 fixture profile selections and their
 * reference-acceptance evidence labels.
 */
import {
  nativeHistoryProfiles,
  type ControlledHistoryDiagnosticCode,
  type ControlledHistoryOperationProfile,
} from "../src/history-snapgene-profiles.js";

export type { ControlledHistoryDiagnosticCode, ControlledHistoryOperationProfile };
export type ControlledHistoryOperationLabel =
  ControlledHistoryOperationProfile["operation"]["label"];
export type ControlledHistoryCandidateEdit = ControlledHistoryOperationProfile["edit"];
export type ControlledHistoryRepresentationKind =
  ControlledHistoryOperationProfile["operation"]["representation"]["kind"];
export type ControlledHistoryRepresentation =
  ControlledHistoryOperationProfile["operation"]["representation"];
export type ControlledHistoryRequiredEvidence =
  ControlledHistoryOperationProfile["requiredEvidence"];
export type ControlledHistoryCardinality = ControlledHistoryOperationProfile["cardinality"];
export type ControlledHistorySnapshotAvailability =
  ControlledHistoryOperationProfile["snapshotAvailability"];
export type ControlledHistoryGraphShape = ControlledHistoryOperationProfile["graphShape"];
export type ControlledHistoryPreservationDependency =
  ControlledHistoryOperationProfile["preservationDependencies"][number];
export type ControlledHistoryReferenceAcceptance =
  ControlledHistoryOperationProfile["referenceAcceptance"];
export type ControlledHistoryRefusalCondition =
  ControlledHistoryOperationProfile["refusalConditions"][number];

export const NATIVE_HISTORY_FIXED_REPLACE_PROFILE =
  "snapgene-native-history-synthetic-replace-8-v1" as const;
export const NATIVE_HISTORY_FIXED_INSERT_PROFILE =
  "snapgene-native-history-synthetic-insert-at-10-v1" as const;
export const NATIVE_HISTORY_FIXED_INSERT_5_PROFILE =
  "snapgene-native-history-synthetic-insert-at-5-v1" as const;

/** 1-based sequence position replaced by the fixed synthetic replacement. */
export const FIXED_REPLACE_POSITION = 8;
/** 0-based sequence position used by the fixed synthetic insertion. */
export const FIXED_INSERT_POSITION = 10;
/** 0-based sequence position used by the repeated fixed synthetic insertion. */
export const FIXED_INSERT_5_POSITION = 5;

type ProfileRegistry = typeof nativeHistoryProfiles;
type RequiredEvidenceValue = ProfileRegistry["CONTROLLED_HISTORY_REQUIRED_EVIDENCE"];
type CardinalityValue = ProfileRegistry["CONTROLLED_HISTORY_CARDINALITY"];
type SnapshotAvailabilityValue = ProfileRegistry["CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY"];
type GraphShapeValue = ProfileRegistry["CONTROLLED_HISTORY_GRAPH_SHAPE"];
type PreservationDependenciesValue =
  ProfileRegistry["CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES"];
type UnavailableFeaturesValue = ProfileRegistry["CONTROLLED_HISTORY_UNAVAILABLE_FEATURES"];
type RepresentationValue =
  ProfileRegistry["CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION"];
type ReferenceAcceptanceValue = ProfileRegistry["CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE"];
type CreateProfileFunction = ProfileRegistry["createControlledHistoryOperationProfile"];
type OperationProfileSpec = Parameters<CreateProfileFunction>[0];
type OperationSummaryFunction = ProfileRegistry["controlledHistoryOperationSummary"];
type RegistryValue = ProfileRegistry["NATIVE_HISTORY_PROFILE_REGISTRY"];

export const CONTROLLED_HISTORY_DIAGNOSTIC_CODES =
  nativeHistoryProfiles.CONTROLLED_HISTORY_DIAGNOSTIC_CODES;
export const CONTROLLED_HISTORY_REQUIRED_EVIDENCE: RequiredEvidenceValue =
  nativeHistoryProfiles.CONTROLLED_HISTORY_REQUIRED_EVIDENCE;
export const CONTROLLED_HISTORY_CARDINALITY: CardinalityValue =
  nativeHistoryProfiles.CONTROLLED_HISTORY_CARDINALITY;
export const CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY: SnapshotAvailabilityValue =
  nativeHistoryProfiles.CONTROLLED_HISTORY_SNAPSHOT_AVAILABILITY;
export const CONTROLLED_HISTORY_GRAPH_SHAPE: GraphShapeValue =
  nativeHistoryProfiles.CONTROLLED_HISTORY_GRAPH_SHAPE;
export const CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES: PreservationDependenciesValue =
  nativeHistoryProfiles.CONTROLLED_HISTORY_PRESERVATION_DEPENDENCIES;
export const CONTROLLED_HISTORY_UNAVAILABLE_FEATURES: UnavailableFeaturesValue =
  nativeHistoryProfiles.CONTROLLED_HISTORY_UNAVAILABLE_FEATURES;
export const CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION: RepresentationValue =
  nativeHistoryProfiles.CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION;
export const CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION: RepresentationValue =
  nativeHistoryProfiles.CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION;
export const CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION: RepresentationValue =
  nativeHistoryProfiles.CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION;
export const CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE: ReferenceAcceptanceValue =
  nativeHistoryProfiles.CONTROLLED_HISTORY_INTERNAL_REFERENCE_ACCEPTANCE;
export const NATIVE_HISTORY_PROFILE_REGISTRY: RegistryValue =
  nativeHistoryProfiles.NATIVE_HISTORY_PROFILE_REGISTRY;
export const createControlledHistoryOperationProfile: CreateProfileFunction =
  nativeHistoryProfiles.createControlledHistoryOperationProfile;
export const controlledHistoryProfileIssue = nativeHistoryProfiles.controlledHistoryProfileIssue;
export const applyControlledHistoryEdit = nativeHistoryProfiles.applyControlledHistoryEdit;
export const controlledHistoryEditRequirement =
  nativeHistoryProfiles.controlledHistoryEditRequirement;
export const controlledHistoryOperationSummary: OperationSummaryFunction =
  nativeHistoryProfiles.controlledHistoryOperationSummary;

export type ControlledHistoryCandidateVariant =
  | "d1-empty-summary"
  | "d3-replace-operation-info"
  | "d4-insert-at-10"
  | "d5-insert-at-5";

export type ControlledHistoryCaseId = "D1" | "D3" | "D4" | "D5";

export interface ControlledHistoryCandidateProfile extends ControlledHistoryOperationProfile {
  readonly caseId: ControlledHistoryCaseId;
  readonly variant: ControlledHistoryCandidateVariant;
}

function externalManifestGatedAcceptance(detail: string): ControlledHistoryReferenceAcceptance {
  return Object.freeze({
    accepted: false,
    status: "external-manifest-gated",
    detail,
  });
}

function createLegacyCandidateProfile(
  caseId: ControlledHistoryCaseId,
  variant: ControlledHistoryCandidateVariant,
  spec: OperationProfileSpec,
): ControlledHistoryCandidateProfile {
  return Object.freeze({
    ...createControlledHistoryOperationProfile(spec),
    caseId,
    variant,
  });
}

const D1_CANDIDATE_PROFILE: ControlledHistoryCandidateProfile = createLegacyCandidateProfile(
  "D1",
  "d1-empty-summary",
  {
    profile: NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
    operationLabel: "replace",
    representation: CONTROLLED_REPLACE_COMPLEMENT_EMPTY_SUMMARY_REPRESENTATION,
    edit: { kind: "replace", position: FIXED_REPLACE_POSITION },
    referenceAcceptance: externalManifestGatedAcceptance(
      "D1 historical candidate byte matching runs only when the opt-in D-positive manifest is configured.",
    ),
  },
);

const D3_CANDIDATE_PROFILE: ControlledHistoryCandidateProfile = createLegacyCandidateProfile(
  "D3",
  "d3-replace-operation-info",
  {
    profile: NATIVE_HISTORY_FIXED_REPLACE_PROFILE,
    operationLabel: "replace",
    representation: CONTROLLED_REPLACE_COMPLEMENT_RANGE_SUMMARY_REPRESENTATION,
    edit: { kind: "replace", position: FIXED_REPLACE_POSITION },
  },
);

const D4_CANDIDATE_PROFILE: ControlledHistoryCandidateProfile = createLegacyCandidateProfile(
  "D4",
  "d4-insert-at-10",
  {
    profile: NATIVE_HISTORY_FIXED_INSERT_PROFILE,
    operationLabel: "insert",
    representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
    edit: { kind: "insert", position: FIXED_INSERT_POSITION, base: "A" },
    referenceAcceptance: externalManifestGatedAcceptance(
      "D4 reference readback runs only when the opt-in D4 reference run manifest is configured.",
    ),
  },
);

const D5_CANDIDATE_PROFILE: ControlledHistoryCandidateProfile = createLegacyCandidateProfile(
  "D5",
  "d5-insert-at-5",
  {
    profile: NATIVE_HISTORY_FIXED_INSERT_5_PROFILE,
    operationLabel: "insert",
    representation: CONTROLLED_INSERT_LITERAL_BASE_POSITION_SUMMARY_REPRESENTATION,
    edit: { kind: "insert", position: FIXED_INSERT_5_POSITION, base: "C" },
    referenceAcceptance: externalManifestGatedAcceptance(
      "D5a and D5b reference readback runs only when the opt-in D5 reference manifests are configured.",
    ),
  },
);

export const CONTROLLED_HISTORY_CANDIDATE_PROFILES: readonly ControlledHistoryCandidateProfile[] =
  Object.freeze([
    D1_CANDIDATE_PROFILE,
    D3_CANDIDATE_PROFILE,
    D4_CANDIDATE_PROFILE,
    D5_CANDIDATE_PROFILE,
  ]);

export function selectControlledHistoryCandidateProfile(
  variant: string,
): ControlledHistoryCandidateProfile | null {
  return (
    CONTROLLED_HISTORY_CANDIDATE_PROFILES.find((profile) => profile.variant === variant) ?? null
  );
}
