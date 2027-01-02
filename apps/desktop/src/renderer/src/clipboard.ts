import {
  reverseComplementResidues,
  type Feature,
  type FeatureSegment,
  type JsonObject,
  type JsonValue,
  type MoleculeDocument,
  type MutationOperation,
  type Primer,
  type Span,
} from "@slapgene/core";
import { resolvePrimerBinding, type PrimerBinding } from "@slapgene/ove-adapter/primer-binding";

/**
 * Pure clipboard policy for the document editor.
 *
 * The shell owns the system clipboard through the main process, so this module
 * never touches it. It only decides what text a selection represents, which
 * pasted text is a valid DNA fragment, and which single core operation a paste
 * becomes. Keeping it pure lets the unit tests cover the IUPAC refusal and the
 * caret/range choice without an Electron window.
 */

export const DNA_IUPAC_RESIDUES = "ACGTRYSWKMBDHVN";

export type PasteRefusalCode =
  | "paste.not-dna"
  | "paste.empty"
  | "paste.non-iupac"
  | "paste.no-anchor"
  | "paste.multi-range";

export interface PasteRefusal {
  readonly ok: false;
  readonly code: PasteRefusalCode;
  readonly message: string;
}

export interface ResidueText {
  readonly ok: true;
  readonly text: string;
}

export interface PastePlan {
  readonly ok: true;
  readonly operation: MutationOperation;
  readonly insertedLength: number;
  /** The normalised residues the paste inserts. */
  readonly residues: string;
}

interface PasteOptions {
  /** Insert the reverse complement of the normalised clipboard residues. */
  readonly reverseComplement?: boolean;
}

export interface ClipboardSelection {
  readonly spans: readonly Span[];
  readonly caret: number | null;
}

function rangeSpans(
  spans: readonly Span[],
): { readonly kind: "range"; readonly start: number; readonly end: number }[] {
  return spans.filter(
    (span): span is { readonly kind: "range"; readonly start: number; readonly end: number } =>
      span.kind === "range" && span.end > span.start,
  );
}

/**
 * The residues a range selection covers, in document order. Caret spans and
 * annotations contribute nothing, so a copy never carries annotation text.
 */
export function selectedResidues(
  document: MoleculeDocument,
  spans: readonly Span[],
): string | null {
  const ranges = [...rangeSpans(spans)].sort((left, right) => left.start - right.start);
  if (ranges.length === 0) {
    return null;
  }
  return ranges.map((span) => document.residues.slice(span.start, span.end)).join("");
}

/** The primer a base selection stands for, with the binding it was drawn at. */
interface SelectedPrimer {
  readonly primer: Primer;
  readonly binding: PrimerBinding;
}

/**
 * The primer whose drawn binding is exactly this selection, or null.
 *
 * A primer click in OVE becomes a base selection over the primer's annealed
 * span: the only bases the template actually has. Copying that range would yield
 * the template's residues, not the oligo the user clicked, so a client that
 * copies a selection asks this first: the primer's own sequence carries its 5'
 * tail and any mismatched base, which the template does not.
 *
 * A selection that only partly covers a primer, spans several ranges, or is
 * claimed by two primers with different sequences is not a primer selection;
 * the caller falls back to the plain residues.
 */
export function selectedPrimer(
  document: MoleculeDocument,
  spans: readonly Span[],
): SelectedPrimer | null {
  const ranges = rangeSpans(spans);
  if (ranges.length !== 1) return null;
  const range = ranges[0];
  if (range === undefined) return null;
  const context = {
    residues: document.residues,
    topology: document.topology,
    strandedness: document.strandedness,
  };
  const matches: SelectedPrimer[] = [];
  for (const primer of document.primers) {
    const resolution = resolvePrimerBinding(primer, context);
    if (!resolution.ok) continue;
    const binding = resolution.binding;
    if (binding.start === range.start && binding.end === range.end) {
      matches.push({ primer, binding });
    }
  }
  if (matches.length === 0) return null;
  // Reason: forward and reverse primers can share one span; copy the primer
  // only when the choice cannot change the text.
  const [first, ...rest] = matches;
  if (first === undefined) return null;
  return rest.every((match) => match.primer.sequence === first.primer.sequence) ? first : null;
}

/**
 * Normalise clipboard text to a residue fragment. Whitespace is layout, not
 * data, so it is removed; every other character must be a DNA IUPAC residue.
 * The first invalid character is named with its 1-based position in the cleaned
 * fragment rather than silently dropped.
 */
