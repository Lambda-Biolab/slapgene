/**
 * Reusable test-only document fidelity comparison harness for SnapGene stages
 * S0-S8.
 *
 * This module is intentionally not exported from the `@slapgene/formats`
 * package entry point and is not called by production code. It captures a
 * document and its optional native History graph at a named stage, compares
 * record inventories, stable identities, field presence and values, order,
 * references and associated metadata, and separates current document metadata
 * from historical snapshot metadata. Every difference carries one exact
 * classification from `FIDELITY_CLASSIFICATIONS` plus evidence; no field is
 * ignored globally and successful file parsing is not treated as field
 * equivalence. Report evidence contains structural ids, counts and SHA-256
 * digests instead of raw field values.
 */
import { createHash } from "node:crypto";

import type { HistoryGraph, MoleculeDocument } from "@slapgene/core";

import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { parseSnapGeneDna } from "../src/snapgene.js";

export const FIDELITY_STAGES = [
  { id: "S0", name: "original immutable source" },
  { id: "S1", name: "OpenGene file-only import" },
  { id: "S2", name: "internal document and History representation" },
  { id: "S3", name: "experimental emitted file" },
  { id: "S4", name: "reference application initial observation" },
  { id: "S5", name: "immediate Save As" },
  { id: "S6", name: "cold close" },
  { id: "S7", name: "fresh-process reopen" },
  { id: "S8", name: "OpenGene file-only reimport" },
] as const;

export type FidelityStageId = (typeof FIDELITY_STAGES)[number]["id"];

export const FIDELITY_CLASSIFICATIONS = [
  "EXACT",
  "EQUIVALENT_NORMALIZATION",
  "REFERENCE_GENERATED",
  "SOURCE_INVALID_OR_INCOMPATIBLE",
  "SLAPGENE_IMPORT_LOSS",
  "SLAPGENE_SERIALIZATION_LOSS",
  "REFERENCE_REJECTION",
  "UNKNOWN",
] as const;

export type FidelityClassification = (typeof FIDELITY_CLASSIFICATIONS)[number];
export type FidelityDifferenceScope = "current" | "historical" | "history";
export type FidelityDifferenceKind =
  | "inventory"
  | "identity"
  | "presence"
  | "value"
  | "order"
  | "reference"
  | "association"
  | "metadata";
export type FidelityDifferenceChange = "added" | "removed" | "changed" | "reordered" | "invalid";
export type FidelityStageOutcome = "observed" | "rejected" | "invalid-or-incompatible" | "missing";
export type FidelityStageOrigin = "file" | "internal" | "observation";

export interface FidelityStageArtifact {
  readonly bytesSha256: string | null;
  readonly byteLength: number | null;
}

export interface FidelityDiagnostic {
  readonly code: string;
  readonly path: string;
  readonly severity: "error" | "warning";
}

export interface FidelityStageObservation {
  readonly stage: FidelityStageId;
  readonly origin: FidelityStageOrigin;
  readonly artifact: FidelityStageArtifact;
  readonly outcome: FidelityStageOutcome;
  readonly document: MoleculeDocument | null;
  readonly history: HistoryGraph | null;
  readonly diagnostics: readonly FidelityDiagnostic[];
}

export interface FidelityValueSummary {
  readonly present: boolean;
  readonly type: string;
  readonly length: number | null;
  readonly sha256: string | null;
  /** Raw scalar values are never retained; digests carry scalar evidence. */
  readonly value: null;
  readonly itemCount: number | null;
  readonly keyCount: number | null;
  readonly id: string | null;
}

export interface FidelityRuleMatch {
  readonly from?: FidelityStageId | readonly FidelityStageId[];
  readonly to?: FidelityStageId | readonly FidelityStageId[];
  readonly scope?: FidelityDifferenceScope | readonly FidelityDifferenceScope[];
  readonly kind?: FidelityDifferenceKind | readonly FidelityDifferenceKind[];
  readonly change?: FidelityDifferenceChange | readonly FidelityDifferenceChange[];
  readonly path?: string | RegExp;
  readonly pathPrefix?: string;
}

export interface FidelityClassificationRule {
  readonly id: string;
  readonly classification: FidelityClassification;
  readonly evidence: string;
  readonly match: FidelityRuleMatch;
}

export interface FidelityDifference {
  readonly scope: FidelityDifferenceScope;
  readonly kind: FidelityDifferenceKind;
  readonly change: FidelityDifferenceChange;
  readonly path: string;
  readonly before: FidelityValueSummary;
  readonly after: FidelityValueSummary;
  readonly classification: FidelityClassification;
  readonly evidence: string;
}

export interface FidelityComparisonCounts {
  readonly current: number;
  readonly historical: number;
  readonly history: number;
  readonly records: number;
  readonly references: number;
  readonly metadata: number;
}

export interface FidelityComparisonArtifacts {
  readonly before: FidelityStageArtifact & { readonly outcome: FidelityStageOutcome };
  readonly after: FidelityStageArtifact & { readonly outcome: FidelityStageOutcome };
  readonly byteIdentical: boolean | null;
}

export interface FidelityComparisonResult {
  readonly from: FidelityStageId;
  readonly to: FidelityStageId;
  readonly exact: boolean;
  /** `EXACT` for an exact match; otherwise the sole class when uniform, else `UNKNOWN`. */
  readonly classification: FidelityClassification;
  readonly differences: readonly FidelityDifference[];
  readonly current: readonly FidelityDifference[];
  readonly historical: readonly FidelityDifference[];
  readonly history: readonly FidelityDifference[];
  readonly classificationCounts: Readonly<Record<FidelityClassification, number>>;
  readonly compared: FidelityComparisonCounts;
  readonly artifacts: FidelityComparisonArtifacts;
  readonly integrity: {
    readonly beforeIssues: readonly string[];
    readonly afterIssues: readonly string[];
  };
}

