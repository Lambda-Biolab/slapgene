/**
 * Codon usage and codon optimisation view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never defines a genetic
 * code, never hard-codes a codon table and never chooses a codon. It uses the
 * shipped NCBI standard table and the `UNIFORM_CODON_USAGE` fractions, calls the
 * existing value-only `codon-usage` and `codon-optimisation` operations and the
 * codon-usage module's grouping helpers, and turns their validated output into
 * the rows and the single edit the dialogs present. The observed counts and
 * fractions are a reduction of the operation's own genetic code over the chosen
 * frame, not a second table.
 *
 * Conventions this module owns, defined once for the UI:
 * - the analysed scope is one contiguous range selection when one exists,
 *   otherwise the whole document. Several ranges are refused instead of
 *   concatenating disjoint regions the user did not select;
 * - the frame is 1, 2 or 3, and is the reading frame of the scoped sequence.
 *   The bases before the frame's first codon are the leading offset; a length
 *   that is not a multiple of three after that offset leaves trailing bases,
 *   which are reported and never silently dropped;
 * - the usage table groups the operation's standard-code synonyms by residue.
 *   A fraction is the observed count over the residue's observed total, so the
 *   synonyms of one residue always sum to 1. CAI is the operation's number,
 *   computed over the complete codons only (the science strips one terminal
 *   stop codon);
 * - the genetic table is the science's standard code (NCBI table 1), named in
 *   the dialog. No other table is offered because the science ships only the
 *   uniform fractions;
 * - optimisation sends the translated protein to `codon-optimisation` with
 *   either the shipped uniform fractions or an empirical table reduced from
 *   this document's observed codons. Missing residues fall back to the shipped
 *   uniform fractions so a short CDS still has one codon for every residue.
 *   The model translates the returned DNA again and refuses unless the
 *   amino-acid sequence is identical before an edit is allowed;
 * - apply is exactly one core `replace` over the chosen range, so it is one
 *   revision, one History node, one edit-marker set and one undo. A refusal
 *   happens before the command exists and changes nothing.
 *
 * Reverse translation reuses the same `codon-optimisation` operation: it sends
 * a protein instead of a translated scope, so the science still owns the codon
 * table and the choice. The rules this module adds, because they are product
 * rules rather than table arithmetic:
 * - the source is the active protein document, one translation of the active
 *   document, or pasted amino acids; whitespace is formatting and is dropped;
 * - a stop codon is allowed only as the last residue, and is encoded with the
 *   table's stop codon. A leading M is written ATG because the standard code
 *   has exactly one codon for methionine; a table that wrote something else is
 *   refused instead of trusted;
 * - the produced DNA is translated again and must return the same protein
 *   before a plan exists;
 * - the insert is exactly one core `insert` at the 5' end of the captured
 *   range, or at the caret. Nothing is replaced: replacing a selection is out
 *   of scope, and a caller that asks for it is refused by name (an out-of-frame
 *   selection is refused with the more specific code first).
 */
import type {
  InsertOperation,
  MoleculeDocument,
  MutationOperation,
  ScienceEngine,
  ScienceResult,
  ScienceSequenceInput,
  Span,
} from "@slapgene/core";
import {
  UNIFORM_CODON_USAGE,
  codonTableById,
  codonUsageGroups,
  createSlapGeneScienceEngine,
  documentCodonTable as scienceDocumentCodonTable,
  type CodonOptimisationOutput,
  type CodonUsageGroup,
  type CodonUsageOutput,
  type CodonUsageTableParameter,
  type SequenceOutput,
} from "@slapgene/science";
import { createPayloadFromProduct } from "../../shared/document-creation";
import type { CreateDocumentPayload } from "../../shared/ipc";
import type { SequenceContent } from "./document-content";

/**
 * The store surface this model needs to submit one edit. It is structural so the
 * model does not import the renderer store (and the unit tests stay headless);
 * the real `DocumentStore` satisfies it.
 */ export interface CodonEditDiagnostic {
  readonly severity: string;
  readonly code: string;
  readonly message: string;
}

export interface CodonEditWorkspace {
  /** The authority's current document, read before a plan may be applied. */
  document(documentId: string): MoleculeDocument;
  submitOperation(
    documentId: string,
    surfaceId: string,
    operation: MutationOperation,
  ): {
    readonly status: "accepted" | "rejected";
    readonly diagnostics: readonly CodonEditDiagnostic[];
  };
}

export interface CodonEditStore {
  activeDocumentId(): string | null;
  addressedSurfaceId(): string | null;
  currentWorkspace(): CodonEditWorkspace | null;
  refresh(force?: boolean): void;
  publishStatus(message: string | null): void;
}

export const CODON_FRAME_VALUES = [1, 2, 3] as const;
export type CodonFrame = (typeof CODON_FRAME_VALUES)[number];
export const DEFAULT_CODON_FRAME: CodonFrame = 1;

/** NCBI table 1, the standard code; the science's only shipped codon table. */
export const CODON_GENETIC_TABLE_ID = 1;
export const CODON_GENETIC_TABLE = codonTableById(CODON_GENETIC_TABLE_ID);
if (CODON_GENETIC_TABLE === undefined) {
  throw new Error("The science package does not expose NCBI codon table 1");
}
const GENETIC_TABLE = CODON_GENETIC_TABLE;
export const CODON_GENETIC_TABLE_LABEL = `${String(GENETIC_TABLE.id)} (${GENETIC_TABLE.name})`;

export interface CodonTrailingPositions {
  /** 1-based first trailing base in the document. */
  readonly first: number;
  /** 1-based last trailing base in the document. */
  readonly last: number;
}

export type CodonScopeSource = "document" | "selection";

/** The subsequence sent to the operations, with document coordinates. */
export interface CodonScope {
  readonly residues: string;
  readonly source: CodonScopeSource;
  /** 0-based inclusive start in the document. */
  readonly documentStart: number;
  /** 0-based exclusive end in the document. */
  readonly documentEnd: number;
  /** How many range spans the selection carried. */
  readonly selectionRanges: number;
}

