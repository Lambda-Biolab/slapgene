/**
 * Typed, serializable command envelope.
 *
 * `scope` makes the biological authority explicit: mutation commands change
 * the document revision and history; query and selection commands never do.
 * A selection or viewport operation cannot be expressed as a mutation command
 * because the operation union and scope are cross-checked at validation time.
 *
 * This slice freezes shapes and validates them. It does not execute commands;
 * atomic application, stale detection and undo belong to R2b.
 */
import * as z from "zod";

import {
  DOCUMENT_LIMITS,
  featureIssues,
  featureSchema,
  findInvalidResidue,
  methylationFlagsSchema,
  primerSchema,
  topologySchema,
  translationSchema,
  type Feature,
  type MethylationFlags,
  type MoleculeDocument,
  type MoleculeType,
  type Primer,
  type Topology,
  type Translation,
} from "./document.js";
import {
  documentPropertiesIssues,
  documentPropertiesSchema,
  type DocumentProperties,
} from "./properties.js";
import { revisionSchema, stableIdSchema, type StableId } from "./scalars.js";
import { spanIssues, spanLength, spanSchema, spanWithinIssues, type Span } from "./span.js";
import {
  appendDiagnostic,
  parseContract,
  parseJsonContract,
  rebaseDiagnostics,
  schemaVersionSchema,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

export const commandScopeSchema = z.enum(["mutation", "query", "selection"]);
type CommandScope = z.infer<typeof commandScopeSchema>;

export interface InsertOperation {
  readonly kind: "insert";
  readonly at: Span;
  readonly residues: string;
}

export interface DeleteOperation {
  readonly kind: "delete";
  readonly span: Span;
}

export interface ReplaceOperation {
  readonly kind: "replace";
  readonly span: Span;
  readonly residues: string;
}

type ReverseComplementTarget =
  | { readonly kind: "whole" }
  | { readonly kind: "range"; readonly span: Span };

export interface ReverseComplementOperation {
  readonly kind: "reverse-complement";
  readonly target: ReverseComplementTarget;
}

export interface AddFeatureOperation {
  readonly kind: "add-feature";
  readonly feature: Feature;
}

export interface UpdateFeatureOperation {
  readonly kind: "update-feature";
  readonly featureId: StableId;
  readonly feature: Feature;
}

export interface RemoveFeatureOperation {
  readonly kind: "remove-feature";
  readonly featureId: StableId;
}

export interface AddPrimerOperation {
  readonly kind: "add-primer";
  readonly primer: Primer;
}

export interface UpdatePrimerOperation {
  readonly kind: "update-primer";
  readonly primerId: StableId;
  readonly primer: Primer;
}

export interface RemovePrimerOperation {
  readonly kind: "remove-primer";
  readonly primerId: StableId;
}

export interface AddTranslationOperation {
  readonly kind: "add-translation";
  readonly translation: Translation;
}

export interface UpdateTranslationOperation {
  readonly kind: "update-translation";
  readonly translationId: StableId;
  readonly translation: Translation;
}

export interface RemoveTranslationOperation {
  readonly kind: "remove-translation";
  readonly translationId: StableId;
}

export interface SetTopologyOperation {
  readonly kind: "set-topology";
  readonly topology: Topology;
  readonly origin: number | null;
}

export interface SetMethylationOperation {
  readonly kind: "set-methylation";
  readonly flags: MethylationFlags;
}

export interface SetDocumentPropertiesOperation {
  readonly kind: "set-document-properties";
  readonly name?: string;
  readonly properties: DocumentProperties;
}

export interface CompoundOperation {
  readonly kind: "compound";
  readonly edits: readonly MutationOperation[];
}

export type MutationOperation =
  | InsertOperation
  | DeleteOperation
  | ReplaceOperation
  | ReverseComplementOperation
  | AddFeatureOperation
  | UpdateFeatureOperation
  | RemoveFeatureOperation
  | AddPrimerOperation
  | UpdatePrimerOperation
  | RemovePrimerOperation
  | AddTranslationOperation
  | UpdateTranslationOperation
  | RemoveTranslationOperation
  | SetTopologyOperation
  | SetMethylationOperation
  | SetDocumentPropertiesOperation
  | CompoundOperation;

interface GetDocumentOperation {
  readonly kind: "get-document";
}

interface GetFeatureOperation {
  readonly kind: "get-feature";
  readonly featureId: StableId;
}

interface GetHistoryOperation {
  readonly kind: "get-history";
}

interface SetSelectionOperation {
  readonly kind: "set-selection";
  readonly spans: readonly Span[];
}

interface ClearSelectionOperation {
  readonly kind: "clear-selection";
}

interface SetCaretOperation {
  readonly kind: "set-caret";
  readonly position: number;
}

type QueryOperation = GetDocumentOperation | GetFeatureOperation | GetHistoryOperation;
export type SelectionOperation =
  | SetSelectionOperation
  | ClearSelectionOperation
  | SetCaretOperation;
export type DocumentOperation = MutationOperation | QueryOperation | SelectionOperation;

const positionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const insertOperationSchema = z
  .strictObject({
    kind: z.literal("insert"),
    at: spanSchema,
    residues: z.string().min(1).max(DOCUMENT_LIMITS.maxResidues),
  })
  .readonly();

const deleteOperationSchema = z
  .strictObject({
    kind: z.literal("delete"),
    span: spanSchema,
  })
  .readonly();

const replaceOperationSchema = z
  .strictObject({
    kind: z.literal("replace"),
    span: spanSchema,
    residues: z.string().max(DOCUMENT_LIMITS.maxResidues),
  })
  .readonly();

const reverseComplementTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("whole") }).readonly(),
  z
    .strictObject({
      kind: z.literal("range"),
      span: spanSchema,
    })
    .readonly(),
]);

