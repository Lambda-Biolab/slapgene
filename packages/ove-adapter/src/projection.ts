/**
 * Canonical core document -> OVE ``sequenceData`` projection.
 *
 * This is a one-way view projection. It never reads OVE state back into the
 * document: core owns identity, revision and biology. Annotation IDs are copied
 * from core and must never be re-minted by OVE (audit §5.2).
 */
import type {
  Diagnostic,
  Feature,
  FeatureLocation,
  MoleculeDocument,
  Primer,
  Translation,
} from "@slapgene/core";
import { parseMoleculeDocument } from "@slapgene/core";

import { OveConversionError, locationToOve, type OveInclusiveRange } from "./coordinates.js";
import type { AdapterDiagnostic } from "./diagnostics.js";
import {
  projectEnzymeHighlights,
  type EnzymeHighlightProjection,
  type EnzymeSiteHighlightRef,
} from "./enzyme-highlights.js";
import {
  resolvePrimerBinding,
  type PrimerBindingHealing,
  type PrimerBindingResolution,
} from "./primer-binding.js";

// The type lives in `diagnostics.ts` so `enzyme-highlights.ts` can import it
// without importing this module. Kept re-exported here for existing importers.
export type { AdapterDiagnostic, AdapterDiagnosticSeverity } from "./diagnostics.js";

export interface OveFeature {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly strand: 1 | -1;
  /** The fork's row renderer points a forward feature to the right. */
  readonly forward: boolean;
  readonly color?: string;
  readonly locations?: readonly OveInclusiveRange[];
  /** Core qualifiers round-trip as OVE's id-keyed notes object. */
  readonly notes?: Readonly<Record<string, readonly string[]>>;
  readonly annotationTypePlural: "features";
}

export interface OvePrimer {
  readonly id: string;
  readonly name: string;
  /**
   * The primer's 5'->3' sequence. OVE's row renderer reads `bases` (never
   * `sequence`) to draw the primer text and 5' tails, and its own primer editor
   * writes `bases` back, so the projection uses that name only.
   */
  readonly bases: string;
  /** OVE's annotation type for a primer; also drives its palette colour. */
  readonly type: "primer_bind";
  readonly start: number;
  readonly end: number;
  readonly strand: 1 | -1;
  /** A forward primer's arrow points to the right in the linear row. */
  readonly forward: boolean;
  /**
   * Which end of `bases` is annealed when the primer is longer than the drawn
   * span. OVE reads this only for a tailed primer: `"3prime"` keeps the trailing
   * bases as the annealed part and draws the leading 5' bases as a tail.
   */
  readonly primerBindsOn?: "5prime" | "3prime";
  readonly color?: string;
  /**
   * View-only emphasis for the primer the viewer has selected. Core never
   * carries it: the value comes from the surface's transient selection and
   * disappears as soon as another primer or a base range is selected.
   */
  readonly className?: string;
  readonly annotationTypePlural: "primers";
}

/**
 * OVE translation annotation. The pinned fork expects an inclusive range plus
 * `forward`/`strand`; it derives the amino-acid lane from the DNA sequence.
 * The adapter therefore encodes the core frame by shrinking the range to the
 * coding window, so OVE never has to know about half-open spans.
 */
export interface OveTranslation {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly start: number;
  readonly end: number;
  /** Frame in the fork's inclusive window: no partial codons are drawn. */
  readonly strand: 1 | -1;
  readonly forward: boolean;
  readonly annotationTypePlural: "translations";
}

/**
 * The subset of OVE ``sequenceData`` the adapter writes. Additional OVE fields
 * are defaulted by OVE's own ``tidyUpSequenceData`` inside ``updateEditor``.
 */