/** The frame split of a scoped sequence. Positions are 0-based within the scope. */
export interface CodonFrameSplit {
  readonly frame: CodonFrame;
  /** Bases before the frame's first codon. */
  readonly leading: number;
  /** Whole codons only, starting at the frame's first base. */
  readonly coding: string;
  /** Bases after the last whole codon, reported rather than dropped. */
  readonly trailing: string;
  /** 0-based start of the trailing bases within the scoped sequence. */
  readonly trailingStart: number;
}

/**
 * The grouping and the empirical target table are science helpers, not
 * renderer arithmetic. These aliases keep the view model's public names stable.
 */
export type CodonGroup = CodonUsageGroup;

export interface CodonUsageRequest {
  /** The sequence content read; a whole `MoleculeDocument` satisfies it. */
  readonly document: SequenceContent | null;
  readonly selection: readonly Span[];
  readonly frame: CodonFrame;
  /** Captured by the dialog so a later selection change cannot re-scope it. */
  readonly scope?: CodonScope;
}

export interface CodonUsageSuccess {
  readonly ok: true;
  readonly scope: CodonScope;
  readonly frame: CodonFrame;
  readonly split: CodonFrameSplit;
  readonly groups: readonly CodonGroup[];
  /** Complete codons, including a terminal stop codon when one is present. */
  readonly codonCount: number;
  readonly cai: number;
  readonly tableName: string;
}

export interface CodonRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

export type CodonUsageOutcome =
  | CodonUsageSuccess
  | (CodonRefusal & { readonly scope: CodonScope | null });

export type CodonTarget = "uniform" | "document";

export interface CodonTargetDefinition {
  readonly id: CodonTarget;
  readonly label: string;
  readonly description: string;
}

export const CODON_TARGETS: readonly CodonTargetDefinition[] = [
  {
    id: "uniform",
    label: "Shipped uniform table",
    description:
      "The science's uniform fractions: every synonymous codon has equal weight, so the preferred codon is the first in standard-code order.",
  },
  {
    id: "document",
    label: "This document's own usage",
    description:
      "Observed codons from this scope, with the shipped uniform fractions for residues the scope does not contain.",
  },
];

export interface ChangedCodon {
  /** 1-based codon index in the scoped coding sequence. */
  readonly index: number;
  /** 1-based first base of the codon in the document. */
  readonly position: number;
  readonly from: string;
  readonly to: string;
  readonly aminoAcid: string;
}

export interface CodonOptimisationRequest {
  readonly document: MoleculeDocument | null;
  readonly selection: readonly Span[];
  readonly frame: CodonFrame;
  readonly target: CodonTarget;
  readonly scope?: CodonScope;
}

export interface CodonOptimisationPlan {
  readonly ok: true;
  /** The document the plan was computed against; apply refuses a different one. */
  readonly documentId: string;
  /** The plan's revision; any later revision makes the plan stale. */
  readonly documentRevision: number;
  readonly scope: CodonScope;
  readonly frame: CodonFrame;
  readonly split: CodonFrameSplit;
  readonly target: CodonTarget;
  readonly tableName: string;
  /** The amino-acid sequence the science translated from the scope. */
  readonly protein: string;
  readonly cai: number;
  readonly optimisedCoding: string;
  /** Leading bases, optimised codons and trailing bases: the one replace payload. */
  readonly residues: string;
  readonly replaceSpan: Span;
  readonly changed: readonly ChangedCodon[];
  /** True only after the science output re-translates to the same protein. */
  readonly invariant: true;
}

export type CodonOptimisationOutcome =
  | CodonOptimisationPlan
  | (CodonRefusal & { readonly scope: CodonScope | null });

export interface CodonApplyResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly message?: string;
}

/**
 * The usage result a dialog may present for its current frame. An outcome
 * computed for a previous frame is hidden rather than painted with the new
 * frame's label and trailing report.
 */
export function visibleCodonUsage(
  outcome: CodonUsageOutcome | null,
  frame: CodonFrame,
): CodonUsageSuccess | null {
  return outcome !== null && outcome.ok && outcome.frame === frame ? outcome : null;
}

/**
 * The optimisation plan a dialog may present for its current frame and target.
 * A plan computed for either previous control is hidden and cannot be applied.
 */
export function visibleCodonOptimisation(
  outcome: CodonOptimisationOutcome | null,
  frame: CodonFrame,
  target: CodonTarget,
): CodonOptimisationPlan | null {
  return outcome !== null && outcome.ok && outcome.frame === frame && outcome.target === target
    ? outcome
    : null;
}

/**
 * Choose the analysed scope. A single range selection wins; a caret-only or
 * empty selection falls back to the whole document. Several ranges stay
 * countable so the caller can refuse instead of folding disjoint regions.
 */
export function chooseCodonScope(
  document: Pick<MoleculeDocument, "residues">,
  selection: readonly Span[],
): CodonScope {
  const length = document.residues.length;
  const ranges = selection
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({
      start: Math.min(Math.max(span.start, 0), length),
      end: Math.min(Math.max(span.end, 0), length),
    }))
    .filter((range) => range.end > range.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);
  const first = ranges[0];
  if (first === undefined) {
    return {
      residues: document.residues,
      source: "document",
      documentStart: 0,
      documentEnd: length,
      selectionRanges: 0,
    };
  }
  return {
    residues: document.residues.slice(first.start, first.end),
    source: "selection",
    documentStart: first.start,
    documentEnd: first.end,
    selectionRanges: ranges.length,
  };
}

/** Human label for the analysed scope; coordinates are 1-based. */
export function describeCodonScope(scope: CodonScope): string {
  return scope.source === "selection"
    ? `selection ${String(scope.documentStart + 1)}–${String(scope.documentEnd)}`
    : "whole document";
}

/**
 * Split a scoped sequence into the frame's leading offset, its whole codons and
 * the trailing bases. The trailing bases are returned, never dropped.
 */
export function splitCodonFrame(residues: string, frame: CodonFrame): CodonFrameSplit {
  const normalized = residues.toUpperCase().replaceAll("U", "T");
  const leading = frame - 1;
  const afterLeading = normalized.slice(leading);
  const remainder = afterLeading.length % 3;
  const coding = remainder === 0 ? afterLeading : afterLeading.slice(0, -remainder);
  const trailing = remainder === 0 ? "" : afterLeading.slice(-remainder);
  return {
    frame,
    leading,
    coding,
    trailing,
    trailingStart: leading + coding.length,
  };
}