const reverseComplementOperationSchema = z
  .strictObject({
    kind: z.literal("reverse-complement"),
    target: reverseComplementTargetSchema,
  })
  .readonly();

const addFeatureOperationSchema = z
  .strictObject({
    kind: z.literal("add-feature"),
    feature: featureSchema,
  })
  .readonly();

const updateFeatureOperationSchema = z
  .strictObject({
    kind: z.literal("update-feature"),
    featureId: stableIdSchema,
    feature: featureSchema,
  })
  .readonly();

const removeFeatureOperationSchema = z
  .strictObject({
    kind: z.literal("remove-feature"),
    featureId: stableIdSchema,
  })
  .readonly();

const addPrimerOperationSchema = z
  .strictObject({
    kind: z.literal("add-primer"),
    primer: primerSchema,
  })
  .readonly();

const updatePrimerOperationSchema = z
  .strictObject({
    kind: z.literal("update-primer"),
    primerId: stableIdSchema,
    primer: primerSchema,
  })
  .readonly();

const removePrimerOperationSchema = z
  .strictObject({
    kind: z.literal("remove-primer"),
    primerId: stableIdSchema,
  })
  .readonly();

const addTranslationOperationSchema = z
  .strictObject({
    kind: z.literal("add-translation"),
    translation: translationSchema,
  })
  .readonly();

const updateTranslationOperationSchema = z
  .strictObject({
    kind: z.literal("update-translation"),
    translationId: stableIdSchema,
    translation: translationSchema,
  })
  .readonly();

const removeTranslationOperationSchema = z
  .strictObject({
    kind: z.literal("remove-translation"),
    translationId: stableIdSchema,
  })
  .readonly();

const setTopologyOperationSchema = z
  .strictObject({
    kind: z.literal("set-topology"),
    topology: topologySchema,
    origin: positionSchema.nullable(),
  })
  .readonly();

const setMethylationOperationSchema = z
  .strictObject({
    kind: z.literal("set-methylation"),
    flags: methylationFlagsSchema,
  })
  .readonly();

const setDocumentPropertiesOperationSchema = z
  .strictObject({
    kind: z.literal("set-document-properties"),
    name: z.string().min(1).max(512).optional(),
    properties: documentPropertiesSchema,
  })
  .readonly();

// Reason: `name?: string` in SetDocumentPropertiesOperation is the frozen
// public contract, while zod infers `name?: string | undefined` for an optional
// field. `exactOptionalPropertyTypes` rejects that difference although JSON
// input can never carry an explicit undefined, so the schema is re-typed here.
export const mutationOperationSchema: z.ZodType<MutationOperation> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    insertOperationSchema,
    deleteOperationSchema,
    replaceOperationSchema,
    reverseComplementOperationSchema,
    addFeatureOperationSchema,
    updateFeatureOperationSchema,
    removeFeatureOperationSchema,
    addPrimerOperationSchema,
    updatePrimerOperationSchema,
    removePrimerOperationSchema,
    addTranslationOperationSchema,
    updateTranslationOperationSchema,
    removeTranslationOperationSchema,
    setTopologyOperationSchema,
    setMethylationOperationSchema,
    setDocumentPropertiesOperationSchema,
    z
      .strictObject({
        kind: z.literal("compound"),
        edits: z.array(mutationOperationSchema).min(1).readonly(),
      })
      .readonly(),
  ]),
) as z.ZodType<MutationOperation>;