export function normalizePastedResidues(raw: string): ResidueText | PasteRefusal {
  const text = raw.replace(/\s+/gu, "").toUpperCase();
  if (text.length === 0) {
    return {
      ok: false,
      code: "paste.empty",
      message: "The clipboard contains no residues to paste",
    };
  }
  for (let index = 0; index < text.length; index += 1) {
    const residue = text.charAt(index);
    if (!DNA_IUPAC_RESIDUES.includes(residue)) {
      return {
        ok: false,
        code: "paste.non-iupac",
        message: `Paste refused: residue ${JSON.stringify(residue)} at position ${String(index + 1)} is not in the DNA IUPAC alphabet (${DNA_IUPAC_RESIDUES.split("").join(" ")})`,
      };
    }
  }
  return { ok: true, text };
}

/**
 * Plan one paste. A single range is replaced, a caret receives an insertion,
 * and every other selection shape is refused by name. The returned operation is
 * the one command the workspace submits, so History records one node and one
 * undo restores the prior document.
 */
export function planPaste(
  document: MoleculeDocument,
  selection: ClipboardSelection,
  raw: string,
  options: PasteOptions = {},
): PastePlan | PasteRefusal {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "paste.not-dna",
      message: `Paste is only available for DNA documents; this document is ${document.molecule.toUpperCase()}`,
    };
  }
  const normalised = normalizePastedResidues(raw);
  if (!normalised.ok) {
    return normalised;
  }
  const residues = options.reverseComplement
    ? reverseComplementResidues(normalised.text, document.molecule)
    : normalised.text;
  const ranges = rangeSpans(selection.spans);
  if (ranges.length > 1) {
    return {
      ok: false,
      code: "paste.multi-range",
      message: `Paste needs one contiguous range or a caret; this selection has ${String(ranges.length)} ranges`,
    };
  }
  const range = ranges[0];
  if (range !== undefined) {
    return {
      ok: true,
      operation: {
        kind: "replace",
        span: { kind: "range", start: range.start, end: range.end },
        residues,
      },
      insertedLength: residues.length,
      residues,
    };
  }
  if (selection.caret === null) {
    return {
      ok: false,
      code: "paste.no-anchor",
      message: "Click in the sequence to place the caret, or select a range, before pasting",
    };
  }
  return {
    ok: true,
    operation: {
      kind: "insert",
      at: { kind: "caret", start: selection.caret, end: selection.caret },
      residues,
    },
    insertedLength: residues.length,
    residues,
  };
}

/**
 * One cut is a copy plus this delete. Several ranges become a single `compound`
 * operation so the authority records one History node and one undo removes the
 * whole cut.
 */
export function selectionDeleteOperation(spans: readonly Span[]): MutationOperation | null {
  const ranges = rangeSpans(spans);
  if (ranges.length === 0) {
    return null;
  }
  const edits = [...ranges]
    .sort((left, right) => right.start - left.start)
    .map((span) => ({
      kind: "delete" as const,
      span: { kind: "range" as const, start: span.start, end: span.end },
    }));
  const first = edits[0];
  if (first === undefined) {
    return null;
  }
  return edits.length === 1 ? first : { kind: "compound", edits };
}

/* ------------------------------------------------------------------------- *
 * Annotated copy and paste
 *
 * The system clipboard carries plain residues, because that is what another
 * application can read. The annotations that intersect an in-app copy travel
 * beside it in memory, keyed by the exact copied residues, so pasting the same
 * text back offers to transfer them. A copy from another application has no
 * entry and the dialog says so.
 * ------------------------------------------------------------------------- */

/** A feature clipped to the copied range, in copied-range coordinates. */
interface ClipboardFeature {
  readonly name: string;
  readonly type: string;
  readonly strand: Feature["strand"];
  readonly color: string | null;
  readonly qualifiers: Feature["qualifiers"];
  readonly metadata: Feature["metadata"];
  readonly segments: readonly { readonly start: number; readonly end: number }[];
}

/** A primer whose complete footprint sits inside the copied range. */
interface ClipboardPrimer {
  readonly name: string;
  readonly sequence: string;
  readonly notes: string;
  readonly color: string | null;
  readonly phosphorylated5Prime: boolean;
  readonly metadata: Primer["metadata"];
  readonly binding: {
    readonly start: number;
    readonly end: number;
    readonly strand: PrimerBinding["strand"];
  };
}