/** Map the split's in-scope trailing run onto 1-based document positions. */
export function codonTrailingPositions(
  scope: CodonScope,
  split: CodonFrameSplit,
): CodonTrailingPositions {
  const first = scope.documentStart + split.trailingStart + 1;
  return { first, last: first + split.trailing.length - 1 };
}

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function codonScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

function capabilityVersion(engine: ScienceEngine, operation: string): string {
  const capability = engine.capabilities().find((entry) => entry.operation === operation);
  if (capability === undefined) {
    throw new Error(`The science engine does not advertise ${operation}`);
  }
  return capability.version;
}

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): CodonRefusal {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

function dnaInput(
  document: Pick<MoleculeDocument, "topology" | "strandedness">,
  residues: string,
): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: document.topology,
    strandedness: document.strandedness,
    residues,
  };
}

/** A coding DNA sequence with no document behind it (the reverse direction). */
function codingInput(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "single",
    residues,
  };
}

/** The refusal both directions share when no document is open. */
function noDocumentRefusal(scope: CodonScope | null): CodonRefusal & {
  readonly scope: CodonScope | null;
} {
  return {
    ok: false,
    scope,
    code: "codon.no-document",
    message: "Open a DNA document before running the codon tool",
  };
}

function scopeRefusal(
  document: Pick<MoleculeDocument, "molecule">,
  scope: CodonScope | null,
  operation: "usage" | "optimisation",
): CodonRefusal | null {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code:
        operation === "usage"
          ? "science.codon-usage.unsupported-molecule"
          : "science.codon-optimisation.unsupported-molecule",
      message: `Codon ${operation} needs a DNA document; this document is ${document.molecule.toUpperCase()}`,
    };
  }
  if (scope !== null && scope.selectionRanges > 1) {
    return {
      ok: false,
      code: "codon.multi-range",
      message:
        `The selection has ${String(scope.selectionRanges)} ranges. Codon analysis needs one ` +
        "contiguous scope; select a single region, or clear the selection to use the whole " +
        "document, and run the command again.",
    };
  }
  return null;
}

/**
 * Run `codon-usage` for one document, scope and frame. The only guards added
 * here are the ones the operation cannot see: a document kind, a multi-range
 * selection and the frame split. CAI crosses unchanged from the operation.
 */
export async function computeCodonUsage(
  engine: ScienceEngine,
  request: CodonUsageRequest,
): Promise<CodonUsageOutcome> {
  const document = request.document;
  if (document === null) return noDocumentRefusal(null);
  const scope = request.scope ?? chooseCodonScope(document, request.selection);
  const refusal = scopeRefusal(document, scope, "usage");
  if (refusal !== null) return { ...refusal, scope };

  const split = splitCodonFrame(scope.residues, request.frame);
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "codon-usage-view",
    operation: "codon-usage",
    capabilityVersion: capabilityVersion(engine, "codon-usage"),
    parameters: { table: UNIFORM_CODON_USAGE },
    inputs: [dnaInput(document, split.coding)],
  });
  if (result.status !== "ok") {
    return { ...failureFrom(result), scope };
  }
  const output = result.outputs[0]?.value as unknown as CodonUsageOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      scope,
      code: "science.invalid-output",
      message: "The codon-usage operation returned no output",
    };
  }
  return {
    ok: true,
    scope,
    frame: request.frame,
    split,
    groups: codonUsageGroups(split.coding),
    codonCount: split.coding.length / 3,
    cai: output.cai,
    tableName: UNIFORM_CODON_USAGE.name,
  };
}

function tableFor(target: CodonTarget, groups: readonly CodonGroup[]): CodonUsageTableParameter {
  return target === "document" ? scienceDocumentCodonTable(groups) : UNIFORM_CODON_USAGE;
}

function changedCodons(
  original: string,
  optimised: string,
  protein: string,
  scope: CodonScope,
  leading: number,
): readonly ChangedCodon[] {
  const rows: ChangedCodon[] = [];
  const total = Math.min(original.length, optimised.length) / 3;
  for (let index = 0; index < total; index += 1) {
    const from = original.slice(index * 3, index * 3 + 3);
    const to = optimised.slice(index * 3, index * 3 + 3);
    if (from === to) continue;
    rows.push({
      index: index + 1,
      position: scope.documentStart + leading + index * 3 + 1,
      from,
      to,
      aminoAcid: protein[index] ?? "X",
    });
  }
  return rows;
}

async function translateSequence(
  engine: ScienceEngine,
  input: ScienceSequenceInput,
): Promise<{ readonly ok: true; readonly residues: string } | CodonRefusal> {
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "codon-translation",
    operation: "translation",
    capabilityVersion: capabilityVersion(engine, "translation"),
    parameters: { frame: 0, codonTable: CODON_GENETIC_TABLE_ID },
    inputs: [input],
  });
  if (result.status !== "ok") return failureFrom(result);
  const output = result.outputs[0]?.value as unknown as SequenceOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The translation operation returned no output",
    };
  }
  return { ok: true, residues: output.residues };
}

async function translate(
  engine: ScienceEngine,
  document: MoleculeDocument,
  residues: string,
): Promise<{ readonly ok: true; readonly residues: string } | CodonRefusal> {
  return translateSequence(engine, dnaInput(document, residues));
}

interface RecodedProtein {
  readonly residues: string;
  readonly cai: number;
}

/**
 * The one `codon-optimisation` call both directions use: a protein and a table
 * in, the preferred-codon DNA and the operation's CAI out. The choice rule is
 * the science's: the highest supplied fraction, ties to standard-code order, a
 * residue with no supplied codon refused by name.
 */