const getDocumentOperationSchema = z.strictObject({ kind: z.literal("get-document") }).readonly();
const getFeatureOperationSchema = z
  .strictObject({
    kind: z.literal("get-feature"),
    featureId: stableIdSchema,
  })
  .readonly();
const getHistoryOperationSchema = z.strictObject({ kind: z.literal("get-history") }).readonly();
const setSelectionOperationSchema = z
  .strictObject({
    kind: z.literal("set-selection"),
    spans: z.array(spanSchema).max(10_000).readonly(),
  })
  .readonly();
const clearSelectionOperationSchema = z
  .strictObject({ kind: z.literal("clear-selection") })
  .readonly();
const setCaretOperationSchema = z
  .strictObject({
    kind: z.literal("set-caret"),
    position: positionSchema,
  })
  .readonly();

const queryOperationSchema = z.discriminatedUnion("kind", [
  getDocumentOperationSchema,
  getFeatureOperationSchema,
  getHistoryOperationSchema,
]);
const selectionOperationSchema = z.discriminatedUnion("kind", [
  setSelectionOperationSchema,
  clearSelectionOperationSchema,
  setCaretOperationSchema,
]);

const documentOperationSchema: z.ZodType<DocumentOperation> = z.lazy(() =>
  z.union([mutationOperationSchema, queryOperationSchema, selectionOperationSchema]),
);

const documentCommandSchema = z
  .strictObject({
    schemaVersion: schemaVersionSchema,
    commandId: stableIdSchema,
    documentId: stableIdSchema,
    surfaceId: stableIdSchema,
    transactionId: stableIdSchema,
    baseRevision: revisionSchema,
    scope: commandScopeSchema,
    operation: documentOperationSchema,
  })
  .readonly();

export type DocumentCommand = z.infer<typeof documentCommandSchema>;

const MUTATION_KINDS: ReadonlySet<string> = new Set([
  "insert",
  "delete",
  "replace",
  "reverse-complement",
  "add-feature",
  "update-feature",
  "remove-feature",
  "add-primer",
  "update-primer",
  "remove-primer",
  "add-translation",
  "update-translation",
  "remove-translation",
  "set-topology",
  "set-methylation",
  "set-document-properties",
  "compound",
]);
const QUERY_KINDS: ReadonlySet<string> = new Set(["get-document", "get-feature", "get-history"]);

export function commandScopeForOperation(operation: DocumentOperation): CommandScope {
  if (MUTATION_KINDS.has(operation.kind)) {
    return "mutation";
  }
  if (QUERY_KINDS.has(operation.kind)) {
    return "query";
  }
  return "selection";
}

function noLocalIssues(): readonly Diagnostic[] {
  return [];
}

function insertLocalIssues(operation: InsertOperation, path: string): readonly Diagnostic[] {
  const issues: Diagnostic[] = [...spanIssues(operation.at, `${path}.at`)];
  if (operation.at.kind !== "caret") {
    appendDiagnostic(
      issues,
      "command.insert-requires-caret",
      `${path}.at`,
      "Insertion uses a zero-width caret anchor, not a range",
    );
  }
  return issues;
}

function rangeEditLocalIssues(
  operation: DeleteOperation | ReplaceOperation,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [...spanIssues(operation.span, `${path}.span`)];
  if (operation.span.kind !== "range") {
    appendDiagnostic(
      issues,
      "command.edit-requires-range",
      `${path}.span`,
      "Delete and replace target a non-empty half-open range",
    );
  }
  return issues;
}

function reverseComplementLocalIssues(
  operation: ReverseComplementOperation,
  path: string,
): readonly Diagnostic[] {
  if (operation.target.kind !== "range") {
    return [];
  }
  const issues: Diagnostic[] = [...spanIssues(operation.target.span, `${path}.target.span`)];
  if (operation.target.span.kind !== "range") {
    appendDiagnostic(
      issues,
      "command.reverse-complement-requires-range",
      `${path}.target.span`,
      "A targeted reverse complement requires a non-empty range",
    );
  }
  return issues;
}

