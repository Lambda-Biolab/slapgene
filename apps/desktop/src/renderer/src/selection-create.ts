/**
 * New file from the active selection.
 *
 * The rule is deliberately literal: the extracted residues are exactly the
 * selected bases, and an annotation survives only when it lies wholly inside
 * the range. A feature that crosses either boundary is dropped rather than
 * clipped or extended, and a primer survives when its binding sequence occurs
 * inside the extracted residues on either strand, because a core primer stores
 * no coordinates to check. A whole circular molecule is searched across the
 * origin; any proper fragment is linear. A whole-molecule copy keeps the
 * source binding metadata, while any other fragment drops its source
 * coordinates so the retained sequence is re-derived instead of pointing at
 * the old molecule. The dialog states this rule; this module is the one place
 * that decides it.
 *
 * Translation records, edit markers and History are not carried over: they
 * describe the source molecule's lifecycle, not the extracted fragment.
 */
import {
  isRangeSpan,
  type Feature,
  type JsonObject,
  type JsonValue,
  type MoleculeDocument,
  type Primer,
  type Span,
} from "@slapgene/core";

import type { CreateDocumentPayload } from "../../shared/ipc";

export interface SelectionCreateSummary {
  /** The extracted half-open range in source coordinates. */
  readonly start: number;
  readonly end: number;
  readonly length: number;
  readonly topology: "linear" | "circular";
  readonly keptFeatures: number;
  readonly droppedFeatures: number;
  readonly keptPrimers: number;
  readonly droppedPrimers: number;
}

export type SelectionCreateResult =
  | {
      readonly ok: true;
      readonly payload: CreateDocumentPayload;
      readonly summary: SelectionCreateSummary;
    }
  | {
      readonly ok: false;
      readonly code: "no-document" | "empty-selection" | "multi-range";
      readonly message: string;
    };

function shifted(feature: Feature, start: number): Feature {
  return {
    ...feature,
    location: {
      ...feature.location,
      segments: feature.location.segments.map((segment) => ({
        start: segment.start - start,
        end: segment.end - start,
      })),
    },
  };
}

function featureInside(feature: Feature, start: number, end: number): boolean {
  return feature.location.segments.every((segment) => segment.start >= start && segment.end <= end);
}

/**
 * A primer has no stored binding site in the core contract, so "inside the
 * range" can only mean its own binding sequence occurs in the extracted
 * residues. The chemistry is the caller's: this checks the exact sequence on
 * the forward strand and its reverse complement, using the pairing the source
 * document already declares. An RNA document DNA-primer mismatch is simply not
 * found, which drops the primer instead of inventing a site.
 */