export interface PasteAnnotations {
  readonly features: readonly ClipboardFeature[];
  readonly primers: readonly ClipboardPrimer[];
  /** Features whose stored span only partly covered the copied range. */
  readonly clippedFeatures: number;
}

interface RememberedCopy {
  readonly text: string;
  readonly annotations: PasteAnnotations;
}

let rememberedCopy: RememberedCopy | null = null;

/** Forget the remembered annotations; used by tests and by a non-template copy. */
export function rememberCopiedAnnotations(
  text: string,
  annotations: PasteAnnotations | null,
): void {
  rememberedCopy = annotations === null ? null : { text, annotations };
}

/** The annotations captured by the copy that produced this exact text, or null. */
export function copiedAnnotationsFor(text: string): PasteAnnotations | null {
  return rememberedCopy !== null && rememberedCopy.text === text
    ? rememberedCopy.annotations
    : null;
}

/**
 * The annotations a copy of one template range carries.
 *
 * A copy is one contiguous range of template residues. Features keep every
 * segment that meets the range, clipped to it, so a feature crossing either
 * edge transfers as the part the user actually copied. A primer transfers only
 * when its whole footprint is inside the range: a partial footprint would name
 * an oligo the clipboard does not contain.
 */
export function capturePasteAnnotations(
  document: MoleculeDocument,
  selection: ClipboardSelection,
  copiedText: string,
): PasteAnnotations | null {
  const ranges = rangeSpans(selection.spans);
  const range = ranges[0];
  if (ranges.length !== 1 || range === undefined) return null;
  // A primer click copies the oligo, not the template range; there is no
  // template region to map annotations into.
  if (copiedText !== document.residues.slice(range.start, range.end)) return null;
  const { features, clippedFeatures } = captureFeatures(document.features, range);
  const primers = capturePrimers(document, range);
  if (features.length === 0 && primers.length === 0) return null;
  return { features, primers, clippedFeatures };
}

interface CopiedRange {
  readonly start: number;
  readonly end: number;
}

/** One feature clipped to the copied range, or null when it misses it. */
function clipFeatureToRange(
  feature: Feature,
  range: CopiedRange,
): {
  readonly segments: readonly { readonly start: number; readonly end: number }[];
  /** Indices of the source segments that survived, in biological order. */
  readonly sourceIndices: readonly number[];
  readonly clipped: boolean;
} | null {
  const segments: { start: number; end: number }[] = [];
  const sourceIndices: number[] = [];
  let clipped = false;
  for (const [index, segment] of feature.location.segments.entries()) {
    const start = Math.max(segment.start, range.start);
    const end = Math.min(segment.end, range.end);
    if (end <= start) {
      // The whole segment sits outside the copy; the feature is still partial.
      clipped = true;
      continue;
    }
    if (start !== segment.start || end !== segment.end) clipped = true;
    segments.push({ start: start - range.start, end: end - range.start });
    sourceIndices.push(index);
  }
  return segments.length === 0 ? null : { segments, sourceIndices, clipped };
}

/**
 * Metadata for a feature clipped to the copied range.
 *
 * SnapGene's per-segment records are in biological order and pair with
 * `location.segments` by index. Dropping a segment without dropping its record
 * makes the codec write the surviving segment's range with the removed
 * segment's colour and type, so filter both in lockstep. The feature's primary
 * colour is the first surviving segment's colour; it must move with the clipped
 * record and stay equal to `parsedColor` so the writer keeps the remaining
 * per-segment colours instead of repainting every segment.
 */
function clippedFeatureMetadata(
  feature: Feature,
  keptIndices: readonly number[],
): { readonly metadata: Feature["metadata"]; readonly color: Feature["color"] } {
  const source = feature.location.segments.length;
  const snapgene = asJsonObject(feature.metadata["snapgene"]);
  const sourceSegments = asJsonArray(snapgene?.["segments"]);
  if (
    snapgene === null ||
    sourceSegments === null ||
    sourceSegments.length !== source ||
    keptIndices.length === source
  ) {
    return { metadata: feature.metadata, color: feature.color };
  }
  const kept = keptIndices.map((index) => sourceSegments[index] ?? null);
  const firstColor = asJsonObject(kept[0])?.["color"];
  const nextSnapgene: Record<string, JsonValue> = { ...snapgene, segments: kept };
  if (typeof firstColor === "string") nextSnapgene["parsedColor"] = firstColor;
  return {
    metadata: { ...feature.metadata, snapgene: nextSnapgene },
    color: typeof firstColor === "string" ? firstColor : feature.color,
  };
}

