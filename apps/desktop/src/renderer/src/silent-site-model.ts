/**
 * Silent restriction-site view model for the desktop renderer.
 *
 * The science lives in `@slapgene/science`: this module never searches for a
 * recognition site, never chooses a codon and never translates a sequence. It
 * resolves the coding region, sends one `silent-site-edit` request, and turns the
 * operation's validated candidates into the rows the dialog presents. The
 * protein the dialog shows is the operation's own translation, and apply submits
 * exactly one core `replace` of the region, so the edit is one revision, one
 * History node and one undo.
 *
 * Scope and control rules the UI owns:
 * - the region is one contiguous range selection, or the whole document when the
 *   selection is empty or a caret. Several ranges are refused instead of folded,
 *   the same rule the codon tools apply;
 * - the frame is 1, 2 or 3 and crosses to the science as `frameStart` 0, 1 or 2.
 *   Frame 1 means the region's first base is its first codon base; the operation
 *   refuses a region whose coding bases are not whole codons;
 * - the enzyme field accepts a shipped catalog name or an explicit IUPAC
 *   recognition sequence, exactly as the operation does. The datalist offers the
 *   full catalog; nothing is validated here beyond a non-empty value, because the
 *   operation owns the unknown-enzyme refusal;
 * - candidate previews mark only the bases the operation changed, and the change
 *   rows read the codon and residue the operation reported. No arithmetic on the
 *   site, the codons or the protein happens in this module;
 * - apply re-reads the authority before and after a fresh translation of both the
 *   current region and the chosen candidate: a moved revision, a different
 *   document, a changed length or a candidate that does not translate back to the
 *   planned protein all refuse before a command exists. A candidate equal to the
 *   current region is a no-op and is refused by name rather than submitted.
 */
import type {
  MoleculeDocument,
  MutationOperation,
  ScienceEngine,
  ScienceResult,
  ScienceSequenceInput,
  Span,
} from "@slapgene/core";
import {
  fullEnzymeDefinitions,
  type SilentSiteCandidate,
  type SilentSiteChange,
  type SilentSiteEditOutput,
  type SilentSiteEnzyme,
  type SilentSiteMode,
  type SilentSiteOccurrence,
  type SilentSiteEditParameters,
  type SequenceOutput,
} from "@slapgene/science";

import {
  chooseCodonScope,
  codonScienceEngine,
  type CodonApplyResult,
  type CodonEditStore,
  type CodonEditWorkspace,
  type CodonFrame,
  type CodonRefusal,
  type CodonScope,
} from "./codon-model";

/** NCBI table 1, the code the silent-site search translates with. */
export const SILENT_SITE_GENETIC_TABLE_ID = 1;
/** Substitutions the dialog offers; the science accepts 1-4. */
export const SILENT_SITE_MAX_CHANGES_CHOICES = [1, 2, 3, 4] as const;
export const SILENT_SITE_DEFAULT_MAX_CHANGES = 2;
/** Bases of context shown on each side of the first changed base. */
export const SILENT_SITE_CONTEXT_BASES = 6;
/** Candidate rows the dialog renders; the operation itself is not capped. */
export const SILENT_SITE_ROW_LIMIT = 50;

export interface SilentSiteModeDefinition {
  readonly id: SilentSiteMode;
  readonly label: string;
  readonly description: string;
}

export const SILENT_SITE_MODES: readonly SilentSiteModeDefinition[] = [
  {
    id: "create",
    label: "Add a site",
    description:
      "Find synonymous codon substitutions that create at least one new recognition site.",
  },
  {
    id: "destroy",
    label: "Remove a site",
    description: "Find synonymous codon substitutions that remove every occurrence of the site.",
  },
];

/** Every shipped enzyme name, offered by the dialog's datalist. */
export const SILENT_SITE_ENZYME_NAMES: readonly string[] = fullEnzymeDefinitions().map(
  (enzyme) => enzyme.name,
);

export const SILENT_SITE_DEFAULT_ENZYME = "BamHI";

/** One labeled segment of a candidate preview; `changed` marks a substitution. */
export interface SilentSitePreviewSegment {
  readonly text: string;
  readonly changed: boolean;
}

/** One substituted base, with the codon and residue the operation reported. */
export interface SilentSiteChangeView {
  /** 1-based position in the document. */
  readonly position: number;
  readonly from: string;
  readonly to: string;
  /** The codon after the candidate's changes. */
  readonly codon: string;
  /** The codon before the candidate's changes. */
  readonly originalCodon: string;
  /** The residue both codons encode, from the operation's protein. */
  readonly aminoAcid: string;
}