function updateFeatureLocalIssues(
  operation: UpdateFeatureOperation,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (operation.featureId !== operation.feature.id) {
    appendDiagnostic(
      issues,
      "command.update-feature-id-mismatch",
      `${path}.feature.id`,
      "Updated feature.id must equal featureId",
    );
  }
  issues.push(...featureLocalIssues(operation.feature, `${path}.feature`));
  return issues;
}

function updatePrimerLocalIssues(
  operation: UpdatePrimerOperation,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (operation.primerId !== operation.primer.id) {
    appendDiagnostic(
      issues,
      "command.update-primer-id-mismatch",
      `${path}.primer.id`,
      "Updated primer.id must equal primerId",
    );
  }
  issues.push(...commandResidueIssues(operation.primer.sequence, "dna", `${path}.primer.sequence`));
  return issues;
}

function updateTranslationLocalIssues(
  operation: UpdateTranslationOperation,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (operation.translationId !== operation.translation.id) {
    appendDiagnostic(
      issues,
      "command.update-translation-id-mismatch",
      `${path}.translation.id`,
      "Updated translation.id must equal translationId",
    );
  }
  issues.push(...translationLocalIssues(operation.translation, `${path}.translation`));
  return issues;
}

function setTopologyLocalIssues(
  operation: SetTopologyOperation,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (operation.topology === "linear" && operation.origin !== null) {
    appendDiagnostic(
      issues,
      "command.linear-origin",
      `${path}.origin`,
      "Linear topology has no origin; origin must be null",
    );
  }
  if (operation.topology === "circular" && operation.origin === null) {
    appendDiagnostic(
      issues,
      "command.circular-origin-required",
      `${path}.origin`,
      "Circular topology requires a 0-based origin position",
    );
  }
  return issues;
}

function setDocumentPropertiesLocalIssues(
  operation: SetDocumentPropertiesOperation,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [
    ...rebaseDiagnostics(documentPropertiesIssues(operation.properties), `${path}.properties`),
  ];
  if (
    operation.name !== undefined &&
    (operation.name.length === 0 || operation.name !== operation.name.trim())
  ) {
    appendDiagnostic(
      issues,
      "command.name-blank",
      `${path}.name`,
      "Document name must be non-empty and must not have leading or trailing whitespace",
    );
  }
  return issues;
}

function compoundLocalIssues(operation: CompoundOperation, path: string): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  operation.edits.forEach((edit, index) => {
    const editPath = `${path}.edits[${String(index)}]`;
    if (edit.kind === "compound") {
      appendDiagnostic(
        issues,
        "command.nested-compound",
        editPath,
        "Compound commands are atomic and cannot nest",
      );
      return;
    }
    issues.push(...localOperationIssues(edit, editPath));
  });
  return issues;
}

function selectionLocalIssues(
  operation: SetSelectionOperation,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  operation.spans.forEach((span, index) => {
    issues.push(...spanIssues(span, `${path}.spans[${String(index)}]`));
  });
  return issues;
}

function addFeatureLocalIssues(
  operation: AddFeatureOperation,
  path: string,
): readonly Diagnostic[] {
  return featureLocalIssues(operation.feature, `${path}.feature`);
}

function addPrimerLocalIssues(operation: AddPrimerOperation, path: string): readonly Diagnostic[] {
  return commandResidueIssues(operation.primer.sequence, "dna", `${path}.primer.sequence`);
}

function addTranslationLocalIssues(
  operation: AddTranslationOperation,
  path: string,
): readonly Diagnostic[] {
  return translationLocalIssues(operation.translation, `${path}.translation`);
}

type LocalOperationHandlers = {
  readonly [K in DocumentOperation["kind"]]: (
    operation: Extract<DocumentOperation, { kind: K }>,
    path: string,
  ) => readonly Diagnostic[];
};