export interface FidelityFileCaptureOptions {
  readonly documentId?: string;
  readonly revision?: number;
  readonly name?: string;
  readonly branchName?: string;
  readonly outcome?: FidelityStageOutcome;
}

export interface FidelityInternalCaptureOptions {
  readonly outcome?: FidelityStageOutcome;
}

export interface FidelityComparisonOptions {
  readonly rules?: readonly FidelityClassificationRule[];
}

interface MutableCounts {
  current: number;
  historical: number;
  history: number;
  records: number;
  references: number;
  metadata: number;
}

interface DifferenceDraft {
  readonly scope: FidelityDifferenceScope;
  readonly kind: FidelityDifferenceKind;
  readonly change: FidelityDifferenceChange;
  readonly path: string;
  readonly before: FidelityValueSummary;
  readonly after: FidelityValueSummary;
  readonly detail: string;
}

interface ComparisonContext {
  readonly from: FidelityStageId;
  readonly to: FidelityStageId;
  readonly before: FidelityStageObservation;
  readonly after: FidelityStageObservation;
  readonly rules: readonly FidelityClassificationRule[];
  readonly differences: FidelityDifference[];
  readonly counts: MutableCounts;
}

interface HistoryIntegrityIssue {
  readonly path: string;
  readonly kind: "reference" | "association";
  readonly targetId: string;
  readonly detail: string;
}

type RecordComparator = (
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
) => void;

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function summary(
  present: boolean,
  type: string,
  fields: Partial<Omit<FidelityValueSummary, "present" | "type" | "value">> = {},
): FidelityValueSummary {
  return {
    present,
    type,
    length: fields.length ?? null,
    sha256: fields.sha256 ?? null,
    value: null,
    itemCount: fields.itemCount ?? null,
    keyCount: fields.keyCount ?? null,
    id: fields.id ?? null,
  };
}

function missingSummary(): FidelityValueSummary {
  return summary(false, "missing");
}

function recordSummary(id: string): FidelityValueSummary {
  return summary(true, "record", { id });
}

function referenceSummary(id: string): FidelityValueSummary {
  return summary(true, "reference", { id });
}

function summarizeValue(value: unknown): FidelityValueSummary {
  if (value === undefined) return missingSummary();
  if (value === null) return summary(true, "null");
  if (typeof value === "string") {
    return summary(true, "string", { length: value.length, sha256: sha256(value) });
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return summary(true, typeof value, { sha256: sha256(String(value)) });
  }
  if (Array.isArray(value)) return summary(true, "array", { itemCount: value.length });
  if (typeof value === "object") {
    return summary(true, "object", { keyCount: Object.keys(value).length });
  }
  return summary(true, typeof value);
}

function summarizeDiagnostics(
  diagnostics: readonly {
    readonly code: string;
    readonly path: string;
    readonly severity: "error" | "warning";
  }[],
): FidelityDiagnostic[] {
  return diagnostics.map((entry) => ({
    code: entry.code,
    path: entry.path,
    severity: entry.severity,
  }));
}

/**
 * Capture a file-backed stage by parsing the exact bytes as OpenGene does at a
 * file-only import/reopen boundary and decoding any retained native History.
 */
export function captureFileStage(
  stage: FidelityStageId,
  bytes: Uint8Array,
  options: FidelityFileCaptureOptions = {},
): FidelityStageObservation {
  const artifact: FidelityStageArtifact = {
    bytesSha256: sha256(bytes),
    byteLength: bytes.byteLength,
  };
  const outcome = options.outcome ?? "observed";
  const parsed = parseSnapGeneDna(bytes, {
    documentId: options.documentId ?? "fidelity-document",
    revision: options.revision ?? 0,
    name: options.name ?? "Fidelity document",
  });
  if (!parsed.ok) {
    return {
      stage,
      origin: "file",
      artifact,
      outcome,
      document: null,
      history: null,
      diagnostics: summarizeDiagnostics(parsed.diagnostics),
    };
  }
  const diagnostics = summarizeDiagnostics(parsed.diagnostics);
  const decoded = decodeSnapgeneNativeDocumentHistory(
    parsed.value,
    options.branchName === undefined ? {} : { branchName: options.branchName },
  );
  if (!decoded.ok) {
    return {
      stage,
      origin: "file",
      artifact,
      outcome,
      document: parsed.value,
      history: null,
      diagnostics: [...diagnostics, ...summarizeDiagnostics(decoded.diagnostics)],
    };
  }
  return {
    stage,
    origin: "file",
    artifact,
    outcome,
    document: parsed.value,
    history: decoded.value,
    diagnostics: [...diagnostics, ...summarizeDiagnostics(decoded.diagnostics)],
  };
}