export interface SilentSiteCandidateView {
  /** 1-based candidate index, in the operation's deterministic order. */
  readonly index: number;
  readonly changeCount: number;
  readonly changes: readonly SilentSiteChangeView[];
  /** The candidate's replacement for the region. */
  readonly residues: string;
  readonly createdSites: readonly SilentSiteOccurrence[];
  readonly removedSites: readonly SilentSiteOccurrence[];
  /** A short window of the replacement with the changed bases marked. */
  readonly preview: readonly SilentSitePreviewSegment[];
}

export interface SilentSiteRequest {
  readonly document: MoleculeDocument | null;
  readonly selection: readonly Span[];
  readonly mode: SilentSiteMode;
  readonly enzyme: string;
  readonly frame: CodonFrame;
  readonly maxChanges: number;
  /** Captured by the dialog so a later selection change cannot re-scope it. */
  readonly scope?: CodonScope;
}

export interface SilentSitePlan {
  readonly ok: true;
  /** The document the plan was computed against; apply refuses a different one. */
  readonly documentId: string;
  /** The plan's revision; any later revision makes the plan stale. */
  readonly documentRevision: number;
  readonly scope: CodonScope;
  readonly frame: CodonFrame;
  readonly mode: SilentSiteMode;
  readonly enzyme: SilentSiteEnzyme & { readonly requested: string };
  readonly maxChanges: number;
  /** The region's translation, published by the operation. */
  readonly protein: string;
  readonly candidates: readonly SilentSiteCandidateView[];
  /** True when the dialog shows fewer candidates than the operation returned. */
  readonly truncated: boolean;
  readonly totalCandidates: number;
  readonly replaceSpan: Span;
}

export type SilentSiteOutcome =
  | SilentSitePlan
  | (CodonRefusal & { readonly scope: CodonScope | null });

/** The plan a dialog may present for its current controls. */
export function visibleSilentSite(
  outcome: SilentSiteOutcome | null,
  mode: SilentSiteMode,
  enzyme: string,
  frame: CodonFrame,
): SilentSitePlan | null {
  return outcome !== null &&
    outcome.ok &&
    outcome.mode === mode &&
    outcome.enzyme.requested === enzyme.trim().toUpperCase() &&
    outcome.frame === frame
    ? outcome
    : null;
}

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function silentSiteScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = codonScienceEngine();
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

function dnaInput(document: MoleculeDocument, residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: document.topology,
    strandedness: document.strandedness,
    residues,
  };
}

function scopeRefusal(
  document: MoleculeDocument | null,
  scope: CodonScope | null,
): CodonRefusal | null {
  if (document === null) {
    return {
      ok: false,
      code: "silent-site.no-document",
      message: "Open a DNA document before designing a silent site edit",
    };
  }
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "silent-site.not-dna",
      message: `Silent site editing needs a DNA document; this document is ${document.molecule.toUpperCase()}`,
    };
  }
  if (scope !== null && scope.selectionRanges > 1) {
    return {
      ok: false,
      code: "silent-site.multi-range",
      message:
        `The selection has ${String(scope.selectionRanges)} ranges. Silent site editing needs one ` +
        "contiguous coding region; select a single region, or clear the selection to use the " +
        "whole document, and run the command again.",
    };
  }
  return null;
}

function previewOf(
  candidate: SilentSiteCandidate,
  regionStart: number,
): readonly SilentSitePreviewSegment[] {
  const first = candidate.changes[0];
  if (first === undefined) {
    return [];
  }
  const relative = first.position - regionStart;
  const start = Math.max(0, relative - SILENT_SITE_CONTEXT_BASES);
  const end = Math.min(candidate.residues.length, relative + 1 + SILENT_SITE_CONTEXT_BASES);
  const changed = new Set(
    candidate.changes
      .map((change) => change.position - regionStart)
      .filter((offset) => offset >= start && offset < end),
  );
  const segments: SilentSitePreviewSegment[] = [];
  let cursor = start;
  while (cursor < end) {
    const isChanged = changed.has(cursor);
    let next = cursor + 1;
    while (next < end && changed.has(next) === isChanged) {
      next += 1;
    }
    segments.push({ text: candidate.residues.slice(cursor, next), changed: isChanged });
    cursor = next;
  }
  return segments;
}