function captureFeatures(
  source: readonly Feature[],
  range: CopiedRange,
): { readonly features: readonly ClipboardFeature[]; readonly clippedFeatures: number } {
  const features: ClipboardFeature[] = [];
  let clippedFeatures = 0;
  for (const feature of source) {
    const clipped = clipFeatureToRange(feature, range);
    if (clipped === null) continue;
    if (clipped.clipped) clippedFeatures += 1;
    const { metadata, color } = clippedFeatureMetadata(feature, clipped.sourceIndices);
    features.push({
      name: feature.name,
      type: feature.type,
      strand: feature.strand,
      color,
      qualifiers: feature.qualifiers,
      metadata,
      segments: clipped.segments,
    });
  }
  return { features, clippedFeatures };
}

function capturePrimers(
  document: MoleculeDocument,
  range: CopiedRange,
): readonly ClipboardPrimer[] {
  const primers: ClipboardPrimer[] = [];
  const context = {
    residues: document.residues,
    topology: document.topology,
    strandedness: document.strandedness,
  };
  for (const primer of document.primers) {
    const resolution = resolvePrimerBinding(primer, context);
    if (!resolution.ok) continue;
    const binding = resolution.binding;
    if (binding.start < range.start || binding.end > range.end) continue;
    primers.push({
      name: primer.name,
      sequence: primer.sequence,
      notes: primer.notes,
      color: primer.color,
      phosphorylated5Prime: primer.phosphorylated5Prime,
      metadata: primer.metadata,
      binding: {
        start: binding.start - range.start,
        end: binding.end - range.start,
        strand: binding.strand,
      },
    });
  }
  return primers;
}

interface PasteAnnotationTarget {
  /** The document position where the pasted residues begin. */
  readonly offset: number;
  /** Mints a stable id for each transferred annotation. */
  readonly mintId?: (kind: "feature" | "primer") => string;
}

function defaultAnnotationId(kind: "feature" | "primer"): string {
  return `pasted-${kind}-${crypto.randomUUID()}`;
}

function asJsonObject(value: JsonValue | undefined): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function asJsonArray(value: JsonValue | undefined): readonly JsonValue[] | null {
  return Array.isArray(value) ? (value as readonly JsonValue[]) : null;
}

/**
 * Metadata for a pasted feature.
 *
 * The source SnapGene record names the copied feature's file identity; the
 * pasted feature is a new one and must not reuse it, or a save writes two
 * `recentID` attributes with the same value. Dropping the id lets the codec
 * allocate the next free one from the target document.
 */
function transferredFeatureMetadata(feature: ClipboardFeature): Feature["metadata"] {
  const snapgene = asJsonObject(feature.metadata["snapgene"]);
  if (snapgene === null) return feature.metadata;
  const nextSnapgene = { ...snapgene };
  delete nextSnapgene["recentId"];
  return { ...feature.metadata, snapgene: nextSnapgene };
}

/**
 * Metadata for a primer moved to a new binding.
 *
 * The source coordinates survive in three places: the structured site, the
 * retained raw `<Primer>` element and any extra retained sites. The SnapGene
 * writer re-emits the raw element byte-for-byte while the name, sequence and
 * notes are unchanged, so leaving it would persist the primer at the copied
 * site instead of the pasted one. Drop the source-coordinate records and let
 * the writer regenerate the element from the core fields.
 */
function transferredPrimerMetadata(
  primer: ClipboardPrimer,
  start: number,
  end: number,
): Primer["metadata"] {
  const metadata: Record<string, JsonValue> = { ...primer.metadata };
  delete metadata["bindingSite"];
  delete metadata["bindingSites"];
  const snapgene = { ...(asJsonObject(metadata["snapgene"]) ?? {}) };
  delete snapgene["rawXml"];
  delete snapgene["bindingSites"];
  snapgene["bindingSite"] = {
    location: `${String(start)}-${String(end - 1)}`,
    boundStrand: primer.binding.strand === "forward" ? "0" : "1",
  };
  metadata["snapgene"] = snapgene;
  metadata["binding"] = { start, end, strand: primer.binding.strand };
  return metadata;
}