/** Capture an in-memory internal document and History graph stage. */
export function captureInternalStage(
  stage: FidelityStageId,
  document: MoleculeDocument,
  history: HistoryGraph | null,
  options: FidelityInternalCaptureOptions = {},
): FidelityStageObservation {
  return {
    stage,
    origin: "internal",
    artifact: { bytesSha256: null, byteLength: null },
    outcome: options.outcome ?? "observed",
    document,
    history,
    diagnostics: [],
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function unionKeys(left: Record<string, unknown>, right: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
}

function noteComparison(
  ctx: ComparisonContext,
  scope: FidelityDifferenceScope,
  kind?: FidelityDifferenceKind,
): void {
  ctx.counts[scope] += 1;
  if (kind === "metadata") ctx.counts.metadata += 1;
  if (kind === "reference" || kind === "association") ctx.counts.references += 1;
}

function matchesOneOf<T>(constraint: T | readonly T[] | undefined, value: T): boolean {
  if (constraint === undefined) return true;
  if (Array.isArray(constraint)) return (constraint as readonly T[]).includes(value);
  return constraint === value;
}

function matchesPath(match: FidelityRuleMatch, path: string): boolean {
  if (match.path !== undefined) {
    if (typeof match.path === "string") {
      if (match.path !== path) return false;
    } else if (!match.path.test(path)) {
      return false;
    }
  }
  if (match.pathPrefix !== undefined && !path.startsWith(match.pathPrefix)) return false;
  return true;
}

function matchesRule(
  rule: FidelityClassificationRule,
  draft: DifferenceDraft,
  ctx: ComparisonContext,
): boolean {
  const match = rule.match;
  return (
    matchesOneOf(match.from, ctx.from) &&
    matchesOneOf(match.to, ctx.to) &&
    matchesOneOf(match.scope, draft.scope) &&
    matchesOneOf(match.kind, draft.kind) &&
    matchesOneOf(match.change, draft.change) &&
    matchesPath(match, draft.path)
  );
}

function boundaryDomain(
  from: FidelityStageId,
  to: FidelityStageId,
): "import" | "serialization" | "reference" | "none" {
  const boundary = `${from}->${to}`;
  if (boundary === "S0->S1" || boundary === "S1->S2" || boundary === "S7->S8") {
    return "import";
  }
  if (boundary === "S2->S3") return "serialization";
  if (
    boundary === "S3->S4" ||
    boundary === "S4->S5" ||
    boundary === "S5->S6" ||
    boundary === "S6->S7"
  ) {
    return "reference";
  }
  return "none";
}

function outcomeClassification(
  ctx: ComparisonContext,
): { readonly classification: FidelityClassification; readonly evidence: string } | null {
  const rejected = [ctx.before, ctx.after].filter((entry) => entry.outcome === "rejected");
  if (rejected.length > 0) {
    return {
      classification: "REFERENCE_REJECTION",
      evidence: `stage ${rejected.map((entry) => entry.stage).join(",")} records reference rejection`,
    };
  }
  const invalid = [ctx.before, ctx.after].filter(
    (entry) => entry.outcome === "invalid-or-incompatible",
  );
  if (invalid.length > 0) {
    return {
      classification: "SOURCE_INVALID_OR_INCOMPATIBLE",
      evidence: `stage ${invalid.map((entry) => entry.stage).join(",")} records invalid or incompatible source`,
    };
  }
  return null;
}

function boundaryClassification(
  draft: DifferenceDraft,
  domain: "import" | "serialization" | "reference" | "none",
): { readonly classification: FidelityClassification; readonly evidence: string } {
  if (domain === "import") {
    return draft.change === "added"
      ? {
          classification: "UNKNOWN",
          evidence: "value or record added at OpenGene import without a normalization rule",
        }
      : {
          classification: "SLAPGENE_IMPORT_LOSS",
          evidence: "value, record, order or reference lost or changed at OpenGene import",
        };
  }
  if (domain === "serialization") {
    return draft.change === "added"
      ? {
          classification: "UNKNOWN",
          evidence: "value or record added at OpenGene serialization without a normalization rule",
        }
      : {
          classification: "SLAPGENE_SERIALIZATION_LOSS",
          evidence: "value, record, order or reference lost or changed at OpenGene serialization",
        };
  }
  if (domain === "reference") {
    return draft.change === "added"
      ? {
          classification: "REFERENCE_GENERATED",
          evidence: "value or record added at a reference application stage",
        }
      : {
          classification: "UNKNOWN",
          evidence:
            "value, record, order or reference changed at a reference stage without a proving rule or outcome",
        };
  }
  return {
    classification: "UNKNOWN",
    evidence: "change at an unclassified stage boundary without a proving rule",
  };
}

function classifyDraft(
  draft: DifferenceDraft,
  ctx: ComparisonContext,
): { readonly classification: FidelityClassification; readonly evidence: string } {
  const rule = ctx.rules.find((candidate) => matchesRule(candidate, draft, ctx));
  if (rule !== undefined) {
    return {
      classification: rule.classification,
      evidence: `rule ${rule.id}: ${rule.evidence}`,
    };
  }
  const outcome = outcomeClassification(ctx);
  if (outcome !== null) return outcome;
  return boundaryClassification(draft, boundaryDomain(ctx.from, ctx.to));
}

function addDifference(ctx: ComparisonContext, draft: DifferenceDraft): void {
  const classified = classifyDraft(draft, ctx);
  ctx.differences.push({
    scope: draft.scope,
    kind: draft.kind,
    change: draft.change,
    path: draft.path,
    before: draft.before,
    after: draft.after,
    classification: classified.classification,
    evidence: `${classified.evidence}; boundary ${ctx.from}->${ctx.to}; ${draft.path} ${draft.change}: ${draft.detail}`,
  });
}

function addPresenceDifference(
  ctx: ComparisonContext,
  before: unknown,
  after: unknown,
  path: string,
  scope: FidelityDifferenceScope,
  kind: FidelityDifferenceKind,
): void {
  const presentAfter = after !== undefined;
  addDifference(ctx, {
    scope,
    kind,
    change: presentAfter ? "added" : "removed",
    path,
    before: summarizeValue(before),
    after: summarizeValue(after),
    detail: presentAfter ? "present only in after stage" : "present only in before stage",
  });
  noteComparison(ctx, scope, kind);
}

function missingFieldKind(kind: FidelityDifferenceKind): FidelityDifferenceKind {
  if (kind === "metadata") return "metadata";
  if (kind === "identity") return "identity";
  return "presence";
}

function compareAbsentGeneric(
  ctx: ComparisonContext,
  before: unknown,
  after: unknown,
  path: string,
  scope: FidelityDifferenceScope,
  kind: FidelityDifferenceKind,
): void {
  if (before === after) return;
  addPresenceDifference(ctx, before, after, path, scope, missingFieldKind(kind));
}

function compareGenericLeaf(
  ctx: ComparisonContext,
  before: unknown,
  after: unknown,
  path: string,
  scope: FidelityDifferenceScope,
  kind: FidelityDifferenceKind,
): void {
  noteComparison(ctx, scope, kind);
  if (Object.is(before, after)) return;
  addDifference(ctx, {
    scope,
    kind,
    change: "changed",
    path,
    before: summarizeValue(before),
    after: summarizeValue(after),
    detail: `${kind} value differs`,
  });
}

function compareGeneric(
  ctx: ComparisonContext,
  before: unknown,
  after: unknown,
  path: string,
  scope: FidelityDifferenceScope,
  kind: FidelityDifferenceKind,
): void {
  if (before === undefined || after === undefined) {
    compareAbsentGeneric(ctx, before, after, path, scope, kind);
    return;
  }
  if (isPlainObject(before) && isPlainObject(after)) {
    compareGenericObject(ctx, before, after, path, scope, kind);
    return;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    compareGenericArray(ctx, before, after, path, scope, kind);
    return;
  }
  compareGenericLeaf(ctx, before, after, path, scope, kind);
}

function compareGenericObject(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
  kind: FidelityDifferenceKind,
): void {
  for (const key of unionKeys(before, after)) {
    const childPath = `${path}.${key}`;
    const childKind: FidelityDifferenceKind =
      key === "metadata" ? "metadata" : kind === "metadata" ? "metadata" : kind;
    compareGeneric(
      ctx,
      hasOwn(before, key) ? before[key] : undefined,
      hasOwn(after, key) ? after[key] : undefined,
      childPath,
      scope,
      childKind,
    );
  }
}

function compareGenericArray(
  ctx: ComparisonContext,
  before: readonly unknown[],
  after: readonly unknown[],
  path: string,
  scope: FidelityDifferenceScope,
  kind: FidelityDifferenceKind,
): void {
  noteComparison(ctx, scope, kind);
  const length = Math.max(before.length, after.length);
  for (let index = 0; index < length; index += 1) {
    const childPath = `${path}[${String(index)}]`;
    const left = before[index];
    const right = after[index];
    if (index >= before.length || index >= after.length) {
      const missingKind: FidelityDifferenceKind = kind === "metadata" ? "metadata" : "presence";
      addPresenceDifference(ctx, left, right, childPath, scope, missingKind);
      continue;
    }
    compareGeneric(ctx, left, right, childPath, scope, kind);
  }
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function compareReferenceList(
  ctx: ComparisonContext,
  before: unknown,
  after: unknown,
  path: string,
  scope: FidelityDifferenceScope,
  kind: "reference" | "association",
): void {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    compareGeneric(ctx, before, after, path, scope, kind);
    return;
  }
  const beforeList = before.map((entry) => String(entry));
  const afterList = after.map((entry) => String(entry));
  noteComparison(ctx, scope, kind);
  const length = Math.max(beforeList.length, afterList.length);
  for (let index = 0; index < length; index += 1) {
    const left = beforeList[index];
    const right = afterList[index];
    const childPath = `${path}[${String(index)}]`;
    if (left === right) continue;
    if (left === undefined) {
      addDifference(ctx, {
        scope,
        kind,
        change: "added",
        path: childPath,
        before: missingSummary(),
        after: referenceSummary(right ?? ""),
        detail: "reference added",
      });
    } else if (right === undefined) {
      addDifference(ctx, {
        scope,
        kind,
        change: "removed",
        path: childPath,
        before: referenceSummary(left),
        after: missingSummary(),
        detail: "reference removed",
      });
    } else {
      addDifference(ctx, {
        scope,
        kind,
        change: "changed",
        path: childPath,
        before: referenceSummary(left),
        after: referenceSummary(right),
        detail: "reference target differs",
      });
    }
  }
  const beforeSorted = [...beforeList].sort();
  const afterSorted = [...afterList].sort();
  if (!sameStringArray(beforeList, afterList) && sameStringArray(beforeSorted, afterSorted)) {
    addDifference(ctx, {
      scope,
      kind: "order",
      change: "reordered",
      path: `${path}.order`,
      before: summarizeValue(beforeList),
      after: summarizeValue(afterList),
      detail: "reference order differs",
    });
  }
  ctx.counts.references += length;
}

function recordIdentity(record: unknown, identityKey: string, index: number): string {
  if (isPlainObject(record)) {
    const id = record[identityKey];
    if (typeof id === "string" && id.length > 0) return id;
  }
  return `#${String(index)}`;
}

function indexRecords(records: readonly unknown[], identityKey: string): Map<string, unknown> {
  const map = new Map<string, unknown>();
  records.forEach((record, index) => {
    map.set(recordIdentity(record, identityKey, index), record);
  });
  return map;
}

function addRecordInventoryDifferences(
  ctx: ComparisonContext,
  beforeMap: ReadonlyMap<string, unknown>,
  afterMap: ReadonlyMap<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  for (const id of beforeMap.keys()) {
    if (afterMap.has(id)) continue;
    ctx.counts.records += 1;
    noteComparison(ctx, scope, "inventory");
    addDifference(ctx, {
      scope,
      kind: "inventory",
      change: "removed",
      path: `${path}[${id}]`,
      before: recordSummary(id),
      after: missingSummary(),
      detail: `record ${id} is missing from after stage`,
    });
  }
  for (const id of afterMap.keys()) {
    if (beforeMap.has(id)) continue;
    ctx.counts.records += 1;
    noteComparison(ctx, scope, "inventory");
    addDifference(ctx, {
      scope,
      kind: "inventory",
      change: "added",
      path: `${path}[${id}]`,
      before: missingSummary(),
      after: recordSummary(id),
      detail: `record ${id} is present only in after stage`,
    });
  }
}

function addRecordOrderDifference(
  ctx: ComparisonContext,
  beforeMap: ReadonlyMap<string, unknown>,
  afterMap: ReadonlyMap<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  const commonBefore = [...beforeMap.keys()].filter((id) => afterMap.has(id));
  const commonAfter = [...afterMap.keys()].filter((id) => beforeMap.has(id));
  if (sameStringArray(commonBefore, commonAfter)) return;
  noteComparison(ctx, scope, "order");
  addDifference(ctx, {
    scope,
    kind: "order",
    change: "reordered",
    path: `${path}.order`,
    before: summarizeValue(commonBefore),
    after: summarizeValue(commonAfter),
    detail: "record order differs",
  });
}

function compareMatchedRecords(
  ctx: ComparisonContext,
  beforeMap: ReadonlyMap<string, unknown>,
  afterMap: ReadonlyMap<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
  compareRecord: RecordComparator,
): void {
  for (const [id, beforeRecord] of beforeMap) {
    const afterRecord = afterMap.get(id);
    if (afterRecord === undefined) continue;
    ctx.counts.records += 1;
    noteComparison(ctx, scope, "value");
    compareRecord(
      ctx,
      isPlainObject(beforeRecord) ? beforeRecord : {},
      isPlainObject(afterRecord) ? afterRecord : {},
      `${path}[${id}]`,
      scope,
    );
  }
}

function compareRecordArray(
  ctx: ComparisonContext,
  beforeValue: unknown,
  afterValue: unknown,
  path: string,
  scope: FidelityDifferenceScope,
  identityKey: string,
  compareRecord: RecordComparator,
): void {
  if (!Array.isArray(beforeValue) || !Array.isArray(afterValue)) {
    compareGeneric(ctx, beforeValue, afterValue, path, scope, "inventory");
    return;
  }
  const beforeMap = indexRecords(beforeValue, identityKey);
  const afterMap = indexRecords(afterValue, identityKey);
  addRecordInventoryDifferences(ctx, beforeMap, afterMap, path, scope);
  addRecordOrderDifference(ctx, beforeMap, afterMap, path, scope);
  compareMatchedRecords(ctx, beforeMap, afterMap, path, scope, compareRecord);
}

function recordFieldKind(
  key: string,
  overrides: Readonly<Record<string, FidelityDifferenceKind>> = {},
): FidelityDifferenceKind {
  if (key === "metadata") return "metadata";
  return overrides[key] ?? "value";
}

function compareGenericRecord(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
  overrides: Readonly<Record<string, FidelityDifferenceKind>> = {},
): void {
  for (const key of unionKeys(before, after)) {
    compareGeneric(
      ctx,
      hasOwn(before, key) ? before[key] : undefined,
      hasOwn(after, key) ? after[key] : undefined,
      `${path}.${key}`,
      scope,
      recordFieldKind(key, overrides),
    );
  }
}

function compareFeatureRecord(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  const beforeFields = { ...before };
  const afterFields = { ...after };
  delete beforeFields["id"];
  delete afterFields["id"];
  compareGenericRecord(ctx, beforeFields, afterFields, path, scope, {
    originNodeId: "reference",
  });
}

function comparePrimerRecord(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  const beforeFields = { ...before };
  const afterFields = { ...after };
  delete beforeFields["id"];
  delete afterFields["id"];
  compareGenericRecord(ctx, beforeFields, afterFields, path, scope);
}

function compareProvenanceRecord(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  const beforeFields = { ...before };
  const afterFields = { ...after };
  delete beforeFields["id"];
  delete afterFields["id"];
  compareGenericRecord(ctx, beforeFields, afterFields, path, scope, {
    detail: "metadata",
  });
}

const DOCUMENT_RECORD_ARRAYS: Readonly<Record<string, RecordComparator>> = {
  features: compareFeatureRecord,
  primers: comparePrimerRecord,
  translations: comparePrimerRecord,
  provenance: compareProvenanceRecord,
};

function compareDocumentField(
  ctx: ComparisonContext,
  key: string,
  left: unknown,
  right: unknown,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  const comparator = DOCUMENT_RECORD_ARRAYS[key];
  if (comparator !== undefined) {
    compareRecordArray(ctx, left, right, path, scope, "id", comparator);
    return;
  }
  if (key === "editMarkers") {
    compareGeneric(ctx, left, right, path, scope, "presence");
    return;
  }
  if (key === "metadata") {
    compareGeneric(ctx, left, right, path, scope, "metadata");
    return;
  }
  compareGeneric(ctx, left, right, path, scope, key === "documentId" ? "identity" : "value");
}

function compareAbsentDocument(
  ctx: ComparisonContext,
  before: MoleculeDocument | null,
  after: MoleculeDocument | null,
  scope: FidelityDifferenceScope,
  basePath: string,
): void {
  if (before === after) return;
  addDifference(ctx, {
    scope,
    kind: "inventory",
    change: before === null ? "added" : "removed",
    path: basePath,
    before: summarizeValue(before),
    after: summarizeValue(after),
    detail: "document observation is available in only one stage",
  });
}

function compareDocument(
  ctx: ComparisonContext,
  before: MoleculeDocument | null,
  after: MoleculeDocument | null,
  scope: FidelityDifferenceScope,
  basePath: string,
): void {
  if (before === null || after === null) {
    compareAbsentDocument(ctx, before, after, scope, basePath);
    return;
  }
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  for (const key of unionKeys(beforeRecord, afterRecord)) {
    const left = hasOwn(beforeRecord, key) ? beforeRecord[key] : undefined;
    const right = hasOwn(afterRecord, key) ? afterRecord[key] : undefined;
    compareDocumentField(ctx, key, left, right, `${basePath}.${key}`, scope);
  }
}

function compareOperation(
  ctx: ComparisonContext,
  before: unknown,
  after: unknown,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  if (!isPlainObject(before) || !isPlainObject(after)) {
    compareGeneric(ctx, before, after, path, scope, "value");
    return;
  }
  compareGenericRecord(ctx, before, after, path, scope, {
    operationId: "identity",
    parameters: "metadata",
  });
}

function compareInputOccurrence(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  const beforeFields = { ...before };
  const afterFields = { ...after };
  delete beforeFields["occurrenceId"];
  delete afterFields["occurrenceId"];
  compareGenericRecord(ctx, beforeFields, afterFields, path, scope, {
    stateId: "association",
    sourceId: "association",
    contribution: "metadata",
  });
}

function compareEventReferenceFields(
  ctx: ComparisonContext,
  key: string,
  left: unknown,
  right: unknown,
  childPath: string,
  scope: FidelityDifferenceScope,
): boolean {
  if (key === "parents" || key === "children") {
    compareReferenceList(ctx, left, right, childPath, scope, "reference");
    return true;
  }
  if (key === "outputStateIds") {
    compareReferenceList(ctx, left, right, childPath, scope, "association");
    return true;
  }
  if (key === "inputs") {
    compareRecordArray(ctx, left, right, childPath, scope, "occurrenceId", compareInputOccurrence);
    return true;
  }
  if (key === "operation") {
    compareOperation(ctx, left, right, childPath, scope);
    return true;
  }
  return false;
}

function compareEventMetadataFields(
  ctx: ComparisonContext,
  key: string,
  left: unknown,
  right: unknown,
  childPath: string,
  scope: FidelityDifferenceScope,
): boolean {
  if (key === "legacyBlocks") {
    compareGeneric(ctx, left, right, childPath, scope, "metadata");
    return true;
  }
  if (key === "branchId") {
    compareGeneric(ctx, left, right, childPath, scope, "reference");
    return true;
  }
  return false;
}

function compareEventRecord(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  for (const key of unionKeys(before, after)) {
    if (key === "id") continue;
    const left = hasOwn(before, key) ? before[key] : undefined;
    const right = hasOwn(after, key) ? after[key] : undefined;
    const childPath = `${path}.${key}`;
    if (compareEventReferenceFields(ctx, key, left, right, childPath, scope)) continue;
    if (compareEventMetadataFields(ctx, key, left, right, childPath, scope)) continue;
    compareGeneric(ctx, left, right, childPath, scope, "value");
  }
}

function stateFieldKind(key: string): FidelityDifferenceKind {
  if (key === "sourceId" || key === "documentId") return "identity";
  if (key === "baseStateId") return "association";
  if (key === "metadata") return "metadata";
  return "value";
}

function compareStateField(
  ctx: ComparisonContext,
  key: string,
  left: unknown,
  right: unknown,
  childPath: string,
  scope: FidelityDifferenceScope,
): void {
  if (key === "document") {
    compareDocument(
      ctx,
      isPlainObject(left) ? (left as unknown as MoleculeDocument) : null,
      isPlainObject(right) ? (right as unknown as MoleculeDocument) : null,
      scope,
      childPath,
    );
    return;
  }
  compareGeneric(ctx, left, right, childPath, scope, stateFieldKind(key));
}

function compareStateRecord(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  for (const key of unionKeys(before, after)) {
    if (key === "stateId") continue;
    const left = hasOwn(before, key) ? before[key] : undefined;
    const right = hasOwn(after, key) ? after[key] : undefined;
    compareStateField(ctx, key, left, right, `${path}.${key}`, scope);
  }
}

function compareBranchRecord(
  ctx: ComparisonContext,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  path: string,
  scope: FidelityDifferenceScope,
): void {
  for (const key of unionKeys(before, after)) {
    if (key === "id") continue;
    const left = hasOwn(before, key) ? before[key] : undefined;
    const right = hasOwn(after, key) ? after[key] : undefined;
    compareGeneric(
      ctx,
      left,
      right,
      `${path}.${key}`,
      scope,
      key === "headEventId" ? "reference" : "value",
    );
  }
}

function compareHistoryTopLevelField(
  ctx: ComparisonContext,
  key: string,
  left: unknown,
  right: unknown,
): void {
  const path = `history.${key}`;
  if (key === "states") {
    compareRecordArray(
      ctx,
      left,
      right,
      "historical.states",
      "historical",
      "stateId",
      compareStateRecord,
    );
    return;
  }
  if (key === "events") {
    compareRecordArray(ctx, left, right, path, "history", "id", compareEventRecord);
    return;
  }
  if (key === "branches") {
    compareRecordArray(ctx, left, right, path, "history", "id", compareBranchRecord);
    return;
  }
  const kind: FidelityDifferenceKind =
    key === "documentId"
      ? "identity"
      : key === "currentBranchId" || key === "currentEventId"
        ? "reference"
        : key === "currentStateId"
          ? "association"
          : "value";
  compareGeneric(ctx, left, right, path, "history", kind);
}

function compareHistoryGraph(
  ctx: ComparisonContext,
  before: HistoryGraph | null,
  after: HistoryGraph | null,
): void {
  if (before === null || after === null) {
    if (before === after) return;
    addDifference(ctx, {
      scope: "history",
      kind: "inventory",
      change: before === null ? "added" : "removed",
      path: "history",
      before: summarizeValue(before),
      after: summarizeValue(after),
      detail: "History graph is available in only one stage",
    });
    return;
  }
  const beforeRecord = before as unknown as Record<string, unknown>;
  const afterRecord = after as unknown as Record<string, unknown>;
  for (const key of unionKeys(beforeRecord, afterRecord)) {
    compareHistoryTopLevelField(
      ctx,
      key,
      hasOwn(beforeRecord, key) ? beforeRecord[key] : undefined,
      hasOwn(afterRecord, key) ? afterRecord[key] : undefined,
    );
  }
}

function appendMissingTargetIssues(
  eventId: string,
  field: "parents" | "children",
  targets: readonly string[],
  eventIds: ReadonlySet<string>,
  issues: HistoryIntegrityIssue[],
): void {
  targets.forEach((targetId, index) => {
    if (eventIds.has(targetId)) return;
    issues.push({
      path: `history.integrity.events[${eventId}].${field}[${String(index)}]`,
      kind: "reference",
      targetId,
      detail: `event ${field} reference ${targetId} is missing`,
    });
  });
}

function collectEventIntegrityIssues(
  event: HistoryGraph["events"][number],
  branchIds: ReadonlySet<string>,
  eventIds: ReadonlySet<string>,
  eventsById: ReadonlyMap<string, HistoryGraph["events"][number]>,
  stateIds: ReadonlySet<string>,
  statesById: ReadonlyMap<string, HistoryGraph["states"][number]>,
  issues: HistoryIntegrityIssue[],
): void {
  if (!branchIds.has(event.branchId)) {
    issues.push({
      path: `history.integrity.events[${event.id}].branchId`,
      kind: "reference",
      targetId: event.branchId,
      detail: `event branch reference ${event.branchId} is missing`,
    });
  }
  appendMissingTargetIssues(event.id, "parents", event.parents, eventIds, issues);
  appendMissingTargetIssues(event.id, "children", event.children, eventIds, issues);
  event.outputStateIds.forEach((stateId, index) => {
    if (stateIds.has(stateId)) return;
    issues.push({
      path: `history.integrity.events[${event.id}].outputStateIds[${String(index)}]`,
      kind: "association",
      targetId: stateId,
      detail: `event output state association ${stateId} is missing`,
    });
  });
  event.inputs.forEach((input, index) => {
    const state = statesById.get(input.stateId);
    if (state === undefined) {
      issues.push({
        path: `history.integrity.events[${event.id}].inputs[${String(index)}].stateId`,
        kind: "association",
        targetId: input.stateId,
        detail: `event input state association ${input.stateId} is missing`,
      });
      return;
    }
    if (state.sourceId !== input.sourceId) {
      issues.push({
        path: `history.integrity.events[${event.id}].inputs[${String(index)}].sourceId`,
        kind: "association",
        targetId: input.sourceId,
        detail: `event input source association ${input.sourceId} disagrees with state source`,
      });
    }
    const contribution = input.contribution;
    if (contribution?.kind === "recorded") {
      const contributionPath = `history.integrity.events[${event.id}].inputs[${String(index)}].contribution.outputStateId`;
      if (!stateIds.has(contribution.outputStateId)) {
        issues.push({
          path: contributionPath,
          kind: "association",
          targetId: contribution.outputStateId,
          detail: `event input contribution output state association ${contribution.outputStateId} is missing`,
        });
      } else if (!event.outputStateIds.includes(contribution.outputStateId)) {
        issues.push({
          path: contributionPath,
          kind: "association",
          targetId: contribution.outputStateId,
          detail: `event input contribution output state association ${contribution.outputStateId} is not an event output`,
        });
      }
    }
  });
  event.parents.forEach((parentId, index) => {
    const parent = eventsById.get(parentId);
    if (parent !== undefined && !parent.children.includes(event.id)) {
      issues.push({
        path: `history.integrity.events[${event.id}].parents[${String(index)}]`,
        kind: "reference",
        targetId: parentId,
        detail: `parent ${parentId} does not list child ${event.id}`,
      });
    }
  });
  event.children.forEach((childId, index) => {
    const child = eventsById.get(childId);
    if (child !== undefined && !child.parents.includes(event.id)) {
      issues.push({
        path: `history.integrity.events[${event.id}].children[${String(index)}]`,
        kind: "reference",
        targetId: childId,
        detail: `child ${childId} does not list parent ${event.id}`,
      });
    }
  });
}

function collectHistoryIntegrityIssues(history: HistoryGraph): HistoryIntegrityIssue[] {
  const issues: HistoryIntegrityIssue[] = [];
  const eventsById = new Map(history.events.map((event) => [event.id, event]));
  const statesById = new Map(history.states.map((state) => [state.stateId, state]));
  const eventIds = new Set(eventsById.keys());
  const stateIds = new Set(statesById.keys());
  const branchIds = new Set(history.branches.map((branch) => branch.id));
  for (const event of history.events) {
    collectEventIntegrityIssues(
      event,
      branchIds,
      eventIds,
      eventsById,
      stateIds,
      statesById,
      issues,
    );
  }
  for (const state of history.states) {
    if (state.kind !== "transform") continue;
    if (stateIds.has(state.baseStateId)) continue;
    issues.push({
      path: `history.integrity.states[${state.stateId}].baseStateId`,
      kind: "association",
      targetId: state.baseStateId,
      detail: `transform base state association ${state.baseStateId} is missing`,
    });
  }
  history.branches.forEach((branch, index) => {
    if (!eventIds.has(branch.headEventId)) {
      issues.push({
        path: `history.integrity.branches[${branch.id}].headEventId[${String(index)}]`,
        kind: "reference",
        targetId: branch.headEventId,
        detail: `branch head event ${branch.headEventId} is missing`,
      });
    }
  });
  if (!branchIds.has(history.currentBranchId)) {
    issues.push({
      path: "history.integrity.currentBranchId",
      kind: "reference",
      targetId: history.currentBranchId,
      detail: `current branch ${history.currentBranchId} is missing`,
    });
  }
  if (!eventIds.has(history.currentEventId)) {
    issues.push({
      path: "history.integrity.currentEventId",
      kind: "reference",
      targetId: history.currentEventId,
      detail: `current event ${history.currentEventId} is missing`,
    });
  }
  if (!stateIds.has(history.currentStateId)) {
    issues.push({
      path: "history.integrity.currentStateId",
      kind: "association",
      targetId: history.currentStateId,
      detail: `current state association ${history.currentStateId} is missing`,
    });
  }
  return issues;
}

function issueKey(issue: HistoryIntegrityIssue): string {
  return `${issue.kind}:${issue.path}:${issue.targetId}`;
}

function compareHistoryIntegrity(
  ctx: ComparisonContext,
  before: HistoryGraph | null,
  after: HistoryGraph | null,
): { readonly beforeIssues: readonly string[]; readonly afterIssues: readonly string[] } {
  const beforeIssues = before === null ? [] : collectHistoryIntegrityIssues(before);
  const afterIssues = after === null ? [] : collectHistoryIntegrityIssues(after);
  const beforeKeys = new Set(beforeIssues.map(issueKey));
  for (const issue of afterIssues) {
    if (beforeKeys.has(issueKey(issue))) continue;
    noteComparison(ctx, "history", issue.kind);
    addDifference(ctx, {
      scope: "history",
      kind: issue.kind,
      change: "invalid",
      path: issue.path,
      before: referenceSummary(issue.targetId),
      after: missingSummary(),
      detail: issue.detail,
    });
  }
  return {
    beforeIssues: beforeIssues.map((issue) => `${issue.path}: ${issue.detail}`),
    afterIssues: afterIssues.map((issue) => `${issue.path}: ${issue.detail}`),
  };
}

function createCounts(): MutableCounts {
  return { current: 0, historical: 0, history: 0, records: 0, references: 0, metadata: 0 };
}

function classificationCounts(
  differences: readonly FidelityDifference[],
): Record<FidelityClassification, number> {
  const counts = Object.fromEntries(
    FIDELITY_CLASSIFICATIONS.map((classification) => [classification, 0]),
  ) as Record<FidelityClassification, number>;
  for (const difference of differences) {
    counts[difference.classification] += 1;
  }
  return counts;
}

function aggregateClassification(
  differences: readonly FidelityDifference[],
): FidelityClassification {
  if (differences.length === 0) return "EXACT";
  const classes = new Set(differences.map((difference) => difference.classification));
  if (classes.size === 1) return [...classes][0] ?? "UNKNOWN";
  return "UNKNOWN";
}

/**
 * Compare two captured stages. Current document differences, historical
 * snapshot differences and History graph/link differences are reported in
 * separate groups; each non-exact difference is classified with evidence.
 */
export function compareFidelityStages(
  before: FidelityStageObservation,
  after: FidelityStageObservation,
  options: FidelityComparisonOptions = {},
): FidelityComparisonResult {
  const counts = createCounts();
  const ctx: ComparisonContext = {
    from: before.stage,
    to: after.stage,
    before,
    after,
    rules: options.rules ?? [],
    differences: [],
    counts,
  };
  compareDocument(ctx, before.document, after.document, "current", "current");
  compareHistoryGraph(ctx, before.history, after.history);
  const integrity = compareHistoryIntegrity(ctx, before.history, after.history);
  const differences = [...ctx.differences];
  const artifact = (observation: FidelityStageObservation) => ({
    ...observation.artifact,
    outcome: observation.outcome,
  });
  const byteIdentical =
    before.artifact.bytesSha256 !== null && after.artifact.bytesSha256 !== null
      ? before.artifact.bytesSha256 === after.artifact.bytesSha256
      : null;
  return {
    from: before.stage,
    to: after.stage,
    exact: differences.length === 0,
    classification: aggregateClassification(differences),
    differences,
    current: differences.filter((entry) => entry.scope === "current"),
    historical: differences.filter((entry) => entry.scope === "historical"),
    history: differences.filter((entry) => entry.scope === "history"),
    classificationCounts: classificationCounts(differences),
    compared: { ...counts },
    artifacts: { before: artifact(before), after: artifact(after), byteIdentical },
    integrity,
  };
}