/** One handler per operation kind; the map is total over the discriminant. */
const LOCAL_OPERATION_HANDLERS: LocalOperationHandlers = {
  insert: insertLocalIssues,
  delete: rangeEditLocalIssues,
  replace: rangeEditLocalIssues,
  "reverse-complement": reverseComplementLocalIssues,
  "add-feature": addFeatureLocalIssues,
  "update-feature": updateFeatureLocalIssues,
  "remove-feature": noLocalIssues,
  "add-primer": addPrimerLocalIssues,
  "update-primer": updatePrimerLocalIssues,
  "remove-primer": noLocalIssues,
  "add-translation": addTranslationLocalIssues,
  "update-translation": updateTranslationLocalIssues,
  "remove-translation": noLocalIssues,
  "set-topology": setTopologyLocalIssues,
  "set-methylation": noLocalIssues,
  "set-document-properties": setDocumentPropertiesLocalIssues,
  compound: compoundLocalIssues,
  "get-document": noLocalIssues,
  "get-feature": noLocalIssues,
  "get-history": noLocalIssues,
  "set-selection": selectionLocalIssues,
  "clear-selection": noLocalIssues,
  "set-caret": noLocalIssues,
};

function localOperationIssues(operation: DocumentOperation, path: string): readonly Diagnostic[] {
  // Reason: the handler map is total over `DocumentOperation["kind"]`, so the
  // indexed handler always accepts this operation; TypeScript cannot correlate
  // a union discriminant with its per-kind signature without the widening.
  const handler = LOCAL_OPERATION_HANDLERS[operation.kind] as (
    operation: DocumentOperation,
    path: string,
  ) => readonly Diagnostic[];
  return handler(operation, path);
}

/** Local mutation invariants that do not require a target document. */
export function mutationOperationIssues(operation: MutationOperation): readonly Diagnostic[] {
  return localOperationIssues(operation, "$");
}

function featureLocalIssues(feature: Feature, path: string): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  feature.location.segments.forEach((segment, index) => {
    if (segment.end <= segment.start) {
      appendDiagnostic(
        issues,
        "feature.segment-empty",
        `${path}.location.segments[${String(index)}]`,
        "Feature segments must be non-empty half-open ranges",
      );
    }
  });
  return issues;
}

function translationLocalIssues(translation: Translation, path: string): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  issues.push(...spanIssues(translation.source, `${path}.source`));
  if (translation.source.kind !== "range") {
    appendDiagnostic(
      issues,
      "command.translation-source-not-range",
      `${path}.source`,
      "A translation source must be a non-empty range",
    );
  }
  issues.push(...commandResidueIssues(translation.residues, "protein", `${path}.residues`));
  const expectedStrand = translation.frame > 0 ? "forward" : "reverse";
  if (translation.sourceStrand !== expectedStrand) {
    appendDiagnostic(
      issues,
      "command.translation-strand-frame-mismatch",
      `${path}.sourceStrand`,
      `Frame ${String(translation.frame)} requires ${expectedStrand} strand`,
    );
  }
  return issues;
}

function documentCommandIssues(command: DocumentCommand): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const expectedScope = commandScopeForOperation(command.operation);
  if (command.scope !== expectedScope) {
    appendDiagnostic(
      issues,
      "command.scope-mismatch",
      "$.scope",
      `Operation ${command.operation.kind} requires scope ${expectedScope}, not ${command.scope}`,
    );
  }
  issues.push(...localOperationIssues(command.operation, "$.operation"));
  return issues;
}

interface MutableDocumentIdentity {
  currentLength: number;
  topology: Topology;
  readonly features: Map<string, Feature>;
  readonly primerIds: Set<string>;
  readonly translationIds: Set<string>;
}

function commandResidueIssues(
  residues: string,
  molecule: MoleculeType,
  path: string,
): readonly Diagnostic[] {
  if (residues.length === 0) {
    return [];
  }
  const invalid = findInvalidResidue(residues, molecule);
  if (invalid === null) {
    return [];
  }
  return [
    {
      code: "command.invalid-residues",
      path,
      message: `Residue ${JSON.stringify(invalid.residue)} at index ${String(invalid.index)} is not in the ${molecule} IUPAC alphabet`,
      severity: "error",
    },
  ];
}

function checkRange(span: Span, length: number, path: string, noun: string): readonly Diagnostic[] {
  return spanWithinIssues(span, length, path).map((entry) => ({
    ...entry,
    message: `${noun}: ${entry.message}`,
  }));
}

interface DocumentMutationContext {
  readonly document: MoleculeDocument;
  readonly state: MutableDocumentIdentity;
}

function noMutationIssues(): readonly Diagnostic[] {
  return [];
}