async function recodeProtein(
  engine: ScienceEngine,
  protein: string,
  table: CodonUsageTableParameter,
  requestId: string,
): Promise<({ readonly ok: true } & RecodedProtein) | CodonRefusal> {
  const result = await engine.run({
    schemaVersion: 1,
    requestId,
    operation: "codon-optimisation",
    capabilityVersion: capabilityVersion(engine, "codon-optimisation"),
    parameters: { table },
    inputs: [
      {
        kind: "sequence",
        molecule: "protein",
        topology: "linear",
        strandedness: "single",
        residues: protein,
      },
    ],
  });
  if (result.status !== "ok") {
    return failureFrom(result);
  }
  const output = result.outputs[0]?.value as unknown as CodonOptimisationOutput | undefined;
  if (output === undefined) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: "The codon-optimisation operation returned no output",
    };
  }
  return { ok: true, residues: output.residues, cai: output.cai };
}

/**
 * Translate the scoped codons with the science, recode the protein with
 * `codon-optimisation`, then translate the returned DNA again. The plan only
 * exists when that second translation equals the first, so the invariant is
 * asserted before any dialog can apply an edit.
 */
export async function computeCodonOptimisation(
  engine: ScienceEngine,
  request: CodonOptimisationRequest,
): Promise<CodonOptimisationOutcome> {
  const document = request.document;
  if (document === null) return noDocumentRefusal(null);
  const scope = request.scope ?? chooseCodonScope(document, request.selection);
  const refusal = scopeRefusal(document, scope, "optimisation");
  if (refusal !== null) return { ...refusal, scope };
  const split = splitCodonFrame(scope.residues, request.frame);

  const protein = await translate(engine, document, split.coding);
  if (!protein.ok) return { ...protein, scope };

  const groups = codonUsageGroups(split.coding);
  const table = tableFor(request.target, groups);
  const output = await recodeProtein(engine, protein.residues, table, "codon-optimisation-view");
  if (!output.ok) {
    return { ...output, scope };
  }

  const check = await translate(engine, document, output.residues);
  if (!check.ok) return { ...check, scope };
  const invariant = optimisationInvariantRefusal(protein.residues, check.residues, scope);
  if (invariant !== null) return invariant;

  const residues = optimisedResidues(scope, split, output.residues);
  if (residues.length !== scope.residues.length) {
    return {
      ok: false,
      scope,
      code: "codon.optimisation.length",
      message: "The codon-optimisation output changed the scoped length; no edit was made.",
    };
  }

  return {
    ok: true,
    documentId: document.documentId,
    documentRevision: document.revision,
    scope: scope,
    frame: request.frame,
    split,
    target: request.target,
    tableName: table.name,
    protein: protein.residues,
    cai: output.cai,
    optimisedCoding: output.residues,
    residues,
    replaceSpan: {
      kind: "range",
      start: scope.documentStart,
      end: scope.documentEnd,
    },
    changed: changedCodons(split.coding, output.residues, protein.residues, scope, split.leading),
    invariant: true,
  };
}

/** The refusal when the recoded DNA does not translate back to the protein. */
function optimisationInvariantRefusal(
  expected: string,
  returned: string,
  scope: CodonScope,
): CodonOptimisationOutcome | null {
  if (expected === returned) return null;
  return {
    ok: false,
    scope,
    code: "codon.optimisation.invariant",
    message:
      "The codon-optimisation output does not translate to the same amino-acid sequence " +
      `(${expected} expected, ${returned} returned); no edit was made.`,
  };
}

/** The scoped residues with the recoded coding sequence between its flanks. */
function optimisedResidues(scope: CodonScope, split: CodonFrameSplit, coding: string): string {
  if (scope.residues.length === 0) return "";
  return `${scope.residues.slice(0, split.leading)}${coding}${split.trailing}`;
}

function staleCodonPlan(): CodonApplyResult {
  return {
    ok: false,
    code: "codon.optimisation.stale",
    message:
      "The document changed after the optimisation was planned; no edit was made. " +
      "Run Optimise Codons again to recode the current sequence.",
  };
}

/**
 * Apply one plan as exactly one core `replace` over the captured range.
 *
 * The store is read twice, before and after a fresh translation of the scoped
 * codons: the plan must still belong to the active document, that document must
 * still be at the plan's revision with the same scoped residues, and the
 * science's translation of those residues must still equal the planned protein.
 * A refusal returns before a command exists, so a stale plan cannot overwrite a
 * document that changed after the dialog computed it.
 */
export async function applyCodonOptimisation(
  engine: ScienceEngine,
  store: CodonEditStore,
  plan: CodonOptimisationPlan,
): Promise<CodonApplyResult> {
  if (!plan.invariant) {
    return {
      ok: false,
      code: "codon.optimisation.invariant",
      message: "The amino-acid sequence was not proven invariant; no edit was made.",
    };
  }
  const prepared = prepareCodonApply(store, plan);
  if (!prepared.ok) return prepared.refusal;
  const { workspace, documentId, current, span } = prepared.context;

  const recheck = await translate(
    engine,
    current,
    splitCodonFrame(plan.scope.residues, plan.frame).coding,
  );
  const recheckRefusal = codonSequenceRefusal(
    recheck,
    plan.protein,
    "codon.optimisation.invariant",
    "The current scoped codons do not translate to the planned amino-acid sequence ",
  );
  if (recheckRefusal !== null) return recheckRefusal;

  const planRefusal = planResidueRefusal(plan, span);
  if (planRefusal !== null) return planRefusal;

  const payloadRecheck = await translate(engine, current, plan.optimisedCoding);
  const payloadRefusal = codonSequenceRefusal(
    payloadRecheck,
    plan.protein,
    "codon.optimisation.invariant",
    "The planned replacement does not translate to the planned amino-acid sequence ",
  );
  if (payloadRefusal !== null) return payloadRefusal;

  // Translation is asynchronous, so read the authority again before the edit:
  // a concurrent change must not slip between the recheck and the replace.
  const after = readCodonDocument(workspace, plan.documentId);
  if (afterIsStaleAfter(after, plan, span)) return staleCodonPlan();

  const surfaceId = codonSurfaceId(store, documentId);
  const result = workspace.submitOperation(documentId, surfaceId, {
    kind: "replace",
    span: plan.replaceSpan,
    residues: plan.residues,
  });
  store.refresh(true);
  if (result.status !== "accepted") return codonSubmitRefusal(result, "edit");
  const count = plan.changed.length;
  store.publishStatus(count === 1 ? "Optimised 1 codon" : `Optimised ${String(count)} codons`);
  return { ok: true };
}