export interface OveSequenceData {
  readonly id: string;
  readonly name: string;
  readonly sequence: string;
  readonly size: number;
  readonly circular: boolean;
  readonly isProtein: false;
  readonly isRna: false;
  readonly isOligo: false;
  readonly isSingleStrandedDNA: boolean;
  readonly features: readonly OveFeature[];
  readonly primers: readonly OvePrimer[];
  readonly translations: readonly OveTranslation[];
  readonly parts: readonly never[];
}

export interface ProjectionResult {
  /** The validated canonical snapshot the projection was derived from. */
  readonly document: MoleculeDocument;
  readonly sequenceData: OveSequenceData;
  readonly diagnostics: readonly AdapterDiagnostic[];
  /**
   * The shell's per-site highlight state carried towards the pinned surface, or
   * null when the mount holds none. The pinned build paints no cutsite from it;
   * see `enzyme-highlights.ts` for the exact refusal.
   */
  readonly enzymeHighlights: EnzymeHighlightProjection | null;
}

/**
 * Shared parsed/binding pass for one immutable core document.
 *
 * A `DocumentSession` owns one snapshot for its current frozen document object;
 * every surface of that document, the sequence overview and a static preview
 * can pass it to `projectDocument` so the schema pass and each primer's exact
 * binding search run once per document instead of once per projection path.
 * The snapshot stores the exact input it was built from, and callers must only
 * reuse it when their input is that same object (`source`): a commit, undo,
 * redo, reopened document or edited preview draft yields a different object and
 * therefore a fresh snapshot. It is never keyed by document id or revision and
 * there is no module-global cache.
 */
export interface DocumentProjectionSnapshot {
  /** The exact document object this snapshot was derived from. */
  readonly source: MoleculeDocument;
  /** The core-validated document the projection reads. */
  readonly document: MoleculeDocument;
  /** Binding resolution per validated primer id, for `document` only. */
  readonly primerBindings: ReadonlyMap<string, PrimerBindingResolution>;
}

export class AdapterDocumentError extends Error {
  readonly diagnostics: readonly Diagnostic[];

  constructor(message: string, diagnostics: readonly Diagnostic[]) {
    super(message);
    this.name = "AdapterDocumentError";
    this.diagnostics = diagnostics;
  }
}

const SUPPORTED_MOLECULES = new Set<MoleculeDocument["molecule"]>(["dna"]);

/** Validate one projection input through the core contract, or refuse by name. */
function parseProjectionDocument(input: MoleculeDocument): MoleculeDocument {
  const parsed = parseMoleculeDocument(input);
  if (!parsed.ok) {
    throw new AdapterDocumentError("Core rejected the projected snapshot", parsed.diagnostics);
  }
  return parsed.value;
}

/**
 * Run the parsed pass and each primer's binding resolution once for `input`.
 *
 * The returned snapshot is valid only for that exact document object; the
 * projection and overview callers fall back to their own lookup when they hold
 * a different object. Non-DNA documents are still parsed here (the projection
 * refuses them by name later), so a session can share a snapshot for every
 * canonical document it owns.
 */
export function prepareDocumentProjection(input: MoleculeDocument): DocumentProjectionSnapshot {
  const document = parseProjectionDocument(input);
  const context = {
    residues: document.residues,
    topology: document.topology,
    strandedness: document.strandedness,
  };
  const primerBindings = new Map<string, PrimerBindingResolution>();
  for (const primer of document.primers) {
    primerBindings.set(primer.id, resolvePrimerBinding(primer, context));
  }
  return { source: input, document, primerBindings };
}

/** The class the viewer's stylesheet paints on the selected primer. */
const SELECTED_PRIMER_CLASS = "og-primer--selected";

/**
 * Validate a snapshot against the frozen core contract and project it.
 *
 * R1c only proves DNA documents. RNA and protein projection needs molecule
 * specific OVE defaults and is deliberately rejected instead of half-guessed.
 *
 * `enzymeHighlights` is the shell's persistent per-site highlight state. It is
 * carried through, never written to the document; the pinned build cannot paint
 * a per-site label, so the projection reports that refusal instead of drawing a
 * second annotation (see `enzyme-highlights.ts`).
 */