function insertAgainstDocument(
  operation: InsertOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { document, state } = context;
  const issues: Diagnostic[] = [];
  issues.push(...checkRange(operation.at, state.currentLength, `${path}.at`, "Insertion anchor"));
  issues.push(...commandResidueIssues(operation.residues, document.molecule, `${path}.residues`));
  state.currentLength += operation.residues.length;
  return issues;
}

function deleteAgainstDocument(
  operation: DeleteOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [
    ...checkRange(operation.span, state.currentLength, `${path}.span`, "Deletion target"),
  ];
  state.currentLength -= spanLength(operation.span);
  return issues;
}

function replaceAgainstDocument(
  operation: ReplaceOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { document, state } = context;
  const issues: Diagnostic[] = [
    ...checkRange(operation.span, state.currentLength, `${path}.span`, "Replacement target"),
  ];
  issues.push(...commandResidueIssues(operation.residues, document.molecule, `${path}.residues`));
  state.currentLength += operation.residues.length - spanLength(operation.span);
  return issues;
}

function reverseComplementAgainstDocument(
  operation: ReverseComplementOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { document, state } = context;
  const issues: Diagnostic[] = [];
  if (document.molecule === "protein") {
    appendDiagnostic(
      issues,
      "command.reverse-complement-protein",
      path,
      "Protein documents cannot be reverse-complemented",
    );
  }
  if (operation.target.kind === "range") {
    issues.push(
      ...checkRange(
        operation.target.span,
        state.currentLength,
        `${path}.target.span`,
        "Reverse-complement target",
      ),
    );
  }
  return issues;
}

function addFeatureAgainstDocument(
  operation: AddFeatureOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (state.features.has(operation.feature.id)) {
    appendDiagnostic(
      issues,
      "command.feature-id-exists",
      `${path}.feature.id`,
      `Feature ID ${JSON.stringify(operation.feature.id)} already exists`,
    );
  }
  state.features.set(operation.feature.id, operation.feature);
  issues.push(
    ...featureIssues(operation.feature, state.currentLength, state.topology, `${path}.feature`),
  );
  return issues;
}

function updateFeatureAgainstDocument(
  operation: UpdateFeatureOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (!state.features.has(operation.featureId)) {
    appendDiagnostic(
      issues,
      "command.feature-not-found",
      `${path}.featureId`,
      `Feature ID ${JSON.stringify(operation.featureId)} does not exist`,
    );
  } else {
    state.features.set(operation.featureId, operation.feature);
  }
  issues.push(
    ...featureIssues(operation.feature, state.currentLength, state.topology, `${path}.feature`),
  );
  return issues;
}

function removeFeatureAgainstDocument(
  operation: RemoveFeatureOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (!state.features.has(operation.featureId)) {
    appendDiagnostic(
      issues,
      "command.feature-not-found",
      `${path}.featureId`,
      `Feature ID ${JSON.stringify(operation.featureId)} does not exist`,
    );
  }
  state.features.delete(operation.featureId);
  return issues;
}

function addPrimerAgainstDocument(
  operation: AddPrimerOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (state.primerIds.has(operation.primer.id)) {
    appendDiagnostic(
      issues,
      "command.primer-id-exists",
      `${path}.primer.id`,
      `Primer ID ${JSON.stringify(operation.primer.id)} already exists`,
    );
  }
  state.primerIds.add(operation.primer.id);
  issues.push(...commandResidueIssues(operation.primer.sequence, "dna", `${path}.primer.sequence`));
  return issues;
}

function updatePrimerAgainstDocument(
  operation: UpdatePrimerOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (!state.primerIds.has(operation.primerId)) {
    appendDiagnostic(
      issues,
      "command.primer-not-found",
      `${path}.primerId`,
      `Primer ID ${JSON.stringify(operation.primerId)} does not exist`,
    );
  }
  issues.push(...commandResidueIssues(operation.primer.sequence, "dna", `${path}.primer.sequence`));
  return issues;
}

function removePrimerAgainstDocument(
  operation: RemovePrimerOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (!state.primerIds.has(operation.primerId)) {
    appendDiagnostic(
      issues,
      "command.primer-not-found",
      `${path}.primerId`,
      `Primer ID ${JSON.stringify(operation.primerId)} does not exist`,
    );
  }
  state.primerIds.delete(operation.primerId);
  return issues;
}