/** The document state a codon apply has validated before it runs any translation. */
interface CodonApplyContext {
  readonly workspace: CodonEditWorkspace;
  readonly documentId: string;
  readonly current: MoleculeDocument;
  readonly span: Span;
}

type CodonApplyPreparation =
  | { readonly ok: true; readonly context: CodonApplyContext }
  | { readonly ok: false; readonly refusal: CodonApplyResult };

/** True when the plan's replacement span no longer matches the live document. */
function invalidCodonSpan(
  span: Span,
  plan: CodonOptimisationPlan,
  current: MoleculeDocument,
): boolean {
  return (
    span.kind !== "range" ||
    span.start < 0 ||
    span.end <= span.start ||
    span.end > current.residues.length ||
    current.residues.slice(span.start, span.end) !== plan.scope.residues
  );
}

/** Validate the store, plan and replacement span before any science call runs. */
function prepareCodonApply(
  store: CodonEditStore,
  plan: CodonOptimisationPlan,
): CodonApplyPreparation {
  const documentId = store.activeDocumentId();
  const workspace = store.currentWorkspace();
  if (documentId === null || workspace === null) {
    return {
      ok: false,
      refusal: {
        ok: false,
        code: "codon.no-document",
        message: "Open a DNA document before applying a codon optimisation",
      },
    };
  }
  if (documentId !== plan.documentId) return { ok: false, refusal: staleCodonPlan() };
  const current = readCodonDocument(workspace, plan.documentId);
  if (current === null) return { ok: false, refusal: staleCodonPlan() };
  if (current.documentId !== plan.documentId || current.revision !== plan.documentRevision) {
    return { ok: false, refusal: staleCodonPlan() };
  }
  const span = plan.replaceSpan;
  if (invalidCodonSpan(span, plan, current)) {
    return { ok: false, refusal: staleCodonPlan() };
  }
  return { ok: true, context: { workspace, documentId, current, span } };
}

/** Read the document, mapping a missing id to null instead of throwing. */
function readCodonDocument(
  workspace: CodonEditWorkspace,
  documentId: string,
): MoleculeDocument | null {
  try {
    return workspace.document(documentId);
  } catch {
    return null;
  }
}

/** True when the document changed between the plan and the pending edit. */
function afterIsStaleAfter(
  after: MoleculeDocument | null,
  plan: CodonOptimisationPlan,
  span: Span,
): boolean {
  return (
    after === null ||
    after.revision !== plan.documentRevision ||
    after.residues.slice(span.start, span.end) !== plan.scope.residues
  );
}

/** The surface id the edit is submitted under. */
function codonSurfaceId(store: CodonEditStore, documentId: string): string {
  return store.addressedSurfaceId() ?? `${documentId}::codon`;
}

/** The named refusal for an operation the authority did not accept. */
function codonSubmitRefusal(
  result: ReturnType<CodonEditWorkspace["submitOperation"]>,
  action: "edit" | "insert",
): CodonApplyResult {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "codon.apply-refused",
    message: diagnostic?.message ?? `The document authority refused the codon ${action}`,
  };
}

/** The refusal when a translation does not carry the expected protein. */
function codonSequenceRefusal(
  translated: Awaited<ReturnType<typeof translate>>,
  protein: string,
  invariantCode: string,
  sentence: string,
): CodonApplyResult | null {
  if (!translated.ok) {
    return { ok: false, code: translated.code, message: translated.message };
  }
  if (translated.residues === protein) return null;
  return {
    ok: false,
    code: invariantCode,
    message: `${sentence}(${protein} expected, ${translated.residues} returned); no edit was made.`,
  };
}

/** The refusal when the plan's replacement is not the recoded coding sequence. */
function planResidueRefusal(plan: CodonOptimisationPlan, span: Span): CodonApplyResult | null {
  if (plan.residues.length !== span.end - span.start) return staleCodonPlan();
  const expectedResidues =
    plan.scope.residues.slice(0, plan.split.leading) + plan.optimisedCoding + plan.split.trailing;
  if (plan.residues === expectedResidues) return null;
  return {
    ok: false,
    code: "codon.optimisation.invariant",
    message:
      "The planned replacement is not the optimised coding sequence with the original " +
      "leading and trailing bases; no edit was made.",
  };
}

/** Format the operation's CAI for display without changing its value. */
export function formatCai(cai: number): string {
  return cai.toFixed(4);
}

/**
 * Reverse translation: a protein in, the science's preferred-codon DNA out.
 *
 * The table is the science's shipped standard usage table, the same object the
 * optimisation dialog offers as "Shipped uniform table". A protein source has
 * no observed codons of its own, so no empirical table is offered here; the
 * `document` target already exists on the DNA-to-DNA optimisation path.
 */
export const REVERSE_TRANSLATE_TABLE: CodonUsageTableParameter = UNIFORM_CODON_USAGE;

export type ReverseTranslateSource = "protein-document" | "translation" | "pasted";
export type ReverseTranslateMode = "new-document" | "insert";
/** Replacement is out of scope; the mode exists so a caller can be refused by name. */
export type ReverseInsertRequestMode = "insert" | "replace";

export interface ReverseCodon {
  /** 1-based residue index in the protein. */
  readonly index: number;
  readonly residue: string;
  readonly codon: string;
  /** The table's weight for this codon; uniform synonyms sum to 1 per residue. */
  readonly frequency: number;
}

/** A caret insert span: the codon block lands between `start` and `end`. */
export interface ReverseInsertAnchor {
  readonly kind: "caret";
  readonly start: number;
  readonly end: number;
}

export interface ReverseInsertPlan {
  /** The document the plan was computed against; apply refuses a different one. */
  readonly documentId: string;
  /** The plan's revision; any later revision makes the plan stale. */
  readonly documentRevision: number;
  readonly anchor: ReverseInsertAnchor;
  readonly protein: string;
  /** The DNA the insert carries. */
  readonly residues: string;
  /** The one command apply submits. */
  readonly operation: InsertOperation;
  readonly codonCount: number;
}