export function projectDocument(
  input: MoleculeDocument,
  context: {
    readonly surfaceId: string;
    readonly enzymeHighlights?: readonly EnzymeSiteHighlightRef[];
    /** The primer the viewer has selected, drawn with its emphasis class. */
    readonly selectedPrimerId?: string | null;
  },
  prepared?: DocumentProjectionSnapshot | null,
): ProjectionResult {
  const snapshot =
    prepared !== undefined && prepared !== null && prepared.source === input ? prepared : null;
  const document = snapshot !== null ? snapshot.document : parseProjectionDocument(input);
  if (!SUPPORTED_MOLECULES.has(document.molecule)) {
    throw new AdapterDocumentError(
      `R1c projection only supports DNA documents, received ${document.molecule}`,
      [],
    );
  }

  const length = document.residues.length;
  const topology = document.topology;
  const diagnostics: AdapterDiagnostic[] = [];
  const features = document.features.map((feature) => projectFeature(feature, length, topology));
  const primers = document.primers.flatMap((primer) => {
    const projected = projectPrimer(
      primer,
      topology,
      document,
      context,
      diagnostics,
      snapshot?.primerBindings,
    );
    return projected ? [projected] : [];
  });
  const translations = document.translations.flatMap((translation) => {
    const projected = projectTranslation(translation, length, document, context, diagnostics);
    return projected ? [projected] : [];
  });
  // Reason: a mount that carries no highlight state keeps a null projection, so
  // an ordinary mount emits no refusal and existing diagnostics stay identical.
  const enzymeHighlights =
    context.enzymeHighlights === undefined
      ? null
      : projectEnzymeHighlights(context.enzymeHighlights, {
          documentId: document.documentId,
          surfaceId: context.surfaceId,
        });
  if (enzymeHighlights !== null) diagnostics.push(...enzymeHighlights.diagnostics);

  return {
    document,
    sequenceData: {
      id: document.documentId,
      name: document.name,
      sequence: document.residues,
      size: length,
      circular: topology === "circular",
      isProtein: false,
      isRna: false,
      isOligo: false,
      isSingleStrandedDNA: document.strandedness === "single",
      features,
      primers,
      translations,
      parts: [],
    },
    diagnostics,
    enzymeHighlights,
  };
}

function projectFeature(
  feature: Feature,
  length: number,
  topology: MoleculeDocument["topology"],
): OveFeature {
  let location: ReturnType<typeof locationToOve>;
  try {
    location = locationToOve(feature.location, length, topology);
  } catch (error) {
    if (error instanceof OveConversionError) {
      throw new AdapterDocumentError(
        `Feature ${feature.id} cannot be projected: ${error.message}`,
        [],
      );
    }
    throw error;
  }
  // Reason: a feature with a colour must carry it through; absence stays absent
  // so OVE's own type palette applies.
  const color = feature.color === null ? {} : { color: feature.color };
  const locations = location.locations ? { locations: location.locations } : {};
  const notes = qualifiersToNotes(feature.qualifiers);
  return {
    id: feature.id,
    name: feature.name,
    type: feature.type,
    start: location.start,
    end: location.end,
    strand: feature.strand === "reverse" ? -1 : 1,
    forward: feature.strand !== "reverse",
    ...color,
    ...locations,
    ...(notes === undefined ? {} : { notes }),
    annotationTypePlural: "features",
  };
}

function qualifiersToNotes(
  qualifiers: readonly { readonly key: string; readonly value: string }[],
): Record<string, string[]> | undefined {
  if (qualifiers.length === 0) {
    return undefined;
  }
  const notes: Record<string, string[]> = {};
  for (const qualifier of qualifiers) {
    const values = notes[qualifier.key];
    if (values === undefined) {
      notes[qualifier.key] = [qualifier.value];
    } else {
      values.push(qualifier.value);
    }
  }
  return notes;
}