function changeViews(
  changes: readonly SilentSiteChange[],
  candidate: SilentSiteCandidate,
  region: CodonScope,
  frameStart: number,
  protein: string,
): readonly SilentSiteChangeView[] {
  const rows: SilentSiteChangeView[] = [];
  const seen = new Set<string>();
  for (const change of changes) {
    const relative = change.position - region.documentStart;
    const codonIndex = Math.floor((relative - frameStart) / 3);
    const codonOffset = frameStart + codonIndex * 3;
    const originalCodon = region.residues.slice(codonOffset, codonOffset + 3);
    const codon = candidate.residues.slice(codonOffset, codonOffset + 3);
    const key = `${String(change.position)}:${change.to}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    rows.push({
      position: change.position + 1,
      from: change.from,
      to: change.to,
      codon,
      originalCodon,
      aminoAcid: protein.charAt(codonIndex),
    });
  }
  return rows;
}

function candidateView(
  candidate: SilentSiteCandidate,
  index: number,
  region: CodonScope,
  frameStart: number,
  protein: string,
): SilentSiteCandidateView {
  return {
    index: index + 1,
    changeCount: candidate.changes.length,
    changes: changeViews(candidate.changes, candidate, region, frameStart, protein),
    residues: candidate.residues,
    createdSites: candidate.createdSites,
    removedSites: candidate.removedSites,
    preview: previewOf(candidate, region.documentStart),
  };
}

async function translateRegion(
  engine: ScienceEngine,
  document: MoleculeDocument,
  residues: string,
  frameStart: number,
): Promise<{ readonly ok: true; readonly residues: string } | CodonRefusal> {
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "silent-site-translation",
    operation: "translation",
    capabilityVersion: capabilityVersion(engine, "translation"),
    parameters: { frame: frameStart, codonTable: SILENT_SITE_GENETIC_TABLE_ID },
    inputs: [dnaInput(document, residues)],
  });
  if (result.status !== "ok") {
    return failureFrom(result);
  }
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

/** The refusal for an empty enzyme field, or null when one was entered. */
function noEnzymeRefusal(scope: CodonScope, enzyme: string): SilentSiteOutcome | null {
  if (enzyme.length > 0) return null;
  return {
    ok: false,
    scope,
    code: "silent-site.no-enzyme",
    message: "Enter a restriction enzyme name or an IUPAC recognition sequence before searching",
  };
}

/**
 * The refusal when the operation's protein or a candidate's length disagrees
 * with the region, or null when every published answer holds.
 */
function candidatesInvariantRefusal(
  translatedResidues: string,
  output: SilentSiteEditOutput,
  scope: CodonScope,
): SilentSiteOutcome | null {
  if (translatedResidues !== output.protein) {
    return {
      ok: false,
      scope,
      code: "silent-site.invariant",
      message:
        "The region does not translate to the protein the silent-site operation published " +
        `(${translatedResidues} translated, ${output.protein} published); no candidate was presented.`,
    };
  }
  const wrongLength = output.candidates.find(
    (candidate) => candidate.residues.length !== scope.residues.length,
  );
  if (wrongLength === undefined) return null;
  return {
    ok: false,
    scope,
    code: "silent-site.length-change",
    message:
      "A candidate does not keep the region's length, so it would move every downstream " +
      "coordinate; no candidate was presented.",
  };
}

/** The scope the request asks for: its own, or the document's default scope. */
function requestedScope(request: SilentSiteRequest): CodonScope | null {
  if (request.document === null) return null;
  return request.scope ?? chooseCodonScope(request.document, request.selection);
}

/**
 * Run one `silent-site-edit` request for the document, region and controls.
 *
 * The operation's protein is confirmed by translating the region again through
 * the same table; a mismatch refuses instead of presenting an edit, and every
 * candidate is checked to be a region-length replacement. The candidates'
 * ordering is the operation's; this function only builds the rows.
 */
export async function computeSilentSites(
  engine: ScienceEngine,
  request: SilentSiteRequest,
): Promise<SilentSiteOutcome> {
  const scope = requestedScope(request);
  const refusal = scopeRefusal(request.document, scope);
  if (refusal !== null) {
    return { ...refusal, scope };
  }
  const document = request.document as MoleculeDocument;
  const activeScope = scope as CodonScope;
  const enzyme = request.enzyme.trim();
  const noEnzyme = noEnzymeRefusal(activeScope, enzyme);
  if (noEnzyme !== null) return noEnzyme;

  const parameters: SilentSiteEditParameters = {
    start: activeScope.documentStart,
    end: activeScope.documentEnd,
    frameStart: (request.frame - 1) as 0 | 1 | 2,
    enzyme,
    mode: request.mode,
    maxChanges: request.maxChanges,
    codonTable: SILENT_SITE_GENETIC_TABLE_ID,
  };
  const result = await engine.run({
    schemaVersion: 1,
    requestId: "silent-site-view",
    operation: "silent-site-edit",
    capabilityVersion: capabilityVersion(engine, "silent-site-edit"),
    parameters: parameters,
    inputs: [dnaInput(document, document.residues)],
  });
  if (result.status !== "ok") {
    return { ...failureFrom(result), scope: activeScope };
  }
  const output = result.outputs[0]?.value as unknown as SilentSiteEditOutput | undefined;
  if (output === undefined || output.candidates.length === 0) {
    return {
      ok: false,
      scope: activeScope,
      code: "science.invalid-output",
      message: "The silent-site operation returned no candidate",
    };
  }

  const frameStart = request.frame - 1;
  const translated = await translateRegion(engine, document, activeScope.residues, frameStart);
  if (!translated.ok) {
    return { ...translated, scope: activeScope };
  }
  const invariant = candidatesInvariantRefusal(translated.residues, output, activeScope);
  if (invariant !== null) return invariant;

  const views = output.candidates.map((candidate, index) =>
    candidateView(candidate, index, activeScope, frameStart, output.protein),
  );
  return {
    ok: true,
    documentId: document.documentId,
    documentRevision: document.revision,
    scope: activeScope,
    frame: request.frame,
    mode: request.mode,
    enzyme: {
      ...output.enzyme,
      requested: enzyme.toUpperCase(),
    },
    maxChanges: request.maxChanges,
    protein: output.protein,
    candidates: views.slice(0, SILENT_SITE_ROW_LIMIT),
    truncated: views.length > SILENT_SITE_ROW_LIMIT,
    totalCandidates: views.length,
    replaceSpan: {
      kind: "range",
      start: activeScope.documentStart,
      end: activeScope.documentEnd,
    },
  };
}

/** The status line one applied candidate publishes. */
export function silentSiteStatus(plan: SilentSitePlan, candidate: SilentSiteCandidateView): string {
  const bases =
    candidate.changeCount === 1
      ? "1 base changed"
      : `${String(candidate.changeCount)} bases changed`;
  if (plan.mode === "create") {
    const sites = candidate.createdSites.length;
    return `Created ${String(sites)} ${plan.enzyme.name} site${sites === 1 ? "" : "s"} (${bases})`;
  }
  const sites = candidate.removedSites.length;
  return `Removed ${String(sites)} ${plan.enzyme.name} site${sites === 1 ? "" : "s"} (${bases})`;
}

function stalePlan(): CodonApplyResult {
  return {
    ok: false,
    code: "silent-site.stale",
    message:
      "The document changed after the silent-site search; no edit was made. " +
      "Run the search again on the current sequence.",
  };
}

/** The document state an apply has validated before it runs any translation. */
interface ApplyContext {
  readonly workspace: CodonEditWorkspace;
  readonly documentId: string;
  readonly current: MoleculeDocument;
  readonly span: Span;
  readonly frameStart: number;
}

type ApplyPreparation =
  | { readonly ok: true; readonly context: ApplyContext }
  | { readonly ok: false; readonly refusal: CodonApplyResult };

/** True when the candidate does not replace the region with the same bases. */
function invalidReplacement(span: Span, candidate: SilentSiteCandidateView): boolean {
  return (
    span.kind !== "range" ||
    span.start < 0 ||
    span.end <= span.start ||
    candidate.residues.length !== span.end - span.start
  );
}

/** True when the document is no longer the one the plan was computed against. */
function currentIsStale(current: MoleculeDocument, plan: SilentSitePlan, span: Span): boolean {
  return (
    current.documentId !== plan.documentId ||
    current.revision !== plan.documentRevision ||
    current.residues.slice(span.start, span.end) !== plan.scope.residues
  );
}

/** Read the document, mapping a missing id to null instead of throwing. */
function readDocument(workspace: CodonEditWorkspace, documentId: string): MoleculeDocument | null {
  try {
    return workspace.document(documentId);
  } catch {
    return null;
  }
}

/** Validate the store, plan and candidate before any science call runs. */
function prepareApply(
  store: CodonEditStore,
  plan: SilentSitePlan,
  candidate: SilentSiteCandidateView,
): ApplyPreparation {
  const documentId = store.activeDocumentId();
  const workspace = store.currentWorkspace();
  if (documentId === null || workspace === null) {
    return {
      ok: false,
      refusal: {
        ok: false,
        code: "silent-site.no-document",
        message: "Open a DNA document before applying a silent site edit",
      },
    };
  }
  if (documentId !== plan.documentId) {
    return { ok: false, refusal: stalePlan() };
  }
  const span = plan.replaceSpan;
  if (invalidReplacement(span, candidate)) {
    return {
      ok: false,
      refusal: {
        ok: false,
        code: "silent-site.length-change",
        message:
          "The chosen candidate does not replace the region with the same number of bases, so " +
          "it would move downstream coordinates; no edit was made.",
      },
    };
  }
  const current = readDocument(workspace, plan.documentId);
  if (current === null) return { ok: false, refusal: stalePlan() };
  if (currentIsStale(current, plan, span)) return { ok: false, refusal: stalePlan() };
  if (candidate.residues === plan.scope.residues) {
    return {
      ok: false,
      refusal: {
        ok: false,
        code: "silent-site.no-op",
        message:
          "The chosen candidate is already the region's sequence; there is nothing to apply.",
      },
    };
  }
  return {
    ok: true,
    context: { workspace, documentId, current, span, frameStart: plan.frame - 1 },
  };
}

/** The translation refusal for a region that does not carry the planned protein. */
function proteinRefusal(
  translated: Awaited<ReturnType<typeof translateRegion>>,
  protein: string,
  subject: string,
): CodonApplyResult | null {
  if (!translated.ok) {
    return { ok: false, code: translated.code, message: translated.message };
  }
  if (translated.residues === protein) return null;
  return {
    ok: false,
    code: "silent-site.invariant",
    message:
      `The ${subject} does not translate to the planned protein ` +
      `(${protein} expected, ${translated.residues} translated); no edit was made.`,
  };
}

/** True when the document changed between the plan and the pending edit. */
function afterIsStale(after: MoleculeDocument | null, plan: SilentSitePlan, span: Span): boolean {
  return (
    after === null ||
    after.revision !== plan.documentRevision ||
    after.residues.slice(span.start, span.end) !== plan.scope.residues
  );
}

/** The surface id the edit is submitted under. */
function surfaceIdFor(store: CodonEditStore, documentId: string): string {
  return store.addressedSurfaceId() ?? `${documentId}::silent-site`;
}

/** The named refusal for an operation the authority did not accept. */
function submitRefusal(
  result: ReturnType<CodonEditWorkspace["submitOperation"]>,
): CodonApplyResult {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    ok: false,
    code: diagnostic?.code ?? "silent-site.apply-refused",
    message: diagnostic?.message ?? "The document authority refused the silent site edit",
  };
}

/**
 * Apply one candidate as exactly one core `replace` over the captured region.
 *
 * The authority is read before and after two fresh translations: the current
 * region and the candidate must both translate to the operation's protein, the
 * revision and document must be the plan's, and the candidate must keep the
 * region's length. A candidate equal to the current region is a no-op and is
 * refused rather than submitted as an empty edit.
 */
export async function applySilentSite(
  engine: ScienceEngine,
  store: CodonEditStore,
  plan: SilentSitePlan,
  candidate: SilentSiteCandidateView,
): Promise<CodonApplyResult> {
  const prepared = prepareApply(store, plan, candidate);
  if (!prepared.ok) return prepared.refusal;
  const { workspace, documentId, current, span, frameStart } = prepared.context;

  const currentProtein = await translateRegion(engine, current, plan.scope.residues, frameStart);
  const currentRefusal = proteinRefusal(currentProtein, plan.protein, "current region");
  if (currentRefusal !== null) return currentRefusal;

  const candidateProtein = await translateRegion(engine, current, candidate.residues, frameStart);
  const candidateRefusal = proteinRefusal(candidateProtein, plan.protein, "chosen candidate");
  if (candidateRefusal !== null) return candidateRefusal;

  // Translation is asynchronous, so read the authority again before the edit.
  const after = readDocument(workspace, plan.documentId);
  if (afterIsStale(after, plan, span)) return stalePlan();
  const operation: MutationOperation = {
    kind: "replace",
    span: plan.replaceSpan,
    residues: candidate.residues,
  };
  const surfaceId = surfaceIdFor(store, documentId);
  const result = workspace.submitOperation(documentId, surfaceId, operation);
  store.refresh(true);
  if (result.status !== "accepted") return submitRefusal(result);
  store.publishStatus(silentSiteStatus(plan, candidate));
  return { ok: true };
}
