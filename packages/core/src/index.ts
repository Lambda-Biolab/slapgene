/**
 * Public surface of `@slapgene/core`: the named exports that consumers in this
 * repository import, enumerated mechanically from every import site (value,
 * type-only, namespace and subpath forms) across apps, packages, tests and
 * scripts, and verified by `npm run typecheck` in every workspace.
 *
 * This barrel is a contract, not a convenience: internal schemas, draft types
 * and helpers stay module-private. Add a name here only when a consumer
 * proves it needs the public surface; the dead-export ratchet in
 * `scripts/dead-code/` measures what leaks past it.
 */
export { revisionSchema, stableIdSchema, timestampSchema } from "./scalars.js";
export type { StableId, Timestamp } from "./scalars.js";
export { checkJsonResourceBounds, formatPath } from "./json.js";
export type { JsonObject, JsonValue } from "./json.js";
export {
  SCHEMA_VERSION,
  appendDiagnostic,
  diagnostic,
  fromZodError,
  parseJsonText,
  rebaseDiagnostics,
} from "./validation.js";
export type { Diagnostic, Severity, ValidationResult } from "./validation.js";
export {
  caretSpan,
  isRangeSpan,
  parseSpan,
  rangeSpan,
  spanContains,
  spanLength,
  spanWithin,
  spanWithinIssues,
  spansEqual,
  spansIntersect,
  splitCircularRange,
} from "./span.js";
export type { RangeSpan, Span } from "./span.js";
export {
  DNA_IUPAC_ALPHABET,
  DOCUMENT_LIMITS,
  PROTEIN_IUPAC_ALPHABET,
  RNA_IUPAC_ALPHABET,
  featureIssues,
  findInvalidResidue,
  moleculeDocumentFromDraft,
  parseMoleculeDocument,
  parseMoleculeDocumentJson,
  primerSchema,
  topologySchema,
  validateMoleculeDocument,
} from "./document.js";
export type {
  Feature,
  FeatureLocation,
  FeatureSegment,
  MethylationFlags,
  MoleculeDocument,
  MoleculeType,
  Primer,
  ProvenanceRecord,
  Qualifier,
  Strand,
  Topology,
  Translation,
  TranslationFrame,
} from "./document.js";
export {
  EMPTY_DOCUMENT_PROPERTIES,
  documentPropertiesFromMetadata,
  documentPropertiesIssues,
  parseDocumentProperties,
} from "./properties.js";
export type { DocumentProperties, DocumentReference } from "./properties.js";
export {
  GEL_LIMITS,
  documentKind,
  gelDocumentFromDraft,
  gelPrimerSchema,
  isGelDocument,
  isMoleculeDocument,
  parseDocument,
  parseGelDocument,
} from "./gel.js";
export type {
  Document,
  GelBuffer,
  GelDocument,
  GelLane,
  GelLaneMode,
  GelPcr,
  GelPrimer,
} from "./gel.js";
export {
  PRIMER_HYBRIDIZATION_ANCHORINGS,
  PRIMER_HYBRIDIZATION_MISMATCH_POLICIES,
  PRIMER_HYBRIDIZATION_POLICY_LIMITS,
  isPrimerHybridizationAnchoring,
  isPrimerHybridizationMismatchPolicy,
  primerHybridizationPolicySchema,
} from "./primer-policy.js";
export type {
  PrimerHybridizationAnchoring,
  PrimerHybridizationMismatchPolicy,
  PrimerHybridizationPolicy,
} from "./primer-policy.js";
export {
  commandAgainstDocumentIssues,
  commandScopeForOperation,
  mutationOperationIssues,
  mutationOperationSchema,
  parseDocumentCommand,
  parseDocumentCommandJson,
  validateDocumentCommand,
} from "./command.js";
export type {
  CompoundOperation,
  DeleteOperation,
  DocumentCommand,
  DocumentOperation,
  InsertOperation,
  MutationOperation,
  SelectionOperation,
  SetTopologyOperation,
} from "./command.js";
export { parseTransactionResult, validateTransactionResult } from "./transaction.js";
export type {
  AcceptedTransaction,
  RejectedTransaction,
  TransactionRejectionReason,
  TransactionResult,
} from "./transaction.js";
export { parseHistoryGraph, validateHistoryGraph } from "./history.js";
export type { HistoryEvent, HistoryGraph, HistoryState } from "./history.js";
export {
  PRESERVATION_FEATURES,
  computeDirtyState,
  parseLoadResult,
  parseRepositoryCapabilities,
  parseSaveRequest,
  parseSaveResult,
  savePointSchema,
  validateLoadResult,
  validateRepositoryCapabilities,
  validateSaveRequest,
  validateSaveResult,
} from "./repository.js";
export type {
  DocumentRepository,
  LoadResult,
  PreservationFeature,
  RepositoryCapabilities,
  SavePoint,
  SaveRequest,
  SaveResult,
} from "./repository.js";
export {
  parseScienceCapability,
  parseScienceRequest,
  parseScienceResult,
  validateScienceRequest,
  validateScienceResult,
} from "./science.js";
export type {
  ScienceCapability,
  ScienceEngine,
  ScienceErrorResult,
  ScienceRequest,
  ScienceResult,
  ScienceSequenceInput,
} from "./science.js";
export {
  complementResidues,
  editDelete,
  editInsert,
  editReplace,
  editReverseComplement,
  reverseComplementResidues,
} from "./editing.js";
export { remapProjectedFeature } from "./feature-remap.js";
export type { FeatureRemapDecision } from "./feature-remap.js";
export {
  appendSnapshotEvent,
  createRootHistory,
  withoutActiveDocumentMetadata,
  withoutNativePreservationContext,
} from "./history-runtime.js";
export {
  DocumentAuthority,
  parseAuthorityCheckpoint,
  restoreAuthorityCheckpoint,
  validateAuthorityCheckpoint,
} from "./authority.js";
export type {
  AuthorityCheckpoint,
  AuthorityOptions,
  AuthoritySeed,
  SelectionState,
} from "./authority.js";
export { stableJson } from "./runtime/stable-json.js";