function addTranslationAgainstDocument(
  operation: AddTranslationOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (state.translationIds.has(operation.translation.id)) {
    appendDiagnostic(
      issues,
      "command.translation-id-exists",
      `${path}.translation.id`,
      `Translation ID ${JSON.stringify(operation.translation.id)} already exists`,
    );
  }
  state.translationIds.add(operation.translation.id);
  issues.push(
    ...checkTranslation(operation.translation, state.currentLength, `${path}.translation`),
  );
  return issues;
}

function updateTranslationAgainstDocument(
  operation: UpdateTranslationOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (!state.translationIds.has(operation.translationId)) {
    appendDiagnostic(
      issues,
      "command.translation-not-found",
      `${path}.translationId`,
      `Translation ID ${JSON.stringify(operation.translationId)} does not exist`,
    );
  }
  issues.push(
    ...checkTranslation(operation.translation, state.currentLength, `${path}.translation`),
  );
  return issues;
}

function removeTranslationAgainstDocument(
  operation: RemoveTranslationOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { state } = context;
  const issues: Diagnostic[] = [];
  if (!state.translationIds.has(operation.translationId)) {
    appendDiagnostic(
      issues,
      "command.translation-not-found",
      `${path}.translationId`,
      `Translation ID ${JSON.stringify(operation.translationId)} does not exist`,
    );
  }
  state.translationIds.delete(operation.translationId);
  return issues;
}

function appendCircularTopologyIssues(
  issues: Diagnostic[],
  origin: number | null,
  length: number,
  path: string,
): void {
  if (length === 0) {
    appendDiagnostic(
      issues,
      "command.empty-circular",
      `${path}.topology`,
      "An empty molecule cannot become circular",
    );
  }
  if (origin !== null && origin >= length) {
    appendDiagnostic(
      issues,
      "command.origin-out-of-bounds",
      `${path}.origin`,
      `Origin ${String(origin)} must be less than molecule length ${String(length)}`,
    );
  }
}

function appendWrapOnLinearIssues(
  issues: Diagnostic[],
  state: MutableDocumentIdentity,
  path: string,
): void {
  // Core has no coordinate conversion in this interface slice, so a wrap
  // location cannot be preserved on a linear document.
  state.features.forEach((feature) => {
    if (feature.location.kind === "circular-wrap") {
      appendDiagnostic(
        issues,
        "feature.wrap-on-linear",
        `${path}.topology`,
        `Feature ${JSON.stringify(feature.id)} has a circular-wrap location and cannot exist on a linear molecule`,
      );
    }
  });
}

function setTopologyAgainstDocument(
  operation: SetTopologyOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const { document, state } = context;
  const issues: Diagnostic[] = [];
  if (document.molecule === "protein" && operation.topology !== "linear") {
    appendDiagnostic(
      issues,
      "command.protein-circular",
      `${path}.topology`,
      "Protein documents cannot become circular",
    );
  }
  if (operation.topology === "circular") {
    appendCircularTopologyIssues(issues, operation.origin, state.currentLength, path);
  } else {
    appendWrapOnLinearIssues(issues, state, path);
  }
  state.topology = operation.topology;
  return issues;
}

function compoundAgainstDocument(
  operation: CompoundOperation,
  context: DocumentMutationContext,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  operation.edits.forEach((edit, index) => {
    issues.push(
      ...mutationAgainstDocument(
        edit,
        context.document,
        context.state,
        `${path}.edits[${String(index)}]`,
      ),
    );
  });
  return issues;
}

type DocumentMutationHandlers = {
  readonly [K in MutationOperation["kind"]]: (
    operation: Extract<MutationOperation, { kind: K }>,
    context: DocumentMutationContext,
    path: string,
  ) => readonly Diagnostic[];
};

/** One handler per mutation kind; the map is total over the discriminant. */
const DOCUMENT_MUTATION_HANDLERS: DocumentMutationHandlers = {
  insert: insertAgainstDocument,
  delete: deleteAgainstDocument,
  replace: replaceAgainstDocument,
  "reverse-complement": reverseComplementAgainstDocument,
  "add-feature": addFeatureAgainstDocument,
  "update-feature": updateFeatureAgainstDocument,
  "remove-feature": removeFeatureAgainstDocument,
  "add-primer": addPrimerAgainstDocument,
  "update-primer": updatePrimerAgainstDocument,
  "remove-primer": removePrimerAgainstDocument,
  "add-translation": addTranslationAgainstDocument,
  "update-translation": updateTranslationAgainstDocument,
  "remove-translation": removeTranslationAgainstDocument,
  "set-topology": setTopologyAgainstDocument,
  "set-methylation": noMutationIssues,
  "set-document-properties": noMutationIssues,
  compound: compoundAgainstDocument,
};