export interface ReverseTranslationRequest {
  readonly document: MoleculeDocument | null;
  readonly selection: readonly Span[];
  readonly caret: number | null;
  readonly source: ReverseTranslateSource;
  /** Required for the translation source; the dialog lists the document's translations. */
  readonly translationId?: string | null;
  /** Pasted amino acids; whitespace is formatting and is dropped. */
  readonly pastedProtein?: string;
  readonly mode: ReverseTranslateMode;
  /** Only meaningful for the insert mode. */
  readonly insertMode?: ReverseInsertRequestMode;
}

export interface ReverseTranslationSuccess {
  readonly ok: true;
  readonly source: ReverseTranslateSource;
  readonly mode: ReverseTranslateMode;
  readonly protein: string;
  readonly tableName: string;
  /** The back-translated DNA, three bases per residue. */
  readonly residues: string;
  readonly dnaLength: number;
  readonly firstCodon: string;
  readonly lastCodon: string;
  /** The per-residue choice preview, in protein order. */
  readonly codons: readonly ReverseCodon[];
  /** The science's CAI for the chosen codons; no other promise is made. */
  readonly cai: number;
  /** Present only in insert mode. */
  readonly insert: ReverseInsertPlan | null;
}

export type ReverseTranslationOutcome =
  | ReverseTranslationSuccess
  | (CodonRefusal & {
      readonly source: ReverseTranslateSource;
      readonly mode: ReverseTranslateMode;
    });

/**
 * The plan a dialog may present for its current mode and source. An outcome
 * computed for either previous control is hidden rather than acted on.
 */
export function visibleReverseTranslation(
  outcome: ReverseTranslationOutcome | null,
  mode: ReverseTranslateMode,
  source: ReverseTranslateSource,
): ReverseTranslationSuccess | null {
  return outcome !== null && outcome.ok && outcome.mode === mode && outcome.source === source
    ? outcome
    : null;
}

/** The default new-document name, derived from the protein's document name. */
export function reverseTranslatedName(document: MoleculeDocument | null): string {
  const base = (document?.name ?? "").replace(/\.[^./\\]+$/u, "").trim();
  return base.length > 0 ? `${base} (reverse translated)` : "Reverse translated DNA";
}

/**
 * The create payload for a new DNA document. It reuses the shared science
 * product builder, so the name, molecule, topology and residues are assembled
 * exactly as the PCR and cloning products are; the creation node names the
 * operation that made the sequence.
 */
export function reverseCreatePayload(
  translation: ReverseTranslationSuccess,
  name: string,
): CreateDocumentPayload {
  return {
    ...createPayloadFromProduct({
      product: translation.residues,
      name,
      topology: "linear",
    }),
    creation: {
      label: "Reverse Translate",
      parameters: {
        operation: "reverse-translation",
        source: translation.source,
        table: translation.tableName,
        proteinLength: translation.protein.length,
        codonCount: translation.codons.length,
      },
    },
  };
}

export interface ReverseInsertAnchorRequest {
  readonly document: MoleculeDocument | null;
  readonly selection: readonly Span[];
  readonly caret: number | null;
  /** Defaults to insert; replacement is refused. */
  readonly mode?: ReverseInsertRequestMode;
}

export type ReverseInsertAnchorOutcome =
  | {
      readonly ok: true;
      readonly anchor: ReverseInsertAnchor;
      /** Bases the captured single range covers, for the in-frame check. */
      readonly selectedLength: number;
    }
  | CodonRefusal;

/**
 * Resolve the one place an insert can land. A single range is anchored at its
 * 5' end so the codons land before the selected region and nothing is
 * replaced; a caret with no range is the anchor itself. Several ranges are
 * refused instead of folded. Replacement is out of scope: the frame check runs
 * first so an out-of-frame selection is named precisely, then the replacement
 * request is refused as unsupported.
 */
export function reverseInsertAnchor(
  request: ReverseInsertAnchorRequest,
): ReverseInsertAnchorOutcome {
  if (request.document === null) {
    return {
      ok: false,
      code: "codon.no-document",
      message: "Open a DNA document before inserting codons into it",
    };
  }
  const document = request.document;
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "codon.reverse.not-dna",
      message: `Codon insertion needs a DNA document; this document is ${document.molecule.toUpperCase()}`,
    };
  }
  const length = document.residues.length;
  const ranges = request.selection
    .filter((span) => span.kind === "range" && span.end > span.start)
    .map((span) => ({
      start: Math.min(Math.max(span.start, 0), length),
      end: Math.min(Math.max(span.end, 0), length),
    }))
    .filter((range) => range.end > range.start);
  if (ranges.length > 1) {
    return {
      ok: false,
      code: "codon.reverse.multi-range",
      message:
        `The selection has ${String(ranges.length)} ranges. Codon insertion needs one anchor; ` +
        "select a single region or place the caret, and run the command again.",
    };
  }
  const range = ranges[0];
  const selectedLength = range === undefined ? 0 : range.end - range.start;
  if (range === undefined && request.caret === null) {
    return {
      ok: false,
      code: "codon.reverse.no-anchor",
      message:
        "Place the caret where the codons should land, or select a single range, before inserting",
    };
  }
  if (request.mode === "replace") {
    if (selectedLength % 3 !== 0) {
      return {
        ok: false,
        code: "codon.reverse.not-in-frame",
        message:
          `The selection is ${String(selectedLength)} bases, which is not a multiple of three; ` +
          "an in-frame replacement needs whole codons",
      };
    }
    return {
      ok: false,
      code: "codon.reverse.replace-unsupported",
      message:
        "Replacing a selection is not part of this tool; the codons are inserted before the " +
        "selection and nothing is removed",
    };
  }
  const position = range === undefined ? (request.caret as number) : range.start;
  const start = Math.min(Math.max(position, 0), length);
  return { ok: true, anchor: { kind: "caret", start, end: start }, selectedLength };
}

/** Drop formatting whitespace and read amino acids as uppercase. */
export function normaliseProtein(text: string): string {
  return text.replace(/\s+/gu, "").toUpperCase();
}