/**
 * One `add-feature` / `add-primer` edit per transferred annotation, moved to the
 * paste offset. The caller appends these after the residue edit in one compound
 * operation, so the authority records one History node for the paste.
 */
export function pasteAnnotationEdits(
  annotations: PasteAnnotations,
  target: PasteAnnotationTarget,
): readonly MutationOperation[] {
  const mintId = target.mintId ?? defaultAnnotationId;
  const edits: MutationOperation[] = [];
  for (const feature of annotations.features) {
    const segments = feature.segments.map((segment) => ({
      start: segment.start + target.offset,
      end: segment.end + target.offset,
    }));
    const location: Feature["location"] =
      segments.length === 1
        ? { kind: "single", segments: [segments[0] as { start: number; end: number }] }
        : { kind: "joined", segments };
    edits.push({
      kind: "add-feature",
      feature: {
        id: mintId("feature"),
        name: feature.name,
        type: feature.type,
        strand: feature.strand,
        location,
        color: feature.color,
        qualifiers: feature.qualifiers,
        originNodeId: null,
        metadata: transferredFeatureMetadata(feature),
      },
    });
  }
  for (const primer of annotations.primers) {
    const start = primer.binding.start + target.offset;
    const end = primer.binding.end + target.offset;
    edits.push({
      kind: "add-primer",
      primer: {
        id: mintId("primer"),
        name: primer.name,
        sequence: primer.sequence,
        notes: primer.notes,
        color: primer.color,
        phosphorylated5Prime: primer.phosphorylated5Prime,
        dateAdded: new Date().toISOString(),
        metadata: transferredPrimerMetadata(primer, start, end),
      },
    });
  }
  return edits;
}

/** One surviving piece and the source segment it came from. */
interface DetachedPiece {
  readonly segment: FeatureSegment;
  readonly sourceIndex: number;
}

/**
 * Whether a new split must list its right-hand piece first to stay monotonic.
 *
 * Core stores a join in biological transcription order: ascending for a
 * forward feature and descending for a reverse one. Source segments already
 * follow one direction, so a split inherits that direction instead of mixing
 * an ascending pair into a descending join.
 */
function descendingSegments(feature: Feature): boolean {
  const [first, second] = feature.location.segments;
  if (first !== undefined && second !== undefined) {
    return first.start > second.start;
  }
  return feature.strand === "reverse";
}

function segmentsOutsideBlock(
  source: readonly FeatureSegment[],
  blockStart: number,
  blockEnd: number,
  descending: boolean,
): { readonly pieces: readonly DetachedPiece[]; readonly changed: boolean } {
  const pieces: DetachedPiece[] = [];
  let changed = false;
  for (const [sourceIndex, segment] of source.entries()) {
    if (segment.end <= blockStart || segment.start >= blockEnd) {
      pieces.push({ segment, sourceIndex });
      continue;
    }
    changed = true;
    const left = segment.start < blockStart ? { start: segment.start, end: blockStart } : null;
    const right = segment.end > blockEnd ? { start: blockEnd, end: segment.end } : null;
    for (const piece of descending ? [right, left] : [left, right]) {
      if (piece !== null) pieces.push({ segment: piece, sourceIndex });
    }
  }
  return { pieces, changed };
}

/**
 * Keep per-segment SnapGene records aligned with the surviving pieces.
 *
 * A split piece inherits the record of the segment it came from; a removed
 * segment's record leaves with it. Mismatched lengths mean the records cannot
 * be paired safely, so they stay untouched, matching the copy path.
 */
function alignedSegmentMetadata(
  feature: Feature,
): { readonly snapgene: JsonObject; readonly segments: readonly JsonValue[] } | null {
  const snapgene = asJsonObject(feature.metadata["snapgene"]);
  if (snapgene === null) return null;
  const segments = asJsonArray(snapgene["segments"]);
  if (segments === null || segments.length !== feature.location.segments.length) return null;
  return { snapgene, segments };
}

function pieceColor(value: JsonValue | undefined): string | null {
  const color = asJsonObject(value)?.["color"];
  return typeof color === "string" ? color : null;
}

