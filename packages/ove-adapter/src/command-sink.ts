/**
 * Typed SlapGene command sink for the pinned OVE fork.
 *
 * Every OVE gesture that can change biology is translated into one immutable
 * core `DocumentCommand` envelope and executed by the single core
 * `DocumentAuthority`. The local OVE reducers never receive a document
 * mutation: an accepted command is re-projected through the validated
 * `projectDocument` path, and a rejected or stale command re-projects the
 * authoritative snapshot instead of the payload OVE wanted to apply.
 *
 * Coordinate rule: OVE annotations are 0-based inclusive and are converted by
 * `coordinates.ts`. The residue gesture metadata the pinned fork attaches
 * (`operation` + half-open `start`/`end` or `position`) is already half-open
 * and is validated against the payload sequence before it is trusted, so a
 * repeated-base edit cannot slide.
 */
import type {
  DocumentCommand,
  DocumentOperation,
  Feature,
  JsonObject,
  MoleculeDocument,
  MutationOperation,
  Primer,
  Qualifier,
  Span,
  Translation,
  TransactionResult,
} from "@slapgene/core";
import { caretSpan, commandScopeForOperation, rangeSpan } from "@slapgene/core";
import type { AnyAction } from "redux";

import {
  OveConversionError,
  locationFromOve,
  locationToOve,
  spanFromOve,
  type OveAnnotationLocation,
  type OveInclusiveRange,
} from "./coordinates.js";
import type { DocumentSession } from "./document-session.js";
import type { AdapterDiagnostic } from "./projection.js";

/** Actions the sink translates into core commands. */
export const SUPPORTED_MUTATION_ACTIONS: ReadonlySet<string> = new Set([
  "SEQUENCE_DATA_UPDATE",
  "UPSERT_FEATURE",
  "DELETE_FEATURE",
  "UPSERT_PRIMER",
  "DELETE_PRIMER",
  "UPSERT_TRANSLATION",
  "DELETE_TRANSLATION",
  "UPDATE_CIRCULAR",
  "SET_CIRCULAR",
  "SET_ORIGIN",
  "ROTATE_ORIGIN",
  "ADD_BPS",
  "addBps",
  "DELETE_BPS",
  "REPLACE_BPS",
]);

/**
 * Actions that would mutate a second document/undo authority inside OVE. They
 * are never executed; the adapter reports a named diagnostic instead.
 */
export const INERT_ACTIONS: ReadonlySet<string> = new Set([
  "ADD_TO_UNDO_STACK",
  "VE_UNDO_META",
  "VE_REDO_META",
  "VE_SEQUENCE_CHANGED",
  "VECTOR_EDITOR_CLEAR",
  "UPSERT_PART",
  "DELETE_PART",
  "sequenceNameUpdate",
  "sequenceDescriptionUpdate",
  "updateAvailability",
]);

const INERT_MESSAGES: Readonly<Record<string, string>> = {
  ADD_TO_UNDO_STACK: "OVE's undo stack is not an authority; core owns undo",
  VE_UNDO_META: "OVE's undo stack is not an authority; core owns undo",
  VE_REDO_META: "OVE's undo stack is not an authority; core owns undo",
  VE_SEQUENCE_CHANGED: "OVE's autosave signal is not a document authority",
  VECTOR_EDITOR_CLEAR: "Clearing the OVE editor would drop the mounted document",
  UPSERT_PART: "OVE parts have no core document equivalent in v1",
  DELETE_PART: "OVE parts have no core document equivalent in v1",
  sequenceNameUpdate: "Document renaming is not a v1 core command",
  sequenceDescriptionUpdate: "Document renaming is not a v1 core command",
  updateAvailability: "Availability metadata has no core document field",
};

function inertRefusalCode(type: string): string {
  const carriesOveAuthority =
    type.startsWith("VE_") || type === "ADD_TO_UNDO_STACK" || type === "VECTOR_EDITOR_CLEAR";
  return carriesOveAuthority ? "adapter.ove-authority-blocked" : "adapter.unsupported-action";
}

export interface CommandSinkOptions {
  readonly session: DocumentSession;
  readonly surfaceId: string;
  readonly report: (diagnostic: AdapterDiagnostic) => void;
  /** Surface-local record of action types the sink refused. */
  readonly blocked: string[];
}

export type SinkActionOutcome = "handled" | "pass";

export interface TranslationContext {
  readonly document: MoleculeDocument;
  readonly documentId: string;
  readonly surfaceId: string;
  readonly commandId: string;
  readonly transactionId: string;
  nextAnnotationId(kind: "feature" | "primer" | "translation"): string;
  /**
   * Maps an OVE-minted view id to the durable core id this sink allocated for
   * it. A create is re-projected immediately, but an action already in flight
   * can still carry the view id; resolving it keeps an update on the same
   * entity instead of minting a duplicate.
   */
  readonly oveIdAliases?: ReadonlyMap<string, string>;
  /** Record a create's view id once the core id is minted. */
  readonly rememberOveIdAlias?: (oveId: string, coreId: string) => void;
}

export type TranslationResult =
  | { readonly kind: "command"; readonly command: DocumentCommand }
  | {
      readonly kind: "unsupported";
      readonly code: string;
      readonly message: string;
      readonly path: string;
    };

interface Unsupported {
  readonly kind: "unsupported";
  readonly code: string;
  readonly message: string;
  readonly path: string;
}