function emptyProtein(message: string): CodonRefusal {
  return { ok: false, code: "codon.reverse.empty-protein", message };
}

function internalStopPositions(protein: string): readonly number[] {
  const positions: number[] = [];
  for (let index = 0; index < protein.length; index += 1) {
    if (protein[index] === "*" && index !== protein.length - 1) {
      positions.push(index + 1);
    }
  }
  return positions;
}

type ReverseProteinSource = { readonly ok: true; readonly protein: string } | CodonRefusal;

function resolveReverseProtein(request: ReverseTranslationRequest): ReverseProteinSource {
  if (request.source === "pasted") return pastedProteinSource(request);
  const document = request.document;
  if (document === null) {
    return {
      ok: false,
      code: "codon.no-document",
      message: "Open a document before reverse translating its protein",
    };
  }
  if (request.source === "protein-document") return proteinDocumentSource(document);
  return translationProteinSource(document, request.translationId ?? null);
}

/** The pasted protein, normalised, or the named empty refusal. */
function pastedProteinSource(request: ReverseTranslationRequest): ReverseProteinSource {
  const protein = normaliseProtein(request.pastedProtein ?? "");
  return protein.length === 0
    ? emptyProtein("Enter an amino-acid sequence to reverse translate")
    : { ok: true, protein };
}

/** The whole protein document's residues, or the named refusals for it. */
function proteinDocumentSource(document: MoleculeDocument): ReverseProteinSource {
  if (document.molecule !== "protein") {
    return {
      ok: false,
      code: "codon.reverse.not-protein",
      message: `Reverse translation from a document needs a protein document; this document is ${document.molecule.toUpperCase()}`,
    };
  }
  const protein = normaliseProtein(document.residues);
  return protein.length === 0
    ? emptyProtein("The active protein document has no residues to reverse translate")
    : { ok: true, protein };
}

/** One chosen translation's residues, or the named refusals for it. */
function translationProteinSource(
  document: MoleculeDocument,
  translationId: string | null,
): ReverseProteinSource {
  if (translationId === null) {
    return {
      ok: false,
      code: "codon.reverse.no-translation",
      message:
        document.translations.length === 0
          ? "The active document has no translations; choose another source"
          : "Choose which translation of the active document to reverse translate",
    };
  }
  const translation = document.translations.find((entry) => entry.id === translationId);
  if (translation === undefined) {
    return {
      ok: false,
      code: "codon.reverse.unknown-translation",
      message: `The active document has no translation ${JSON.stringify(translationId)}`,
    };
  }
  const protein = normaliseProtein(translation.residues);
  return protein.length === 0
    ? emptyProtein(
        `The translation ${JSON.stringify(translationId)} has no residues to reverse translate`,
      )
    : { ok: true, protein };
}

function reverseCodons(protein: string, residues: string): readonly ReverseCodon[] {
  const rows: ReverseCodon[] = [];
  for (let index = 0; index < protein.length; index += 1) {
    const codon = residues.slice(index * 3, index * 3 + 3);
    rows.push({
      index: index + 1,
      residue: protein[index] ?? "",
      codon,
      frequency: REVERSE_TRANSLATE_TABLE.fractions[codon] ?? 0,
    });
  }
  return rows;
}

/**
 * Reverse translate one protein source with the shipped table.
 *
 * The science chooses every codon; this function only resolves the source,
 * refuses input the science cannot encode (an internal stop, an empty
 * protein), checks the science's start and stop against the standard code, and
 * proves the result by translating it back. Nothing is written: the outcome is
 * a create payload's input or one insert plan.
 */
export async function computeReverseTranslation(
  engine: ScienceEngine,
  request: ReverseTranslationRequest,
): Promise<ReverseTranslationOutcome> {
  const { source, mode } = request;
  const refusal = (code: string, message: string): ReverseTranslationOutcome => ({
    ok: false,
    code,
    message,
    source,
    mode,
  });

  const resolved = resolveReverseProtein(request);
  if (!resolved.ok) {
    return { ...resolved, source, mode };
  }
  const protein = resolved.protein;
  const stops = internalStopPositions(protein);
  if (stops.length > 0) {
    return refusal(
      "codon.reverse.internal-stop",
      `The protein has a stop codon (*) at ${stops.length === 1 ? "position" : "positions"} ` +
        `${stops.join(", ")}. Only a terminal * can be encoded; a stop inside the sequence ` +
        "would truncate the product.",
    );
  }

  const recoded = await recodeProtein(
    engine,
    protein,
    REVERSE_TRANSLATE_TABLE,
    "codon-reverse-translation",
  );
  if (!recoded.ok) {
    return { ...recoded, source, mode };
  }
  const residues = recoded.residues;
  const proof = recodedSequenceRefusal(protein, residues, refusal);
  if (proof !== null) return proof;

  const check = await translateSequence(engine, codingInput(residues));
  if (!check.ok) {
    return { ...check, source, mode };
  }
  if (check.residues !== protein) {
    return refusal(
      "codon.reverse.invariant",
      `The reverse-translated DNA does not translate to the same amino-acid sequence ` +
        `(${protein} expected, ${check.residues} returned); no document or edit was made.`,
    );
  }

  let insert: ReverseInsertPlan | null = null;
  if (mode === "insert") {
    const planned = reverseInsertPlan(request, protein, residues, refusal);
    if (!planned.ok) return planned.refusal;
    insert = planned.insert;
  }

  return {
    ok: true,
    source,
    mode,
    protein,
    tableName: REVERSE_TRANSLATE_TABLE.name,
    residues,
    dnaLength: residues.length,
    firstCodon: residues.slice(0, 3),
    lastCodon: residues.slice(-3),
    codons: reverseCodons(protein, residues),
    cai: recoded.cai,
    insert,
  };
}