/**
 * Project one core primer into the payload OVE's renderers actually read.
 *
 * The binding is resolved by `resolvePrimerBinding`, one authority shared with
 * any other adapter read path: the SnapGene `metadata.snapgene.bindingSite`
 * convention first, the adapter's legacy `metadata.binding` second. That
 * resolver verifies the stored span against the document residues, because a
 * core sequence edit shifts features and translations but cannot touch primer
 * metadata. A stale record is re-derived by the dialog's own exact binding
 * search, reported here as `adapter.primer-binding-healed`, and projected at the
 * derived coordinates. Healing is projection-only: this function never mutates
 * the document, its revision or its `metadata`, so saving after an edit writes
 * the same stored binding the file already carried.
 *
 * `primerBindsOn` is emitted only when `bases` is longer than the resolved
 * binding span, which is the case the field exists for. OVE's
 * `getStructuredBases` then reads it to name the annealed end of the primer:
 * `"3prime"` keeps the trailing bases as the annealed part and draws the leading
 * 5' bases as a tail, while `"5prime"` keeps the leading bases and treats the 3'
 * remainder as an insert. The resolved span is the stored, verified binding, so
 * a primer with a 5' extension keeps that extension out of the annealing
 * highlight instead of implying every base pairs. An untailed primer has equal
 * lengths and carries no field at all, so the shape of an ordinary primer is
 * unchanged.
 */
function projectPrimer(
  primer: Primer,
  topology: MoleculeDocument["topology"],
  document: MoleculeDocument,
  context: { readonly surfaceId: string; readonly selectedPrimerId?: string | null },
  diagnostics: AdapterDiagnostic[],
  preparedBindings?: ReadonlyMap<string, PrimerBindingResolution>,
): OvePrimer | null {
  const resolution =
    preparedBindings?.get(primer.id) ??
    resolvePrimerBinding(primer, {
      residues: document.residues,
      topology,
      strandedness: document.strandedness,
    });
  if (!resolution.ok) {
    diagnostics.push({
      code: resolution.code,
      severity: "warning",
      message: resolution.message,
      documentId: document.documentId,
      surfaceId: context.surfaceId,
      path: `$.primers[${primer.id}].${resolution.path}`,
    });
    return null;
  }
  if (resolution.healed !== null) {
    diagnostics.push({
      code: "adapter.primer-binding-healed",
      severity: "warning",
      message: healingMessage(primer, resolution.healed),
      documentId: document.documentId,
      surfaceId: context.surfaceId,
      path: `$.primers[${primer.id}].${resolution.healed.path}`,
    });
  }
  const binding = resolution.binding;
  // Reason: a primer with a core colour must carry it through; absence stays
  // absent so OVE's primer_bind palette applies.
  const color = primer.color === null ? {} : { color: primer.color };
  // Reason: only a primer longer than its resolved binding has a 5' tail for
  // OVE to place; naming an end for an untailed primer would be a field that
  // says nothing.
  const tail =
    primer.sequence.length > binding.end - binding.start
      ? { primerBindsOn: "3prime" as const }
      : {};
  // Reason: selection is view state, so only the selected primer carries the
  // emphasis class; core bytes and every unselected projection stay unchanged.
  const selected =
    context.selectedPrimerId === primer.id ? { className: SELECTED_PRIMER_CLASS } : {};
  return {
    id: primer.id,
    name: primer.name,
    bases: primer.sequence,
    type: "primer_bind",
    start: binding.start,
    end: binding.end - 1,
    strand: binding.strand === "reverse" ? -1 : 1,
    forward: binding.strand !== "reverse",
    ...tail,
    ...color,
    ...selected,
    annotationTypePlural: "primers",
  };
}

/**
 * Diagnostic text for a healed primer binding.
 *
 * It names the primer, the stale span as the file wrote it, the span the exact
 * search found, and that nothing was written back, so a silent relocation is
 * visible to whoever reads the diagnostics.
 */