function unsupported(code: string, message: string, path = "$.action"): Unsupported {
  return { kind: "unsupported", code, message, path };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * OVE's create actions carry a view-local id. Core owns durable annotation
 * identity, so a create always allocates from the session instead. An update
 * is recognised only by resolving the payload id to an existing core entity;
 * an unknown id is a create.
 */
function payloadId(payload: Record<string, unknown>): string | null {
  const id = payload["id"];
  return typeof id === "string" && id.length > 0 ? id : null;
}

function resolveExisting<T extends { readonly id: string }>(
  items: readonly T[],
  oveId: string | null,
  context: TranslationContext,
): T | undefined {
  if (oveId === null) {
    return undefined;
  }
  const coreId = context.oveIdAliases?.get(oveId) ?? oveId;
  return items.find((item) => item.id === coreId);
}

const MAX_METADATA_DEPTH = 64;

/** Replace exact OVE-id values anywhere in a JSON-shaped metadata tree. */
function remapOveId(
  value: unknown,
  from: string,
  to: string,
  depth = 0,
  active = new Set<object>(),
): unknown {
  if (typeof value === "string") {
    return value === from ? to : value;
  }
  if (depth > MAX_METADATA_DEPTH) {
    // Leave the over-deep value for core's JSON resource bounds to reject.
    return value;
  }
  if (Array.isArray(value)) {
    if (active.has(value)) {
      return value;
    }
    active.add(value);
    const remapped = value.map((item) => remapOveId(item, from, to, depth + 1, active));
    active.delete(value);
    return remapped;
  }
  if (isRecord(value)) {
    if (active.has(value)) {
      return value;
    }
    active.add(value);
    const remapped = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        remapOveId(item, from, to, depth + 1, active),
      ]),
    );
    active.delete(value);
    return remapped;
  }
  return value;
}