function primerInside(primer: Primer, residues: string, circular: boolean): boolean {
  if (primer.sequence.length > residues.length) return false;
  // A whole circular molecule has no ends, so a site may cross the origin.
  // A proper fragment is linear, so its ends are real boundaries.
  const search = circular
    ? `${residues}${residues.slice(0, primer.sequence.length - 1)}`
    : residues;
  if (search.includes(primer.sequence)) return true;
  // Complement per residue without importing a science calculation: the two
  // strands of a DNA document are complements, and a reverse-complement match
  // is a match on the other strand.
  const complement: Readonly<Record<string, string>> = Object.freeze({
    A: "T",
    C: "G",
    G: "C",
    T: "A",
    U: "A",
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
  });
  let reverseComplement = "";
  for (const base of primer.sequence.split("").reverse()) {
    const paired = complement[base];
    if (paired === undefined) return false;
    reverseComplement += paired;
  }
  return search.includes(reverseComplement);
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwnKey(record: JsonObject, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function hasBindingSite(record: JsonObject): boolean {
  return hasOwnKey(record, "bindingSite") || hasOwnKey(record, "bindingSites");
}

/** SnapGene keeps coordinates in either binding key or in the raw XML fast path. */
function hasSnapgeneBinding(snapgene: JsonObject | null): boolean {
  if (snapgene === null) return false;
  return hasBindingSite(snapgene) || hasOwnKey(snapgene, "rawXml");
}

function stripSnapgeneBinding(metadata: Record<string, JsonValue>, snapgene: JsonObject): void {
  const nextSnapgene = { ...snapgene };
  delete nextSnapgene["bindingSite"];
  delete nextSnapgene["bindingSites"];
  delete nextSnapgene["rawXml"];
  if (Object.keys(nextSnapgene).length === 0) delete metadata["snapgene"];
  else metadata["snapgene"] = nextSnapgene;
}

/**
 * Remove source-coordinate binding metadata from a primer carried into a
 * fragment that is not the whole source molecule.
 *
 * A core primer has no coordinate field, but the SnapGene codec keeps its
 * original `BindingSite` (and the raw XML that carries it) in metadata. Those
 * coordinates describe the source molecule: after slicing and re-basing they
 * would point at the wrong bases or outside the new bounds, and the `.dna`
 * writer's raw-XML fast path would re-emit them unchanged. Dropping just the
 * coordinate-bearing keys keeps the primer's identity and lets every reader
 * and writer derive the site from the retained sequence.
 */
function withoutSourceBinding(primer: Primer): Primer {
  const snapgeneValue = primer.metadata["snapgene"];
  const snapgene = isJsonObject(snapgeneValue) ? snapgeneValue : null;
  const snapgeneBinding = hasSnapgeneBinding(snapgene);
  if (!hasBindingSite(primer.metadata) && !snapgeneBinding) return primer;

  const metadata = { ...primer.metadata };
  delete metadata["bindingSite"];
  delete metadata["bindingSites"];
  if (snapgene !== null && snapgeneBinding) stripSnapgeneBinding(metadata, snapgene);
  return { ...primer, metadata };
}

/**
 * The creation History node for a selection, or null when its recorded range
 * is not wholly inside the source document. A clamped span still extracts the
 * available bases, but its recorded input is not the actual source mapping, so
 * no History event is invented for it.
 */
function selectionCreation(
  document: MoleculeDocument,
  range: Span,
  start: number,
  end: number,
  topology: "linear" | "circular",
): NonNullable<CreateDocumentPayload["creation"]> | null {
  const mappingKnown =
    Number.isSafeInteger(range.start) &&
    Number.isSafeInteger(range.end) &&
    range.start >= 0 &&
    range.end <= document.residues.length;
  if (!mappingKnown) return null;
  return {
    label: "New File from Selection",
    parameters: {
      operation: "new-file-from-selection",
      sourceDocumentId: document.documentId,
      sourceDocumentName: document.name,
      sourceRevision: document.revision,
      sourceMolecule: document.molecule,
      sourceTopology: document.topology,
      start,
      end,
      length: end - start,
      topology,
    },
  };
}

/**
 * Build the create payload for a selection, or refuse it by name.
 *
 * A full-molecule selection keeps the source topology; any proper sub-range is
 * linear because the fragment no longer closes on itself.
 */
export function createPayloadFromSelection(
  document: MoleculeDocument | null,
  spans: readonly Span[],
  name: string,
): SelectionCreateResult {
  if (document === null) {
    return {
      ok: false,
      code: "no-document",
      message: "Open a document and select a range before creating a file from the selection",
    };
  }
  const ranges = spans.filter(isRangeSpan);
  if (ranges.length === 0) {
    return {
      ok: false,
      code: "empty-selection",
      message:
        "The selection is empty; select a contiguous range of bases in the Sequence or Map view first",
    };
  }
  if (ranges.length > 1) {
    return {
      ok: false,
      code: "multi-range",
      message: `The selection has ${String(ranges.length)} ranges; New File from Selection copies one contiguous range, so select a single range first`,
    };
  }
  const range = ranges[0];
  if (range === undefined) {
    return {
      ok: false,
      code: "empty-selection",
      message: "The selection is empty; select a contiguous range of bases first",
    };
  }
  const start = range.start;
  const end = Math.min(range.end, document.residues.length);
  if (end <= start) {
    return {
      ok: false,
      code: "empty-selection",
      message: "The selection is empty; select a contiguous range of bases first",
    };
  }

  const residues = document.residues.slice(start, end);
  const wholeMolecule = start === 0 && end === document.residues.length;
  const topology = wholeMolecule ? document.topology : "linear";
  const kept = document.features.filter((feature) => featureInside(feature, start, end));
  const keptPrimers = document.primers.filter((primer) =>
    primerInside(primer, residues, wholeMolecule && document.topology === "circular"),
  );
  // Whole-molecule coordinates do not move; any other fragment changes the
  // molecule's bounds or re-bases them, so a stored source site cannot be kept.
  const primers = wholeMolecule ? keptPrimers : keptPrimers.map(withoutSourceBinding);

  const length = end - start;
  const creation = selectionCreation(document, range, start, end, topology);

  return {
    ok: true,
    payload: {
      name,
      molecule: document.molecule,
      topology,
      residues,
      features: kept.map((feature) => shifted(feature, start)),
      primers,
      provenance: [
        {
          id: `selection:${document.documentId}:${String(start)}-${String(end)}`,
          source: "new-file-from-selection",
          timestamp: null,
          detail: {
            sourceDocumentId: document.documentId,
            sourceMolecule: document.molecule,
            start,
            end,
          },
        },
      ],
      ...(creation === null ? {} : { creation }),
    },
    summary: {
      start,
      end,
      length,
      topology,
      keptFeatures: kept.length,
      droppedFeatures: document.features.length - kept.length,
      keptPrimers: primers.length,
      droppedPrimers: document.primers.length - primers.length,
    },
  };
}