function mutationAgainstDocument(
  operation: MutationOperation,
  document: MoleculeDocument,
  state: MutableDocumentIdentity,
  path: string,
): readonly Diagnostic[] {
  // Reason: as with LOCAL_OPERATION_HANDLERS, the map is total over
  // `MutationOperation["kind"]`, so the indexed handler always accepts this
  // operation; the widening only satisfies the compiler.
  const handler = DOCUMENT_MUTATION_HANDLERS[operation.kind] as (
    operation: MutationOperation,
    context: DocumentMutationContext,
    path: string,
  ) => readonly Diagnostic[];
  return handler(operation, { document, state }, path);
}

function checkTranslation(
  translation: Translation,
  length: number,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  issues.push(...spanWithinIssues(translation.source, length, `${path}.source`));
  if (translation.source.kind !== "range") {
    appendDiagnostic(
      issues,
      "command.translation-source-not-range",
      `${path}.source`,
      "A translation source must be a non-empty range",
    );
  }
  issues.push(...commandResidueIssues(translation.residues, "protein", `${path}.residues`));
  const expectedStrand = translation.frame > 0 ? "forward" : "reverse";
  if (translation.sourceStrand !== expectedStrand) {
    appendDiagnostic(
      issues,
      "command.translation-strand-frame-mismatch",
      `${path}.sourceStrand`,
      `Frame ${String(translation.frame)} requires ${expectedStrand} strand`,
    );
  }
  return issues;
}

export function commandAgainstDocumentIssues(
  command: DocumentCommand,
  document: MoleculeDocument,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [...documentCommandIssues(command)];
  if (command.documentId !== document.documentId) {
    appendDiagnostic(
      issues,
      "command.document-id-mismatch",
      "$.documentId",
      `Command targets ${JSON.stringify(command.documentId)} but document is ${JSON.stringify(document.documentId)}`,
    );
  }
  if (command.baseRevision !== document.revision) {
    appendDiagnostic(
      issues,
      "command.base-revision-mismatch",
      "$.baseRevision",
      `Command base revision ${String(command.baseRevision)} is stale; current revision is ${String(document.revision)}`,
    );
  }

  const state: MutableDocumentIdentity = {
    currentLength: document.residues.length,
    topology: document.topology,
    features: new Map(document.features.map((feature) => [feature.id, feature])),
    primerIds: new Set(document.primers.map((primer) => primer.id)),
    translationIds: new Set(document.translations.map((translation) => translation.id)),
  };

  const operation = command.operation;
  if (commandScopeForOperation(operation) === "mutation") {
    issues.push(
      ...mutationAgainstDocument(operation as MutationOperation, document, state, "$.operation"),
    );
    return issues;
  }

  if (operation.kind === "get-feature") {
    if (!state.features.has(operation.featureId)) {
      appendDiagnostic(
        issues,
        "command.feature-not-found",
        "$.operation.featureId",
        `Feature ID ${JSON.stringify(operation.featureId)} does not exist`,
      );
    }
    return issues;
  }
  if (operation.kind === "set-selection") {
    operation.spans.forEach((span, index) => {
      issues.push(
        ...checkRange(
          span,
          state.currentLength,
          `$.operation.spans[${String(index)}]`,
          "Selection",
        ),
      );
    });
    return issues;
  }
  if (operation.kind === "set-caret") {
    if (operation.position > state.currentLength) {
      appendDiagnostic(
        issues,
        "command.caret-out-of-bounds",
        "$.operation.position",
        `Caret position ${String(operation.position)} exceeds molecule length ${String(state.currentLength)}`,
      );
    }
  }
  return issues;
}

export function parseDocumentCommand(input: unknown): ValidationResult<DocumentCommand> {
  return parseContract(input, documentCommandSchema, documentCommandIssues);
}

export function validateDocumentCommand(input: unknown): readonly Diagnostic[] {
  const parsed = parseDocumentCommand(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseDocumentCommandJson(text: string): ValidationResult<DocumentCommand> {
  return parseJsonContract(text, documentCommandSchema, documentCommandIssues);
}