function detachedFeatureMetadata(feature: Feature, pieces: readonly DetachedPiece[]): Feature {
  const aligned = alignedSegmentMetadata(feature);
  if (aligned === null) return feature;
  const kept = pieces.map((piece) => aligned.segments[piece.sourceIndex] ?? null);
  const firstColor = pieceColor(kept[0]);
  const parsedColor =
    typeof aligned.snapgene["parsedColor"] === "string" ? aligned.snapgene["parsedColor"] : null;
  // A color the writer already treats as a whole-feature override survives.
  const overridden = feature.color !== null && feature.color !== parsedColor;
  const nextSnapgene: Record<string, JsonValue> = { ...aligned.snapgene, segments: kept };
  if (!overridden && firstColor !== null) nextSnapgene["parsedColor"] = firstColor;
  return {
    ...feature,
    color: overridden || firstColor === null ? feature.color : firstColor,
    metadata: { ...feature.metadata, snapgene: nextSnapgene },
  };
}

/** An origin-crossing wrap whose two surviving pieces still meet at the origin. */
function stillWraps(pieces: readonly DetachedPiece[], moleculeLength: number): boolean {
  if (pieces.length !== 2) return false;
  const [first, second] = pieces;
  if (first === undefined || second === undefined) return false;
  const lengthArm = first.segment.end === moleculeLength;
  const originArm = second.segment.start === 0;
  const secondLengthArm = second.segment.end === moleculeLength;
  const firstOriginArm = first.segment.start === 0;
  return (lengthArm && originArm) || (secondLengthArm && firstOriginArm);
}

/**
 * An insertion at the origin falls inside a circular wrap, but touches neither
 * stored arm's boundary, so subtraction alone sees no overlap. Demoting the
 * wrap to a join makes the splice shift the arms instead of extending the
 * length arm over the pasted bases.
 */
function demoteWrapForOriginInsert(
  feature: Feature,
  blockStart: number,
  blockEnd: number,
  moleculeLength: number,
): boolean {
  return (
    feature.location.kind === "circular-wrap" &&
    blockStart === blockEnd &&
    (blockStart === 0 || blockStart === moleculeLength)
  );
}

function locationAfterDetach(
  feature: Feature,
  pieces: readonly DetachedPiece[],
  demoteWrap: boolean,
  moleculeLength: number,
): Feature["location"] {
  const segments = pieces.map((piece) => piece.segment);
  if (
    feature.location.kind === "circular-wrap" &&
    !demoteWrap &&
    stillWraps(pieces, moleculeLength)
  ) {
    return { kind: "circular-wrap", segments };
  }
  if (segments.length === 1) {
    return { kind: "single", segments: [segments[0] as FeatureSegment] };
  }
  return { kind: "joined", segments };
}

function detachedFeatureEdit(
  feature: Feature,
  blockStart: number,
  blockEnd: number,
  moleculeLength: number,
): MutationOperation | null {
  const demoteWrap = demoteWrapForOriginInsert(feature, blockStart, blockEnd, moleculeLength);
  const { pieces, changed } = segmentsOutsideBlock(
    feature.location.segments,
    blockStart,
    blockEnd,
    descendingSegments(feature),
  );
  if (!changed && !demoteWrap) return null;
  if (pieces.length === 0) {
    return { kind: "remove-feature", featureId: feature.id };
  }
  return {
    kind: "update-feature",
    featureId: feature.id,
    feature: {
      ...(changed ? detachedFeatureMetadata(feature, pieces) : feature),
      location: locationAfterDetach(feature, pieces, demoteWrap, moleculeLength),
    },
  };
}

/**
 * Detach every recipient feature from the block an annotated paste occupies.
 *
 * Core's splice remap extends a spanning feature over inserted bases, and maps
 * a feature inside a replaced span onto the replacement, which is right for
 * plain typing. Pasting an annotated block is different: the pasted annotation
 * owns those bases, so the recipient feature must stop at the block and resume
 * after it, exactly as one annotation split in two. The edits run before the
 * splice in the same compound operation, so the splice then shifts the
 * right-hand piece past the pasted bases. A feature wholly covered by the block
 * is removed, since nothing of it survives.
 *
 * A circular wrap that gains a third piece cannot stay a wrap, and an
 * insertion at the origin touches no stored arm; both degrade to a join so the
 * pasted bases stay outside the recipient.
 */
export function detachFeatureEditsForPaste(
  document: MoleculeDocument,
  blockStart: number,
  blockEnd: number,
): readonly MutationOperation[] {
  const edits: MutationOperation[] = [];
  for (const feature of document.features) {
    const edit = detachedFeatureEdit(feature, blockStart, blockEnd, document.residues.length);
    if (edit !== null) edits.push(edit);
  }
  return edits;
}