function healingMessage(primer: Primer, healed: PrimerBindingHealing): string {
  const choice =
    healed.matchCount > 1
      ? `, choosing the exact site nearest the stale span out of ${String(healed.matchCount)} matches`
      : "";
  return (
    `Primer ${JSON.stringify(primer.name)} (${primer.id}) has a stale ${healed.path}: ` +
    `${healed.storedLabel} no longer matches its sequence after an edit, so the binding was ` +
    `re-derived as ${healed.derivedLabel}${choice}. Healing is projection-only: the document, ` +
    "its revision and the stored binding are not rewritten."
  );
}

/**
 * Project one core translation into the fork's inclusive coding window.
 *
 * Core stores a half-open source span, a signed frame and the translated
 * residues. OVE has no frame field: it draws one amino acid per three bases of
 * the inclusive range. The adapter therefore trims the span to the frame offset
 * plus the whole codons the source can hold, so the lane is aligned to core and
 * never shows a partial codon the core did not translate.
 */
function translationRefusal(
  translation: Translation,
  source: { readonly start: number; readonly end: number },
): string | null {
  if (translation.residues.length === 0) {
    return "it has no translated residues";
  }
  const offset = Math.abs(translation.frame) - 1;
  if (source.end - source.start - offset < 3) {
    return "fewer than one complete codon remains inside its source span";
  }
  return null;
}

function projectTranslation(
  translation: Translation,
  length: number,
  document: MoleculeDocument,
  context: { readonly surfaceId: string },
  diagnostics: AdapterDiagnostic[],
): OveTranslation | null {
  const source = translation.source;
  const refuse = (reason: string): null => {
    diagnostics.push({
      code: "adapter.translation-projection-unavailable",
      severity: "warning",
      message: `Translation ${translation.id} is not drawn: ${reason}`,
      documentId: document.documentId,
      surfaceId: context.surfaceId,
      path: `$.translations[${translation.id}]`,
    });
    return null;
  };
  if (source.kind !== "range" || source.end <= source.start) {
    return refuse("its core source is not a non-empty range span");
  }
  const refusal = translationRefusal(translation, source);
  if (refusal !== null) {
    return refuse(refusal);
  }
  const offset = Math.abs(translation.frame) - 1;
  const availableBases = source.end - source.start - offset;
  // Reason: a core residue count can overrun a frame-shifted source; drawing
  // the remainder would show a partial codon that core never translated.
  const codingLength = Math.min(translation.residues.length, Math.floor(availableBases / 3)) * 3;
  const forward = translation.sourceStrand === "forward";
  let start: number;
  let end: number;
  if (forward) {
    start = source.start + offset;
    end = start + codingLength - 1;
  } else {
    end = source.end - 1 - offset;
    start = end - codingLength + 1;
  }
  if (start < source.start || end >= source.end || start < 0 || end >= length) {
    return refuse("its coding window falls outside the molecule");
  }
  return {
    id: translation.id,
    name: translation.id,
    type: "CDS",
    start,
    end,
    strand: forward ? 1 : -1,
    forward,
    annotationTypePlural: "translations",
  };
}

/** Stable annotation identity carried into OVE, in document order. */
export function projectedAnnotationIds(sequenceData: OveSequenceData): {
  readonly featureIds: readonly string[];
  readonly primerIds: readonly string[];
  readonly translationIds: readonly string[];
} {
  return {
    featureIds: sequenceData.features.map((feature) => feature.id),
    primerIds: sequenceData.primers.map((primer) => primer.id),
    translationIds: sequenceData.translations.map((translation) => translation.id),
  };
}

/** Core span list for a projected feature, used by tests and diagnostics. */
export function featureLocationKind(
  document: MoleculeDocument,
  featureId: string,
): FeatureLocation["kind"] | null {
  const feature = document.features.find((candidate) => candidate.id === featureId);
  return feature ? feature.location.kind : null;
}