/** The start-codon, length and terminal-stop proofs of a recoded sequence. */
function recodedSequenceRefusal(
  protein: string,
  residues: string,
  fail: (code: string, message: string) => ReverseTranslationOutcome,
): ReverseTranslationOutcome | null {
  if (residues.length !== protein.length * 3) {
    return fail(
      "codon.reverse.length",
      `The operation returned ${String(residues.length)} bases for ${String(protein.length)} ` +
        "residues; three bases per residue are required",
    );
  }
  if (protein.startsWith("M") && !residues.startsWith("ATG")) {
    return fail(
      "codon.reverse.start-codon",
      `The standard code has one codon for methionine, ATG, but the table wrote ` +
        `${JSON.stringify(residues.slice(0, 3))} for the leading M`,
    );
  }
  if (protein.endsWith("*") && GENETIC_TABLE.codons[residues.slice(-3)] !== "*") {
    return fail(
      "codon.reverse.terminal-stop",
      `The protein ends in a stop codon, but the table wrote ` +
        `${JSON.stringify(residues.slice(-3))}, which is not a stop`,
    );
  }
  return null;
}

type ReverseInsertPlanResult =
  | { readonly ok: true; readonly insert: ReverseInsertPlan }
  | { readonly ok: false; readonly refusal: ReverseTranslationOutcome };

/** The insert plan for the current selection, or the anchor's own refusal. */
function reverseInsertPlan(
  request: ReverseTranslationRequest,
  protein: string,
  residues: string,
  fail: (code: string, message: string) => ReverseTranslationOutcome,
): ReverseInsertPlanResult {
  const anchored = reverseInsertAnchor({
    document: request.document,
    selection: request.selection,
    caret: request.caret,
    ...(request.insertMode === undefined ? {} : { mode: request.insertMode }),
  });
  if (!anchored.ok) return { ok: false, refusal: fail(anchored.code, anchored.message) };
  const document = request.document as MoleculeDocument;
  return {
    ok: true,
    insert: {
      documentId: document.documentId,
      documentRevision: document.revision,
      anchor: anchored.anchor,
      protein,
      residues,
      operation: { kind: "insert", at: anchored.anchor, residues },
      codonCount: protein.length,
    },
  };
}

function staleReverseInsert(): CodonApplyResult {
  return {
    ok: false,
    code: "codon.reverse.stale",
    message:
      "The document changed after the codons were planned; no edit was made. " +
      "Run Reverse Translate again to insert into the current sequence.",
  };
}

/**
 * Apply one insert plan as exactly one core `insert`, so it is one revision,
 * one History node and one undo. The document is read before and after a fresh
 * translation of the planned DNA: a moved revision, a different document, an
 * out-of-range anchor or a DNA block that no longer translates to the planned
 * protein all refuse before a command exists.
 */
export async function applyReverseInsert(
  engine: ScienceEngine,
  store: CodonEditStore,
  plan: ReverseInsertPlan,
): Promise<CodonApplyResult> {
  const prepared = prepareReverseApply(store, plan);
  if (!prepared.ok) return prepared.refusal;
  const { workspace, documentId } = prepared.context;

  const check = await translateSequence(engine, codingInput(plan.residues));
  const checkRefusal = codonSequenceRefusal(
    check,
    plan.protein,
    "codon.reverse.invariant",
    "The planned codons do not translate to the planned amino-acid sequence ",
  );
  if (checkRefusal !== null) return checkRefusal;

  // Translation is asynchronous, so read the authority again before the edit.
  const after = readCodonDocument(workspace, plan.documentId);
  if (after === null || after.revision !== plan.documentRevision) {
    return staleReverseInsert();
  }
  const surfaceId = codonSurfaceId(store, documentId);
  const result = workspace.submitOperation(documentId, surfaceId, plan.operation);
  store.refresh(true);
  if (result.status !== "accepted") return codonSubmitRefusal(result, "insert");
  const codonWord = plan.codonCount === 1 ? "codon" : "codons";
  store.publishStatus(
    `Inserted ${String(plan.codonCount)} ${codonWord} (${String(plan.residues.length)} bp)`,
  );
  return { ok: true };
}

/** The store and document a reverse insert has validated before any translation. */
type ReverseApplyPreparation =
  | {
      readonly ok: true;
      readonly context: {
        readonly workspace: CodonEditWorkspace;
        readonly documentId: string;
      };
    }
  | { readonly ok: false; readonly refusal: CodonApplyResult };

/** Validate the store, plan, document and anchor before any science call runs. */
function prepareReverseApply(
  store: CodonEditStore,
  plan: ReverseInsertPlan,
): ReverseApplyPreparation {
  const documentId = store.activeDocumentId();
  const workspace = store.currentWorkspace();
  if (documentId === null || workspace === null) {
    return {
      ok: false,
      refusal: {
        ok: false,
        code: "codon.no-document",
        message: "Open a DNA document before inserting codons",
      },
    };
  }
  if (documentId !== plan.documentId) {
    return { ok: false, refusal: staleReverseInsert() };
  }
  const current = readCodonDocument(workspace, plan.documentId);
  if (current === null) return { ok: false, refusal: staleReverseInsert() };
  if (current.documentId !== plan.documentId || current.revision !== plan.documentRevision) {
    return { ok: false, refusal: staleReverseInsert() };
  }
  const documentRefusal = reverseDocumentRefusal(current, plan);
  if (documentRefusal !== null) return { ok: false, refusal: documentRefusal };
  return { ok: true, context: { workspace, documentId } };
}

/** The molecule, anchor and payload checks the live document must still pass. */
function reverseDocumentRefusal(
  current: MoleculeDocument,
  plan: ReverseInsertPlan,
): CodonApplyResult | null {
  if (current.molecule !== "dna") {
    return {
      ok: false,
      code: "codon.reverse.not-dna",
      message: `Codon insertion needs a DNA document; this document is ${current.molecule.toUpperCase()}`,
    };
  }
  const { at } = plan.operation;
  if (
    at.kind !== "caret" ||
    at.start !== at.end ||
    at.start < 0 ||
    at.start > current.residues.length
  ) {
    return staleReverseInsert();
  }
  if (plan.operation.residues === plan.residues) return null;
  return {
    ok: false,
    code: "codon.reverse.invariant",
    message: "The planned insert does not carry the reverse-translated DNA; no edit was made.",
  };
}

/** Format a synonymous fraction as a percentage for the usage table. */
export function formatCodonFraction(frequency: number): string {
  return `${(frequency * 100).toFixed(1)}%`;
}