function createMetadata(raw: unknown, oveId: string | null, coreId: string): JsonObject {
  if (!isRecord(raw)) {
    return {};
  }
  const metadata = oveId === null ? raw : remapOveId(raw, oveId, coreId);
  return metadata as JsonObject;
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function asInteger(value: unknown): number | null {
  if (isSafeInteger(value)) {
    return value;
  }
  if (typeof value === "string" && /^-?\d+$/u.test(value)) {
    const parsed = Number.parseInt(value, 10);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

const COMPLEMENT: Readonly<Record<string, string>> = {
  A: "T",
  C: "G",
  G: "C",
  T: "A",
  R: "Y",
  Y: "R",
  S: "S",
  W: "W",
  K: "M",
  M: "K",
  B: "V",
  V: "B",
  D: "H",
  H: "D",
  N: "N",
};

function complement(sequence: string): string {
  let output = "";
  for (const base of sequence) {
    output += COMPLEMENT[base] ?? base;
  }
  return output;
}

function reverseComplement(sequence: string): string {
  let output = "";
  for (let index = sequence.length - 1; index >= 0; index -= 1) {
    const base = sequence[index] ?? "";
    output += COMPLEMENT[base] ?? base;
  }
  return output;
}

function isRotation(before: string, after: string): boolean {
  if (before.length !== after.length || before.length === 0) {
    return false;
  }
  return (after + after).includes(before);
}

interface ResidueDiff {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

function diffResidues(before: string, after: string): ResidueDiff {
  const maxPrefix = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < maxPrefix && before[prefix] === after[prefix]) {
    prefix += 1;
  }
  const maxSuffix = Math.min(before.length, after.length) - prefix;
  let suffix = 0;
  while (
    suffix < maxSuffix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    start: prefix,
    end: before.length - suffix,
    replacement: after.slice(prefix, after.length - suffix),
  };
}

/**
 * A prefix/suffix diff is the rightmost representation of a change. On a
 * repeated base the same result can be produced by shifting the edit left, so
 * the diff alone cannot place a mutation. Such a snapshot is refused.
 */
function deletionIsUnambiguous(before: string, start: number, end: number): boolean {
  if (start >= end) {
    return true;
  }
  return !(start > 0 && before[start - 1] === before[end - 1]);
}

function insertionIsUnambiguous(before: string, start: number, replacement: string): boolean {
  if (start > 0 && before[start - 1] === replacement[replacement.length - 1]) {
    return false;
  }
  return !(start < before.length && before[start] === replacement[0]);
}

function replacementIsUnambiguous(
  before: string,
  start: number,
  end: number,
  replacement: string,
): boolean {
  if (start > 0 && before[start - 1] === replacement[replacement.length - 1]) {
    return false;
  }
  return !(end < before.length && before[end] === replacement[0]);
}

function isUnambiguousDiff(before: string, diff: ResidueDiff): boolean {
  const { start, end, replacement } = diff;
  if (replacement === "") {
    return deletionIsUnambiguous(before, start, end);
  }
  if (start === end) {
    return insertionIsUnambiguous(before, start, replacement);
  }
  return replacementIsUnambiguous(before, start, end, replacement);
}

interface AppliedEdit {
  readonly appliedSequence: string;
  readonly span: Span;
  readonly kind: "insert" | "delete" | "replace";
  readonly replacement: string;
}

function applyInsertMutation(
  sequence: string,
  payload: Record<string, unknown>,
): AppliedEdit | null {
  const position = asInteger(payload["position"]);
  const residues = payload["residues"];
  if (position === null || position < 0 || position > sequence.length) {
    return null;
  }
  if (typeof residues !== "string" || residues.length === 0) {
    return null;
  }
  return {
    appliedSequence: sequence.slice(0, position) + residues + sequence.slice(position),
    span: caretSpan(position),
    kind: "insert",
    replacement: residues,
  };
}

function editBounds(
  sequence: string,
  payload: Record<string, unknown>,
): { readonly start: number; readonly end: number } | null {
  const start = asInteger(payload["start"]);
  const end = asInteger(payload["end"]);
  if (start === null || end === null) {
    return null;
  }
  if (start < 0 || end > sequence.length) {
    return null;
  }
  return { start, end };
}

function applyDeleteMutation(
  sequence: string,
  payload: Record<string, unknown>,
): AppliedEdit | null {
  const bounds = editBounds(sequence, payload);
  if (bounds === null || bounds.end <= bounds.start) {
    return null;
  }
  return {
    appliedSequence: sequence.slice(0, bounds.start) + sequence.slice(bounds.end),
    span: rangeSpan(bounds.start, bounds.end),
    kind: "delete",
    replacement: "",
  };
}

function replaceText(payload: Record<string, unknown>): string | null {
  const replacement = payload["replacement"];
  const residues = payload["residues"];
  if (typeof replacement === "string") {
    return replacement;
  }
  return typeof residues === "string" ? residues : null;
}

function applyReplaceMutation(
  sequence: string,
  payload: Record<string, unknown>,
): AppliedEdit | null {
  const bounds = editBounds(sequence, payload);
  if (bounds === null || bounds.end < bounds.start) {
    return null;
  }
  const text = replaceText(payload);
  if (text === null || (bounds.end === bounds.start && text === "")) {
    return null;
  }
  return {
    appliedSequence: sequence.slice(0, bounds.start) + text + sequence.slice(bounds.end),
    span:
      bounds.end === bounds.start ? caretSpan(bounds.start) : rangeSpan(bounds.start, bounds.end),
    kind: bounds.end === bounds.start ? "insert" : "replace",
    replacement: text,
  };
}

type ExplicitMutationHandler = (
  sequence: string,
  payload: Record<string, unknown>,
) => AppliedEdit | null;

const EXPLICIT_MUTATIONS: ReadonlyMap<string, ExplicitMutationHandler> = new Map([
  ["insert_bases", applyInsertMutation],
  ["insert", applyInsertMutation],
  ["delete_bases", applyDeleteMutation],
  ["delete", applyDeleteMutation],
  ["replace_bases", applyReplaceMutation],
  ["replace", applyReplaceMutation],
]);

function applyExplicitMutation(
  sequence: string,
  operation: string,
  payload: Record<string, unknown>,
): AppliedEdit | null {
  const handler = EXPLICIT_MUTATIONS.get(operation);
  return handler === undefined ? null : handler(sequence, payload);
}

function operationForEdit(edit: AppliedEdit): DocumentOperation {
  if (edit.kind === "insert") {
    return { kind: "insert", at: edit.span, residues: edit.replacement };
  }
  if (edit.kind === "delete") {
    return { kind: "delete", span: edit.span };
  }
  return { kind: "replace", span: edit.span, residues: edit.replacement };
}

function hasFragmentAnnotations(explicit: Record<string, unknown>): boolean {
  const features = explicit["features"];
  const primers = explicit["primers"];
  return (
    (Array.isArray(features) && features.length > 0) ||
    (Array.isArray(primers) && primers.length > 0)
  );
}

function translateExplicitOperation(
  operation: string,
  explicitPayload: Record<string, unknown>,
  current: string,
  next: string,
  context: TranslationContext,
): TranslationResult {
  const applied = applyExplicitMutation(current, operation, explicitPayload);
  if (applied === null) {
    return unsupported(
      "adapter.unsupported-operation",
      `Explicit gesture ${operation} cannot be represented as a core residue command`,
      "$.meta.openGeneMutation.operation",
    );
  }
  if (applied.appliedSequence !== next) {
    return unsupported(
      "adapter.gesture-sequence-mismatch",
      "The explicit gesture does not reproduce the local sequence change; refusing a divergent edit",
      "$.payload.sequence",
    );
  }
  return {
    kind: "command",
    command: commandFor(context, operationForEdit(applied)),
  };
}

function translateExplicitGesture(
  explicit: Record<string, unknown>,
  current: string,
  next: string,
  context: TranslationContext,
): TranslationResult {
  if (explicit["compound"] === true) {
    const reason = typeof explicit["reason"] === "string" ? explicit["reason"] : "compound gesture";
    return unsupported("adapter.compound-gesture-unsupported", reason, "$.meta.openGeneMutation");
  }
  if (explicit["wraps"] === true) {
    return unsupported(
      "adapter.wrapped-edit-unsupported",
      "An edit that wraps across the circular origin is not supported by the typed residue commands",
      "$.meta.openGeneMutation.wraps",
    );
  }
  if (hasFragmentAnnotations(explicit)) {
    return unsupported(
      "adapter.fragment-annotations-unsupported",
      "Annotated fragments are not applied; send the residue edit and annotation commands separately",
      "$.meta.openGeneMutation",
    );
  }
  const operation = explicit["operation"];
  const explicitPayload = explicit["payload"];
  if (typeof operation !== "string" || !isRecord(explicitPayload)) {
    return unsupported(
      "adapter.unsupported-operation",
      `Explicit gesture ${String(operation)} has no typed residue payload`,
      "$.meta.openGeneMutation",
    );
  }
  return translateExplicitOperation(operation, explicitPayload, current, next, context);
}

function translateInferredSnapshot(
  current: string,
  next: string,
  context: TranslationContext,
): TranslationResult {
  if (next === current) {
    return unsupported(
      "adapter.annotation-snapshot-unsupported",
      "An annotation-only snapshot is not a residue command; route annotation edits through upsert/delete actions",
      "$.payload",
    );
  }
  if (reverseComplement(current) === next) {
    return {
      kind: "command",
      command: commandFor(context, { kind: "reverse-complement", target: { kind: "whole" } }),
    };
  }
  if (complement(current) === next) {
    return unsupported(
      "adapter.complement-unsupported",
      "A whole-molecule complement changes annotation strands and has no v1 core command",
      "$.payload.sequence",
    );
  }
  if (isRotation(current, next)) {
    return unsupported(
      "adapter.origin-rotation-unsupported",
      "An origin rotation is ambiguous on repeated residues and requires explicit origin semantics",
      "$.payload.sequence",
    );
  }
  const diff = diffResidues(current, next);
  if (diff.replacement === "" && diff.start === diff.end) {
    return unsupported(
      "adapter.no-op-snapshot",
      "The snapshot does not change any residue",
      "$.payload.sequence",
    );
  }
  if (!isUnambiguousDiff(current, diff)) {
    return unsupported(
      "adapter.ambiguous-snapshot",
      "An unannotated snapshot is ambiguous on repeated bases; the gesture must carry explicit metadata",
      "$.payload.sequence",
    );
  }
  return translateDiff(diff, context);
}

function translateDiff(diff: ResidueDiff, context: TranslationContext): TranslationResult {
  if (diff.replacement === "") {
    return {
      kind: "command",
      command: commandFor(context, { kind: "delete", span: rangeSpan(diff.start, diff.end) }),
    };
  }
  if (diff.start === diff.end) {
    return {
      kind: "command",
      command: commandFor(context, {
        kind: "insert",
        at: caretSpan(diff.start),
        residues: diff.replacement,
      }),
    };
  }
  return {
    kind: "command",
    command: commandFor(context, {
      kind: "replace",
      span: rangeSpan(diff.start, diff.end),
      residues: diff.replacement,
    }),
  };
}

function translateSequenceDataUpdate(
  action: AnyAction,
  context: TranslationContext,
): TranslationResult {
  const payload: unknown = action.payload;
  if (!isRecord(payload) || typeof payload["sequence"] !== "string") {
    return unsupported(
      "adapter.sequence-update-invalid",
      "SEQUENCE_DATA_UPDATE requires a sequence string payload",
      "$.payload.sequence",
    );
  }
  const current = context.document.residues;
  const next = payload["sequence"];
  const meta = isRecord(action.meta) ? action.meta : {};
  const explicit = meta["openGeneMutation"];
  if (isRecord(explicit)) {
    return translateExplicitGesture(explicit, current, next, context);
  }
  return translateInferredSnapshot(current, next, context);
}

function commandFor(context: TranslationContext, operation: DocumentOperation): DocumentCommand {
  return {
    schemaVersion: 1,
    commandId: context.commandId,
    documentId: context.documentId,
    surfaceId: context.surfaceId,
    transactionId: context.transactionId,
    baseRevision: context.document.revision,
    scope: commandScopeForOperation(operation),
    operation,
  };
}

function notesToQualifiers(notes: unknown): Qualifier[] {
  if (!isRecord(notes)) {
    return [];
  }
  const qualifiers: Qualifier[] = [];
  for (const [key, value] of Object.entries(notes)) {
    if (key.length === 0) {
      continue;
    }
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      qualifiers.push({
        key,
        value: item === null || item === undefined ? "" : String(item),
      });
    }
  }
  return qualifiers;
}

type LocationResult =
  | { readonly kind: "ok"; readonly location: OveAnnotationLocation }
  | Unsupported;

function annotationLocation(payload: Record<string, unknown>): LocationResult {
  const start = asInteger(payload["start"]);
  const end = asInteger(payload["end"]);
  if (start === null || end === null) {
    return unsupported(
      "adapter.annotation-range-invalid",
      "An annotation needs numeric inclusive start and end",
      "$.payload",
    );
  }
  const rawLocations = payload["locations"];
  let locations: OveInclusiveRange[] | undefined;
  if (rawLocations !== undefined) {
    if (!Array.isArray(rawLocations)) {
      return unsupported(
        "adapter.annotation-locations-invalid",
        "locations must be an array",
        "$.payload.locations",
      );
    }
    locations = [];
    for (const member of rawLocations) {
      if (!isRecord(member)) {
        return unsupported(
          "adapter.annotation-locations-invalid",
          "Each location needs start and end",
          "$.payload.locations",
        );
      }
      const memberStart = asInteger(member["start"]);
      const memberEnd = asInteger(member["end"]);
      if (memberStart === null || memberEnd === null) {
        return unsupported(
          "adapter.annotation-locations-invalid",
          "Each location needs numeric start and end",
          "$.payload.locations",
        );
      }
      locations.push({ start: memberStart, end: memberEnd });
    }
  }
  return {
    kind: "ok",
    location: locations === undefined ? { start, end } : { start, end, locations },
  };
}

function featureName(payload: Record<string, unknown>, existing?: Feature): string {
  return typeof payload["name"] === "string"
    ? payload["name"]
    : (existing?.name ?? "Untitled feature");
}

function featureType(payload: Record<string, unknown>, existing?: Feature): string {
  const raw = payload["type"];
  return typeof raw === "string" && raw.length > 0 ? raw : (existing?.type ?? "misc_feature");
}

function featureStrand(payload: Record<string, unknown>): "forward" | "reverse" {
  return payload["strand"] === -1 || payload["forward"] === false ? "reverse" : "forward";
}

function featureColor(payload: Record<string, unknown>): string | null {
  const raw = payload["color"];
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function featureQualifiers(
  payload: Record<string, unknown>,
  existing?: Feature,
): readonly Qualifier[] {
  return Object.hasOwn(payload, "notes")
    ? notesToQualifiers(payload["notes"])
    : (existing?.qualifiers ?? []);
}

type FeatureLocationResult =
  | { readonly kind: "ok"; readonly location: Feature["location"] }
  | Unsupported;

function featureLocation(
  payload: Record<string, unknown>,
  context: TranslationContext,
): FeatureLocationResult {
  const rawLocation = annotationLocation(payload);
  if (rawLocation.kind === "unsupported") {
    return rawLocation;
  }
  try {
    return {
      kind: "ok",
      location: locationFromOve(
        rawLocation.location,
        context.document.residues.length,
        context.document.topology,
      ),
    };
  } catch (error) {
    if (error instanceof OveConversionError) {
      return unsupported(error.code, error.message, "$.payload");
    }
    throw error;
  }
}

function unrenderableLocation(
  location: Feature["location"],
  context: TranslationContext,
): Unsupported | null {
  try {
    locationToOve(location, context.document.residues.length, context.document.topology);
    return null;
  } catch (error) {
    if (error instanceof OveConversionError) {
      return unsupported(error.code, error.message, "$.payload");
    }
    throw error;
  }
}

function buildFeature(
  payload: Record<string, unknown>,
  location: Feature["location"],
  existing: Feature | undefined,
  id: string,
  oveId: string | null,
): Feature {
  const fields = {
    name: featureName(payload, existing),
    type: featureType(payload, existing),
    location,
    strand: featureStrand(payload),
    color: featureColor(payload),
    qualifiers: featureQualifiers(payload, existing),
  };
  if (existing !== undefined) {
    return { ...existing, ...fields };
  }
  return {
    id,
    ...fields,
    originNodeId: null,
    metadata: createMetadata(payload["metadata"], oveId, id),
  };
}

function translateUpsertFeature(
  payload: Record<string, unknown>,
  context: TranslationContext,
): TranslationResult {
  const oveId = payloadId(payload);
  const existing = resolveExisting(context.document.features, oveId, context);
  // Reason: OVE mints a view-local id for a create. Adopting it would persist
  // a non-core identity (R2a blocker); only an existing core entity keeps its id.
  const id = existing?.id ?? context.nextAnnotationId("feature");
  const located = featureLocation(payload, context);
  if (located.kind === "unsupported") {
    return located;
  }
  const feature = buildFeature(payload, located.location, existing, id, oveId);
  // Reason: core accepts joined segments in any order, but the OVE projection
  // requires monotonic non-overlapping members. Accepting a shape the view
  // cannot render would advance the revision while leaving the surface stale.
  const unrenderable = unrenderableLocation(located.location, context);
  if (unrenderable !== null) {
    return unrenderable;
  }
  if (existing === undefined && oveId !== null) {
    context.rememberOveIdAlias?.(oveId, id);
  }
  return {
    kind: "command",
    command: commandFor(
      context,
      existing
        ? { kind: "update-feature", featureId: id, feature }
        : { kind: "add-feature", feature },
    ),
  };
}

function normalizeIds(payload: unknown): readonly string[] | null {
  const raw = Array.isArray(payload) ? payload : [payload];
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.length > 0) {
      ids.push(item);
    } else if (isRecord(item) && typeof item["id"] === "string" && item["id"].length > 0) {
      ids.push(item["id"]);
    } else {
      return null;
    }
  }
  return ids.length > 0 ? ids : null;
}

function translateDeleteAnnotation(
  action: AnyAction,
  context: TranslationContext,
  kind: "feature" | "primer" | "translation",
): TranslationResult {
  const ids = normalizeIds(action.payload);
  if (ids === null) {
    return unsupported(
      `adapter.${kind}-delete-invalid`,
      `DELETE_${kind.toUpperCase()} requires one or more stable IDs`,
      "$.payload",
    );
  }
  const resolvedIds = ids.map((id) => context.oveIdAliases?.get(id) ?? id);
  const operations: MutationOperation[] =
    kind === "feature"
      ? resolvedIds.map((featureId) => ({ kind: "remove-feature", featureId }))
      : kind === "primer"
        ? resolvedIds.map((primerId) => ({ kind: "remove-primer", primerId }))
        : resolvedIds.map((translationId) => ({ kind: "remove-translation", translationId }));
  const operation: MutationOperation =
    operations.length === 1
      ? (operations[0] as MutationOperation)
      : { kind: "compound", edits: operations };
  return { kind: "command", command: commandFor(context, operation) };
}

type StringResult = { readonly kind: "ok"; readonly value: string } | Unsupported;

interface PrimerBinding {
  readonly start: number;
  readonly end: number;
  readonly strand: "forward" | "reverse";
}

type PrimerBindingResult = { readonly kind: "ok"; readonly value: PrimerBinding } | Unsupported;

function primerSequence(payload: Record<string, unknown>, existing?: Primer): StringResult {
  const sequence = payload["bases"] ?? payload["sequence"] ?? existing?.sequence;
  if (typeof sequence !== "string" || sequence.length === 0) {
    return unsupported(
      "adapter.primer-sequence-missing",
      "A primer needs a 5'->3' DNA sequence (bases) for the core contract",
      "$.payload.sequence",
    );
  }
  if (!/^[A-Z]+$/u.test(sequence)) {
    return unsupported(
      "adapter.primer-sequence-invalid",
      "Primer sequences must be uppercase IUPAC DNA with no gaps or lowercase",
      "$.payload.sequence",
    );
  }
  return { kind: "ok", value: sequence };
}

function primerBinding(
  payload: Record<string, unknown>,
  context: TranslationContext,
): PrimerBindingResult {
  const start = asInteger(payload["start"]);
  const end = asInteger(payload["end"]);
  if (start === null || end === null) {
    return unsupported(
      "adapter.primer-binding-invalid",
      "A primer needs an inclusive binding range",
      "$.payload",
    );
  }
  if (start > end) {
    return unsupported(
      "adapter.wrapped-primer-unsupported",
      "A primer binding that spans the circular origin has no single core binding record",
      "$.payload.start",
    );
  }
  if (start < 0 || end >= context.document.residues.length) {
    return unsupported(
      "adapter.primer-binding-invalid",
      `Primer binding (${String(start)}, ${String(end)}) is outside the document`,
      "$.payload",
    );
  }
  const strand = payload["strand"] === -1 ? "reverse" : "forward";
  return { kind: "ok", value: { start, end, strand } };
}

// Reason: the read side prefers `snapgene.bindingSite`, so an OVE edit that
// only wrote `metadata.binding` would keep drawing the old stored site. Keep
// the authoritative record in step with the submitted binding, and drop the
// retained sites and raw XML that described the old one so the codec
// regenerates the Primer element instead of re-emitting stale coordinates.
function updatedSnapgeneBinding(
  payload: Record<string, unknown>,
  existing: Primer,
  rawSnapgene: Record<string, unknown>,
  sequence: string,
  binding: PrimerBinding,
): JsonObject {
  const snapgene: Record<string, unknown> = {
    ...rawSnapgene,
    bindingSite: {
      location: `${String(binding.start)}-${String(binding.end)}`,
      boundStrand: binding.strand === "reverse" ? "1" : "0",
    },
    parsedName: typeof payload["name"] === "string" ? payload["name"] : (existing.name ?? "Primer"),
    parsedSequence: sequence,
  };
  delete snapgene["bindingSites"];
  delete snapgene["rawXml"];
  return snapgene as JsonObject;
}

function primerMetadata(
  payload: Record<string, unknown>,
  existing: Primer | undefined,
  id: string,
  oveId: string | null,
  sequence: string,
  binding: PrimerBinding,
): JsonObject {
  const baseMetadata = existing?.metadata ?? createMetadata(payload["metadata"], oveId, id);
  const bindingRecord: JsonObject = {
    start: binding.start,
    end: binding.end + 1,
    strand: binding.strand,
  };
  const metadata: JsonObject = { ...baseMetadata, binding: bindingRecord };
  const snapgene = metadata["snapgene"];
  if (existing === undefined || !isRecord(snapgene)) {
    return metadata;
  }
  return {
    ...metadata,
    snapgene: updatedSnapgeneBinding(payload, existing, snapgene, sequence, binding),
  };
}

interface PrimerFields {
  readonly name: string;
  readonly notes: string;
  readonly color: string | null;
}

function textOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function nonEmptyColorOr(value: unknown, fallback: string | null): string | null {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function primerFields(
  payload: Record<string, unknown>,
  existing: Primer | undefined,
): PrimerFields {
  return {
    name: textOr(payload["name"], existing?.name ?? "Primer"),
    notes: textOr(payload["notes"], existing?.notes ?? ""),
    color: nonEmptyColorOr(payload["color"], existing?.color ?? null),
  };
}

function buildPrimer(
  payload: Record<string, unknown>,
  existing: Primer | undefined,
  id: string,
  oveId: string | null,
  sequence: string,
  binding: PrimerBinding,
): Primer {
  const fields = primerFields(payload, existing);
  return {
    id,
    name: fields.name,
    sequence,
    notes: fields.notes,
    color: fields.color,
    phosphorylated5Prime: existing?.phosphorylated5Prime ?? false,
    dateAdded: existing?.dateAdded ?? null,
    metadata: primerMetadata(payload, existing, id, oveId, sequence, binding),
  };
}

function translateUpsertPrimer(
  payload: Record<string, unknown>,
  context: TranslationContext,
): TranslationResult {
  const oveId = payloadId(payload);
  const existing = resolveExisting(context.document.primers, oveId, context);
  const id = existing?.id ?? context.nextAnnotationId("primer");
  const sequence = primerSequence(payload, existing);
  if (sequence.kind === "unsupported") {
    return sequence;
  }
  const binding = primerBinding(payload, context);
  if (binding.kind === "unsupported") {
    return binding;
  }
  const primer = buildPrimer(payload, existing, id, oveId, sequence.value, binding.value);
  if (existing === undefined && oveId !== null) {
    context.rememberOveIdAlias?.(oveId, id);
  }
  return {
    kind: "command",
    command: commandFor(
      context,
      existing ? { kind: "update-primer", primerId: id, primer } : { kind: "add-primer", primer },
    ),
  };
}

function strandFrame(payload: Record<string, unknown>): number | null {
  // Reason: OVE's translation annotations use `forward` (and `strand` after
  // tidy-up), not a core frame. A reverse request must stay reverse.
  if (payload["strand"] === -1 || payload["forward"] === false) {
    return -1;
  }
  if (payload["strand"] === 1 || payload["forward"] === true) {
    return 1;
  }
  return null;
}

function translationFrame(payload: Record<string, unknown>, existing?: Translation): number | null {
  const raw = asInteger(payload["frame"]);
  if (raw !== null) {
    return raw >= -3 && raw <= 3 && raw !== 0 ? raw : null;
  }
  return strandFrame(payload) ?? existing?.frame ?? 1;
}

function translationResidues(
  payload: Record<string, unknown>,
  existing?: Translation,
): StringResult {
  const residues = payload["residues"] ?? payload["proteinSequence"] ?? existing?.residues;
  if (typeof residues !== "string" || !/^[A-Z*]*$/u.test(residues)) {
    return unsupported(
      "adapter.translation-residues-unsupported",
      "A translation needs uppercase protein residues (residues or proteinSequence)",
      "$.payload.residues",
    );
  }
  return { kind: "ok", value: residues };
}

type SpanResult = { readonly kind: "ok"; readonly value: Span } | Unsupported;

function translationSource(
  payload: Record<string, unknown>,
  context: TranslationContext,
): SpanResult {
  const start = asInteger(payload["start"]);
  const end = asInteger(payload["end"]);
  if (start === null || end === null) {
    return unsupported(
      "adapter.translation-range-invalid",
      "A translation needs an inclusive source range",
      "$.payload",
    );
  }
  try {
    return {
      kind: "ok",
      value: spanFromOve({ start, end }, context.document.residues.length, "range"),
    };
  } catch (error) {
    if (error instanceof OveConversionError) {
      return unsupported(error.code, error.message, "$.payload");
    }
    throw error;
  }
}

function translationCodonTable(
  payload: Record<string, unknown>,
  existing?: Translation,
): Translation["codonTable"] {
  const table = asInteger(payload["codonTable"]);
  return table !== null && table >= 1 && table <= 33 ? table : (existing?.codonTable ?? 1);
}

function buildTranslation(
  payload: Record<string, unknown>,
  existing: Translation | undefined,
  id: string,
  oveId: string | null,
  residues: string,
  frame: Translation["frame"],
  source: Span,
): Translation {
  return {
    id,
    residues,
    source,
    frame,
    codonTable: translationCodonTable(payload, existing),
    sourceStrand: frame > 0 ? "forward" : "reverse",
    notes: typeof payload["notes"] === "string" ? payload["notes"] : (existing?.notes ?? ""),
    metadata: existing?.metadata ?? createMetadata(payload["metadata"], oveId, id),
  };
}

function translateUpsertTranslation(
  payload: Record<string, unknown>,
  context: TranslationContext,
): TranslationResult {
  const oveId = payloadId(payload);
  const existing = resolveExisting(context.document.translations, oveId, context);
  const id = existing?.id ?? context.nextAnnotationId("translation");
  const residues = translationResidues(payload, existing);
  if (residues.kind === "unsupported") {
    return residues;
  }
  const frame = translationFrame(payload, existing);
  if (frame === null) {
    return unsupported(
      "adapter.translation-frame-invalid",
      "A translation frame must be -3..-1 or 1..3",
      "$.payload.frame",
    );
  }
  const source = translationSource(payload, context);
  if (source.kind === "unsupported") {
    return source;
  }
  const translation = buildTranslation(
    payload,
    existing,
    id,
    oveId,
    residues.value,
    frame as Translation["frame"],
    source.value,
  );
  if (existing === undefined && oveId !== null) {
    context.rememberOveIdAlias?.(oveId, id);
  }
  return {
    kind: "command",
    command: commandFor(
      context,
      existing
        ? { kind: "update-translation", translationId: id, translation }
        : { kind: "add-translation", translation },
    ),
  };
}

function originFromPayload(payload: unknown): number | null {
  return isRecord(payload)
    ? asInteger(payload["new_origin"] ?? payload["origin"] ?? payload["position"])
    : asInteger(payload);
}

function translateOriginRotation(
  action: AnyAction,
  context: TranslationContext,
): TranslationResult {
  if (context.document.topology !== "circular") {
    return unsupported(
      "adapter.origin-requires-circular",
      "Origin rotation requires a circular document",
      "$.payload",
    );
  }
  const origin = originFromPayload(action.payload);
  if (origin === null) {
    return unsupported(
      "adapter.origin-invalid",
      "An origin rotation needs a numeric origin",
      "$.payload",
    );
  }
  return {
    kind: "command",
    command: commandFor(context, { kind: "set-topology", topology: "circular", origin }),
  };
}

function circularFlag(payload: unknown): boolean | null {
  if (typeof payload === "boolean") {
    return payload;
  }
  if (isRecord(payload)) {
    return payload["circular"] === true;
  }
  return null;
}

function translateCircularFlag(action: AnyAction, context: TranslationContext): TranslationResult {
  const circular = circularFlag(action.payload);
  if (circular === null) {
    return unsupported(
      "adapter.topology-invalid",
      "A topology update needs a boolean circular flag",
      "$.payload",
    );
  }
  return {
    kind: "command",
    command: commandFor(context, {
      kind: "set-topology",
      topology: circular ? "circular" : "linear",
      origin: circular ? 0 : null,
    }),
  };
}

function translateTopology(action: AnyAction, context: TranslationContext): TranslationResult {
  const meta = isRecord(action.meta) ? action.meta : {};
  if (meta["openGeneTruncation"] !== undefined) {
    return unsupported(
      "adapter.topology-truncation-unsupported",
      "Linearizing with annotation truncation is not one atomic v1 command; truncate the wrap features first",
      "$.meta.openGeneTruncation",
    );
  }
  if (action.type === "SET_ORIGIN" || action.type === "ROTATE_ORIGIN") {
    return translateOriginRotation(action, context);
  }
  return translateCircularFlag(action, context);
}

function translateSyntheticResidueAction(
  action: AnyAction,
  context: TranslationContext,
): TranslationResult {
  if (!isRecord(action.payload)) {
    return unsupported(
      "adapter.residue-action-invalid",
      `${String(action.type)} requires an object payload`,
      "$.payload",
    );
  }
  const operation =
    action.type === "REPLACE_BPS"
      ? "replace_bases"
      : action.type === "DELETE_BPS"
        ? "delete_bases"
        : "insert_bases";
  const payload = action.payload;
  const applied = applyExplicitMutation(context.document.residues, operation, payload);
  if (applied === null) {
    return unsupported(
      "adapter.unsupported-operation",
      `${String(action.type)} payload cannot be represented as a core residue command`,
      "$.payload",
    );
  }
  return { kind: "command", command: commandFor(context, operationForEdit(applied)) };
}

function upsertFeatureAction(action: AnyAction, context: TranslationContext): TranslationResult {
  return isRecord(action.payload)
    ? translateUpsertFeature(action.payload, context)
    : unsupported(
        "adapter.feature-payload-invalid",
        "UPSERT_FEATURE requires an annotation object",
        "$.payload",
      );
}

function upsertPrimerAction(action: AnyAction, context: TranslationContext): TranslationResult {
  return isRecord(action.payload)
    ? translateUpsertPrimer(action.payload, context)
    : unsupported(
        "adapter.primer-payload-invalid",
        "UPSERT_PRIMER requires an annotation object",
        "$.payload",
      );
}

function upsertTranslationAction(
  action: AnyAction,
  context: TranslationContext,
): TranslationResult {
  return isRecord(action.payload)
    ? translateUpsertTranslation(action.payload, context)
    : unsupported(
        "adapter.translation-payload-invalid",
        "UPSERT_TRANSLATION requires an annotation object",
        "$.payload",
      );
}

function deleteFeatureAction(action: AnyAction, context: TranslationContext): TranslationResult {
  return translateDeleteAnnotation(action, context, "feature");
}

function deletePrimerAction(action: AnyAction, context: TranslationContext): TranslationResult {
  return translateDeleteAnnotation(action, context, "primer");
}

function deleteTranslationAction(
  action: AnyAction,
  context: TranslationContext,
): TranslationResult {
  return translateDeleteAnnotation(action, context, "translation");
}

type ActionTranslator = (action: AnyAction, context: TranslationContext) => TranslationResult;

/** Every action type the sink translates, mapped to its translator. */
const ACTION_TRANSLATORS: ReadonlyMap<string, ActionTranslator> = new Map([
  ["SEQUENCE_DATA_UPDATE", translateSequenceDataUpdate],
  ["UPSERT_FEATURE", upsertFeatureAction],
  ["DELETE_FEATURE", deleteFeatureAction],
  ["UPSERT_PRIMER", upsertPrimerAction],
  ["DELETE_PRIMER", deletePrimerAction],
  ["UPSERT_TRANSLATION", upsertTranslationAction],
  ["DELETE_TRANSLATION", deleteTranslationAction],
  ["UPDATE_CIRCULAR", translateTopology],
  ["SET_CIRCULAR", translateTopology],
  ["SET_ORIGIN", translateTopology],
  ["ROTATE_ORIGIN", translateTopology],
  ["ADD_BPS", translateSyntheticResidueAction],
  ["addBps", translateSyntheticResidueAction],
  ["DELETE_BPS", translateSyntheticResidueAction],
  ["REPLACE_BPS", translateSyntheticResidueAction],
]);

/**
 * Translate one OVE action into a core command or a named refusal. Returns
 * `null` when the action is not a document mutation the sink owns.
 */
export function translateOveAction(
  action: AnyAction,
  context: TranslationContext,
): TranslationResult | null {
  const type: unknown = action.type;
  if (typeof type !== "string") {
    return null;
  }
  const translator = ACTION_TRANSLATORS.get(type);
  return translator === undefined ? null : translator(action, context);
}

/**
 * The per-surface entry point. It owns translation identity, submits the
 * command to the shared session and records named refusals for the surface.
 */
export class OveCommandSink {
  private readonly session: DocumentSession;
  private readonly surfaceId: string;
  private readonly report: (diagnostic: AdapterDiagnostic) => void;
  private readonly blocked: string[];
  /**
   * View id -> core id for every create this sink translated. The projection
   * normally replaces the view id before the next gesture, but an in-flight
   * update, selection or delete can still carry it.
   */
  private readonly oveIdAliases = new Map<string, string>();

  constructor(options: CommandSinkOptions) {
    this.session = options.session;
    this.surfaceId = options.surfaceId;
    this.report = options.report;
    this.blocked = options.blocked;
  }

  lastDocument(): MoleculeDocument {
    return this.session.document();
  }

  /** Resolve an OVE-minted annotation id to the core id this sink allocated. */
  resolveOveId(id: string): string {
    return this.oveIdAliases.get(id) ?? id;
  }

  outcome(action: AnyAction): SinkActionOutcome {
    const type: unknown = action.type;
    if (typeof type !== "string") {
      return "pass";
    }
    if (type === "VE_UNDO" || type === "VE_REDO") {
      this.runHistory(type);
      return "handled";
    }
    if (INERT_ACTIONS.has(type)) {
      this.refuseInert(type);
      return "handled";
    }
    if (!SUPPORTED_MUTATION_ACTIONS.has(type)) {
      return "pass";
    }
    return this.handleMutation(action, type);
  }

  private runHistory(type: "VE_UNDO" | "VE_REDO"): void {
    const result =
      type === "VE_UNDO"
        ? this.session.undo((diagnostic) => this.emit(diagnostic))
        : this.session.redo((diagnostic) => this.emit(diagnostic));
    if (result.status !== "accepted") {
      this.record(type);
    }
  }

  private refuseInert(type: string): void {
    this.refuse(
      type,
      inertRefusalCode(type),
      INERT_MESSAGES[type] ?? `OVE action ${type} has no core command`,
      "$.action",
    );
  }

  private handleMutation(action: AnyAction, type: string): SinkActionOutcome {
    const translation = translateOveAction(action, this.translationContext());
    if (translation === null) {
      return "pass";
    }
    if (translation.kind === "unsupported") {
      this.refuse(type, translation.code, translation.message, translation.path);
      return "handled";
    }
    const result = this.session.execute(translation.command, (diagnostic) => this.emit(diagnostic));
    if (result.status !== "accepted") {
      this.record(type);
    }
    return "handled";
  }

  private translationContext(): TranslationContext {
    return {
      document: this.session.document(),
      documentId: this.session.documentId,
      surfaceId: this.surfaceId,
      commandId: this.session.nextCommandId(),
      transactionId: this.session.nextTransactionId(),
      nextAnnotationId: (kind) => this.session.nextAnnotationId(kind),
      oveIdAliases: this.oveIdAliases,
      rememberOveIdAlias: (oveId, coreId) => {
        if (oveId !== coreId) {
          this.oveIdAliases.set(oveId, coreId);
        }
      },
    };
  }

  /** Submit an externally built command (app menus, tests) through the same seam. */
  submit(command: unknown): TransactionResult {
    const result = this.session.execute(command, (diagnostic) => this.emit(diagnostic));
    if (result.status !== "accepted") {
      this.record("command");
    }
    return result;
  }

  /** Submit a typed operation with adapter-owned envelope identity. */
  submitOperation(operation: DocumentOperation): TransactionResult {
    const document = this.session.document();
    return this.submit({
      schemaVersion: 1,
      commandId: this.session.nextCommandId(),
      documentId: this.session.documentId,
      surfaceId: this.surfaceId,
      transactionId: this.session.nextTransactionId(),
      baseRevision: document.revision,
      scope: commandScopeForOperation(operation),
      operation,
    });
  }

  undo(): TransactionResult {
    const result = this.session.undo((diagnostic) => this.emit(diagnostic));
    if (result.status !== "accepted") {
      this.record("VE_UNDO");
    }
    return result;
  }

  redo(): TransactionResult {
    const result = this.session.redo((diagnostic) => this.emit(diagnostic));
    if (result.status !== "accepted") {
      this.record("VE_REDO");
    }
    return result;
  }

  private emit(diagnostic: AdapterDiagnostic): void {
    this.report({ ...diagnostic, surfaceId: this.surfaceId });
  }

  private record(type: string): void {
    if (!this.blocked.includes(type)) {
      this.blocked.push(type);
    }
  }

  /**
   * Report a named refusal, record it for the surface, and re-project the
   * authoritative snapshot so a refused payload never lingers in the view.
   */
  refuse(type: string, code: string, message: string, path: string): void {
    this.record(type);
    this.report({
      code,
      severity: "error",
      message,
      documentId: this.session.documentId,
      surfaceId: this.surfaceId,
      path,
    });
    this.session.renderAll();
  }
}
