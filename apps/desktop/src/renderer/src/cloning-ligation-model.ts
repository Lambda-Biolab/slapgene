/**
 * Insert Fragment and Linear Ligation model (Actions ▸ Insert Fragment… and
 * Actions ▸ Linear Ligation…).
 *
 * The wizard assembles a fragment list: in insert mode a circular vector opened
 * at the two chosen cuts plus one or more inserts in declared order; in linear
 * mode the inserts alone. Every product, junction and refusal comes from
 * `@slapgene/science`: `cloning-digest` supplies the vector cuts and the ends a
 * created fragment document was cut with, and `cloning-ligation` joins the
 * declared fragments or refuses by junction. This module computes no cut or
 * junction. The one sequence it derives is a reverse row's top strand: the
 * fragment is a molecule, not a flat span, so its new top strand is the old
 * bottom strand across both overhangs, which is pydna's `Dseqrecord.rc()` and
 * not the reverse complement of the document's residues alone.
 *
 * An insert document created by Actions ▸ Digest into Fragments… records its
 * source document, enzymes and raw fragment boundaries in its provenance. The
 * wizard reads those ends by re-running `cloning-digest` on that still-open
 * source and taking the science's own end chemistry for the recorded fragment.
 * A record supplies ends only for the fragment whose residues the document
 * still carries: the first record that matches wins, an edited document or a
 * record inherited from an earlier digest of another source cannot, and a
 * document that claims a cut refuses by name rather than falling back to blunt
 * ends. A plain sequence document declares no overhang, so its ends are blunt.
 *
 * Feature remapping translates every source feature into product coordinates:
 * the vector's whole-molecule annotation covers the whole construct, a vector
 * feature inside the surviving arc moves with it, and an insert's feature moves
 * by its offset (mirrored and strand-flipped for a reverse insert). A feature
 * the product cannot represent, or two features sharing an id, refuse creation
 * by name; nothing is dropped silently.
 */
import {
  editReverseComplement,
  featureIssues,
  remapProjectedFeature,
  type Feature,
  type JsonObject,
  type MoleculeDocument,
} from "@slapgene/core";
import {
  ScienceHandlerRejection,
  reverseComplement,
  runCloningDigest,
  runCloningLigation,
  runCloningLigationWithJunctions,
  type DnaEnd,
  type EnzymeDefinition,
  type LigationFragment,
  type LigationJunctionMetadata,
} from "@slapgene/science";

import { createPayloadFromProduct, type ScienceProduct } from "../../shared/document-creation";
import type { CreateDocumentPayload } from "../../shared/ipc";
import type {
  AssemblyOrientation,
  JunctionEvidenceProjection,
  JunctionTerminalSide,
} from "./assembly-contracts";
import {
  formatPosition,
  survivingFragments,
  type DeleteFragmentCutRow,
} from "./delete-fragment-model";
import { modulo } from "./annotation-remap";
import { buildDigestFragmentRows, selectedEnzymeDefinitions } from "./enzyme-model";

const BLUNT_END: DnaEnd = { kind: "blunt", sequence: "" };

/** The selected vector source with its declared orientation applied. */
export function orientedVectorDocument(
  source: MoleculeDocument,
  orientation: "+" | "-",
): MoleculeDocument {
  if (orientation === "+") return source;
  const outcome = editReverseComplement(source, { kind: "whole" });
  if (outcome.residues === source.residues && outcome.features === source.features) return source;
  // Core's whole-document reverse complement transforms residues, features,
  // translations and edit markers; identity, topology and provenance stay those
  // of the opened source. Primers keep their stored records and the adapter
  // reports any whose binding no longer verifies, rather than guessing one.
  return {
    ...source,
    residues: outcome.residues,
    features: outcome.features,
    translations: outcome.translations,
    editMarkers: outcome.editMarkers,
  };
}

export type CloningLigationMode = "insert-fragment" | "linear-ligation";
export type InsertOrientation = "forward" | "reverse";

export interface CloningInsertRow {
  /** Selection identity of the row, stable while the dialog is open. */
  readonly id: string;
  /** The selected open document, or null while the row is still empty. */
  readonly documentId: string | null;
  readonly orientation: InsertOrientation;
  /**
   * Optional restriction cuts that bound the source fragment to insert, in
   * check order: first cut then second cut. Empty or absent inserts the whole
   * selected source document, exactly as before this selection existed.
   */
  readonly sourceCutIds?: readonly string[];
}

/** The digest facts of the source fragment a row inserts, when one is selected. */
export interface InsertSourceFragmentChoice {
  /** Stable identity of this directed cut pair within the source digest. */
  readonly key: string;
  readonly firstCutId: string;
  readonly secondCutId: string;
  /** 0-based science cut and raw digest boundaries. */
  readonly start: number;
  readonly end: number;
  readonly length: number;
  /** `HpyCH4V (97) → HpyCH4V (148)`. */
  readonly cutsLabel: string;
  /** `97–147` or `97–147, wraps origin`. */
  readonly spanLabel: string;
  /** The digest's already-resolved prepared ends, as display labels. */
  readonly leftEndLabel: string;
  readonly rightEndLabel: string;
}

/**
 * The restriction cuts and digest fragments a selected source offers for the
 * session's enzymes. This is the dialog's option list, not a product claim: an
 * empty list keeps the whole source, and the reason is stated by the caller.
 */
export interface InsertSourceOptions {
  readonly cuts: readonly DeleteFragmentCutRow[];
  readonly fragments: readonly InsertSourceFragmentChoice[];
  readonly wholeLength: number;
  readonly refusal: { readonly code: string; readonly message: string } | null;
}

export interface ResolvedInsert {
  readonly rowId: string;
  readonly documentId: string;
  readonly documentName: string;
  readonly orientation: InsertOrientation;
  readonly length: number;
  readonly leftEndLabel: string;
  readonly rightEndLabel: string;
  /** The selected source fragment's digest facts, or null for a whole source. */
  readonly sourceFragment: {
    readonly start: number;
    readonly end: number;
    readonly length: number;
    readonly cutsLabel: string;
  } | null;
}

export interface CloningLigationProduct {
  readonly residues: string;
  readonly length: number;
  readonly topology: "linear" | "circular";
}

export interface CloningLigationAnalysis {
  readonly mode: CloningLigationMode;
  /** The digest's cuts for the session's enzymes; empty in linear mode. */
  readonly cuts: readonly DeleteFragmentCutRow[];
  readonly vector: {
    readonly name: string;
    readonly length: number;
    /** The two check-ordered cut labels the vector opens at. */
    readonly cutsLabel: string;
    /** The kept arc's already-resolved prepared ends, as display labels. */
    readonly leftEndLabel: string;
    readonly rightEndLabel: string;
  } | null;
  readonly inserts: readonly ResolvedInsert[];
  readonly product: CloningLigationProduct | null;
  /** `cloning-ligation`'s own junction offsets, in its own coordinates. */
  readonly junctions: readonly number[];
  /**
   * Reporting-only metadata for the joins of a successful ligation: the two
   * prepared ends each join united, whether the join is the explicit circular
   * closing join, and its measured offset. Carried solely so the read-only
   * junction-evidence facade can report the ends the science already checked;
   * empty on any refusal, where there is no successful check branch.
   */
  readonly junctionEnds: readonly LigationJunctionMetadata[];
  readonly payload: CreateDocumentPayload | null;
  readonly name: string | null;
  readonly history: {
    readonly label: string;
    readonly parameters: JsonObject;
  } | null;
  readonly features: { readonly kept: number } | null;
  readonly refusal: { readonly code: string; readonly message: string } | null;
}

interface AnalysisBase {
  readonly mode: CloningLigationMode;
  readonly cuts: readonly DeleteFragmentCutRow[];
  readonly vector: CloningLigationAnalysis["vector"];
  readonly inserts: readonly ResolvedInsert[];
}

function base(
  mode: CloningLigationMode,
  cuts: readonly DeleteFragmentCutRow[] = [],
  vector: CloningLigationAnalysis["vector"] = null,
  inserts: readonly ResolvedInsert[] = [],
): AnalysisBase {
  return { mode, cuts, vector, inserts };
}

function refused(context: AnalysisBase, code: string, message: string): CloningLigationAnalysis {
  return {
    ...context,
    product: null,
    junctions: [],
    junctionEnds: [],
    payload: null,
    name: null,
    history: null,
    features: null,
    refusal: { code, message },
  };
}

function templateOf(document: MoleculeDocument) {
  return {
    kind: "sequence" as const,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    residues: document.residues,
  };
}

function endLabel(end: DnaEnd): string {
  return end.kind === "blunt" ? "blunt" : `${end.kind} ${end.sequence}`;
}

/**
 * The top strand of the same double-stranded fragment read from its other end.
 *
 * The document's residues are the fragment's top strand between the two cuts,
 * but a sticky end offsets the complementary strand from that span, so the
 * reversed molecule's top strand is not the reverse complement of the residues
 * alone. The new top strand is the old bottom strand: a 5' left overhang is the
 * residues' prefix (trim it), a 3' left overhang lies left of the residues
 * (prepend its complement), a 3' right overhang is the residues' suffix (trim
 * it), and a 5' right overhang lies right of the residues (append its
 * complement). The result is exactly pydna's `Dseqrecord.rc()` top strand.
 */
function reversedResidues(residues: string, leftEnd: DnaEnd, rightEnd: DnaEnd): string {
  const prefix = leftEnd.kind === "3'" ? reverseComplement(leftEnd.sequence) : "";
  const suffix = rightEnd.kind === "5'" ? reverseComplement(rightEnd.sequence) : "";
  const body = residues.slice(
    leftEnd.kind === "5'" ? leftEnd.sequence.length : 0,
    residues.length - (rightEnd.kind === "3'" ? rightEnd.sequence.length : 0),
  );
  return reverseComplement(`${prefix}${body}${suffix}`);
}

function isWholeMolecule(feature: Feature, size: number): boolean {
  return (
    feature.location.segments.length === 1 &&
    feature.location.segments[0]?.start === 0 &&
    feature.location.segments[0]?.end === size
  );
}

interface MappedInsert {
  readonly document: MoleculeDocument;
  /**
   * The insert's own features in its residues' coordinates. A whole document
   * contributes its stored features; a selected source fragment contributes
   * only the source annotations clipped to that fragment.
   */
  readonly features: readonly Feature[];
  readonly length: number;
  /** Product offset where this insert's first residue lands. */
  readonly start: number;
  readonly reversed: boolean;
}

interface FeatureMapOk {
  readonly ok: true;
  readonly features: readonly Feature[];
  readonly kept: number;
}
interface FeatureMapRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

type VectorFeatureMap = { readonly feature: Feature } | { readonly unrepresentable: string };

/** One vector feature in product coordinates, or the name the product cannot carry. */
function mapVectorFeature(
  feature: Feature,
  topology: "linear" | "circular",
  size: number,
  vectorStart: number,
  vectorLength: number,
  productLength: number,
): VectorFeatureMap {
  if (topology === "circular" && isWholeMolecule(feature, size)) {
    // The annotation covers the source molecule, so it covers the whole
    // construct; a rotation or an inserted fragment must not clip it.
    return {
      feature: {
        ...feature,
        location: { kind: "single", segments: [{ start: 0, end: productLength }] },
      },
    };
  }
  const pieces: { readonly start: number; readonly end: number }[] = [];
  let exact = true;
  for (const segment of feature.location.segments) {
    const length = segment.end - segment.start;
    const mappedStart = modulo(segment.start - vectorStart, size);
    if (length <= 0 || mappedStart + length > vectorLength) {
      // The segment leaves the kept vector arc; refuse rather than clip it.
      exact = false;
      continue;
    }
    pieces.push({ start: mappedStart, end: mappedStart + length });
  }
  const decision = remapProjectedFeature({
    policy: "refuse",
    template: feature.location.kind,
    pieces,
    exact,
    productLength,
  });
  if (decision.kind !== "keep") return { unrepresentable: feature.name };
  return { feature: { ...feature, location: decision.location } };
}

function mapVectorFeatures(
  vectorDocument: MoleculeDocument,
  vectorStart: number | null,
  vectorLength: number,
  productLength: number,
): { readonly features: readonly Feature[]; readonly unrepresentable: readonly string[] } {
  const features: Feature[] = [];
  const unrepresentable: string[] = [];
  if (vectorStart === null) return { features, unrepresentable };
  const size = vectorDocument.residues.length;
  for (const feature of vectorDocument.features) {
    const mapped = mapVectorFeature(
      feature,
      vectorDocument.topology,
      size,
      vectorStart,
      vectorLength,
      productLength,
    );
    if ("unrepresentable" in mapped) unrepresentable.push(mapped.unrepresentable);
    else features.push(mapped.feature);
  }
  return { features, unrepresentable };
}

/** Strand after a reverse insert; a forward insert keeps its own strand. */
function insertStrand(insert: MappedInsert, feature: Feature): Feature["strand"] {
  if (!insert.reversed) return feature.strand;
  return feature.strand === "forward" ? "reverse" : "forward";
}

function mapInsertFeature(
  insert: MappedInsert,
  feature: Feature,
  length: number,
  productLength: number,
): VectorFeatureMap {
  if (feature.location.kind === "circular-wrap") {
    return { unrepresentable: feature.name };
  }
  const pieces = feature.location.segments
    .map((segment) =>
      insert.reversed
        ? {
            start: insert.start + (length - segment.end),
            end: insert.start + (length - segment.start),
          }
        : { start: insert.start + segment.start, end: insert.start + segment.end },
    )
    .sort((left, right) => left.start - right.start);
  const decision = remapProjectedFeature({
    policy: "refuse",
    template: feature.location.kind,
    pieces,
    exact: true,
    productLength,
  });
  if (decision.kind !== "keep") return { unrepresentable: feature.name };
  return {
    feature: {
      ...feature,
      strand: insertStrand(insert, feature),
      location: decision.location,
    },
  };
}

function mapInsertFeatures(
  inserts: readonly MappedInsert[],
  productLength: number,
): {
  readonly features: readonly Feature[];
  readonly unrepresentable: readonly string[];
} {
  const features: Feature[] = [];
  const unrepresentable: string[] = [];
  for (const insert of inserts) {
    for (const feature of insert.features) {
      const mapped = mapInsertFeature(insert, feature, insert.length, productLength);
      if ("unrepresentable" in mapped) unrepresentable.push(mapped.unrepresentable);
      else features.push(mapped.feature);
    }
  }
  return { features, unrepresentable };
}

/** Refuse when two features share an id or core rejects a mapped location. */
function validateMappedFeatures(
  features: readonly Feature[],
  productLength: number,
  topology: "linear" | "circular",
): FeatureMapRefusal | null {
  const ids = new Set<string>();
  for (const feature of features) {
    if (ids.has(feature.id)) {
      return {
        ok: false,
        code: "cloning.ligation.feature-id",
        message:
          `Two source features share the id ${JSON.stringify(feature.id)} (${JSON.stringify(feature.name)}); ` +
          "the product cannot keep both, so it is refused by name",
      };
    }
    ids.add(feature.id);
    const first = featureIssues(feature, productLength, topology, `features[${feature.id}]`).find(
      (issue) => issue.severity === "error",
    );
    if (first !== undefined) {
      return {
        ok: false,
        code: "cloning.ligation.feature-unrepresentable",
        message: `Feature ${JSON.stringify(feature.name)} cannot be represented on the product: ${first.message}`,
      };
    }
  }
  return null;
}

function mapFeatures(
  vectorDocument: MoleculeDocument,
  vectorStart: number | null,
  vectorLength: number,
  inserts: readonly MappedInsert[],
  productLength: number,
  topology: "linear" | "circular",
): FeatureMapOk | FeatureMapRefusal {
  const vector = mapVectorFeatures(vectorDocument, vectorStart, vectorLength, productLength);
  const inserted = mapInsertFeatures(inserts, productLength);
  const unrepresentable = [...vector.unrepresentable, ...inserted.unrepresentable];

  if (unrepresentable.length > 0) {
    return {
      ok: false,
      code: "cloning.ligation.feature-unrepresentable",
      message:
        `The product cannot represent ${unrepresentable.map((name) => JSON.stringify(name)).join(", ")}; ` +
        "a feature that crosses a junction in a way a location cannot express refuses the product instead of being dropped",
    };
  }

  const features = [...vector.features, ...inserted.features];
  const refusal = validateMappedFeatures(features, productLength, topology);
  if (refusal !== null) return refusal;
  return { ok: true, features, kept: features.length };
}

interface ResolvedEndsOk {
  readonly ok: true;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
}
interface ResolvedEndsRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
}

interface DigestProvenance {
  readonly start: number;
  readonly end: number;
  readonly sourceId: string;
  readonly enzymeNames: readonly string[];
}

/** The digest provenance fields, or null when any is missing or the wrong type. */
function digestProvenance(record: MoleculeDocument["provenance"][number]): DigestProvenance | null {
  const detail = record.detail;
  const start = detail["start"];
  const end = detail["end"];
  const sourceId = detail["sourceDocumentId"];
  const enzymeNames = detail["enzymes"];
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    typeof sourceId !== "string" ||
    !Array.isArray(enzymeNames) ||
    enzymeNames.some((name) => typeof name !== "string")
  ) {
    return null;
  }
  return { start, end, sourceId, enzymeNames: enzymeNames as readonly string[] };
}

/**
 * The ends one digest record names, or the reason it cannot supply them.
 *
 * A record is authoritative only for the fragment it names *and* whose
 * residues the document still carries: the ends are a property of the
 * molecule, so a same-length edit makes the recorded overhangs false, and a
 * record inherited from another source may describe a span this document
 * never had.
 */
function endsFromDigestRecord(
  document: MoleculeDocument,
  provenance: DigestProvenance,
  documents: readonly MoleculeDocument[],
  sourceDocumentName: string,
): ResolvedEndsOk | ResolvedEndsRefusal {
  const { start, end, sourceId, enzymeNames: names } = provenance;
  const source = documents.find((candidate) => candidate.documentId === sourceId);
  if (source === undefined) {
    return {
      ok: false,
      code: "cloning.ligation.insert-source",
      message:
        `Insert ${JSON.stringify(document.name)} was cut from ${JSON.stringify(sourceDocumentName)}, ` +
        "which is not open; its fragment ends cannot be read, so open the source or digest the ends again",
    };
  }
  const enzymes: readonly EnzymeDefinition[] = selectedEnzymeDefinitions(names);
  if (enzymes.length !== new Set(names).size) {
    return {
      ok: false,
      code: "cloning.ligation.insert-enzymes",
      message:
        `Insert ${JSON.stringify(document.name)} records enzymes that are not in the shipped catalog ` +
        `(${names.join(", ")}), so its fragment ends cannot be read`,
    };
  }
  let digest;
  try {
    digest = runCloningDigest({ enzymes }, [templateOf(source)]);
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
  const fragment = digest.fragments.find(
    (candidate) =>
      candidate.start === start &&
      candidate.end === end &&
      candidate.length === document.residues.length,
  );
  if (fragment === undefined) {
    return {
      ok: false,
      code: "cloning.ligation.insert-ends",
      message:
        `Insert ${JSON.stringify(document.name)} no longer matches a ${String(start)}-${String(end)} ` +
        `fragment of ${JSON.stringify(source.name)} cut with ${names.join("+")}; its ends cannot be read`,
    };
  }
  if (fragment.residues.toUpperCase() !== document.residues.toUpperCase()) {
    return {
      ok: false,
      code: "cloning.ligation.insert-ends",
      message:
        `Insert ${JSON.stringify(document.name)} is recorded as the ${String(start)}-${String(end)} fragment of ` +
        `${JSON.stringify(source.name)} cut with ${names.join("+")}, but its residues are not that fragment's; ` +
        `the record's ${endLabel(fragment.leftEnd)} and ${endLabel(fragment.rightEnd)} ends belong to the fragment, ` +
        "not to this molecule, so they cannot be read",
    };
  }
  return { ok: true, leftEnd: fragment.leftEnd, rightEnd: fragment.rightEnd };
}

/**
 * The ends a created fragment document was cut with.
 *
 * A document created by the digest dialog carries the digest's source id,
 * enzymes and raw fragment boundaries. Re-digesting that source with the same
 * enzymes is the only place the science states the fragment's end chemistry, so
 * the ends are read from that answer rather than guessed from the residues.
 * The first record whose fragment residues are the document's wins; a document
 * may carry records from an earlier digest workflow, and those describe a
 * different molecule. When no record matches, the first failure is reported
 * rather than falling back to blunt ends, because a document that claims to be
 * a cut fragment must not silently become an uncut one.
 */
function resolveInsertEnds(
  document: MoleculeDocument,
  documents: readonly MoleculeDocument[],
): ResolvedEndsOk | ResolvedEndsRefusal {
  let refusal: ResolvedEndsRefusal | null = null;
  for (const record of document.provenance) {
    if (record.source !== "cloning-digest") continue;
    const provenance = digestProvenance(record);
    if (provenance === null) continue;
    const outcome = endsFromDigestRecord(
      document,
      provenance,
      documents,
      typeof record.detail["sourceDocumentName"] === "string"
        ? record.detail["sourceDocumentName"]
        : "another document",
    );
    if (outcome.ok) return outcome;
    refusal ??= outcome;
  }
  if (refusal !== null) return refusal;
  // A plain sequence carries no cut at its termini: the science sees a blunt
  // end, and the row says so.
  return { ok: true, leftEnd: BLUNT_END, rightEnd: BLUNT_END };
}

function cutRows(
  cuts: readonly { readonly enzyme: string; readonly cut: number }[],
  topology: "linear" | "circular",
  size: number,
): readonly DeleteFragmentCutRow[] {
  return cuts.map((site) => ({
    id: `${site.enzyme}:${String(site.cut)}`,
    enzyme: site.enzyme,
    cut: site.cut,
    // A Type IIS cut on a circle may sit before the origin or past one turn;
    // fold only the 1-based display position, keeping the raw cut for science.
    position: (topology === "circular" && size > 0 ? modulo(site.cut, size) : site.cut) + 1,
  }));
}

function cutLabel(cut: DeleteFragmentCutRow): string {
  return `${cut.enzyme} (${formatPosition(cut.position)})`;
}

type InsertSourceDigest =
  | {
      readonly ok: true;
      readonly cuts: readonly DeleteFragmentCutRow[];
      readonly fragments: ReturnType<typeof runCloningDigest>["fragments"];
      readonly topology: "linear" | "circular";
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * `cloning-digest`'s answer for one selected insert source.
 *
 * This is the same operation the vector and the digest dialog already use; it
 * supplies the cuts and the fragments with their explicit ends. Nothing here
 * computes a cut, boundary, residue or end.
 */
function digestInsertSource(
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
): InsertSourceDigest {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "cloning.ligation.insert-molecule",
      message: `Insert source ${JSON.stringify(document.name)} is ${document.molecule.toUpperCase()}; only DNA fragments can be ligated`,
    };
  }
  if (document.residues.length === 0) {
    return {
      ok: false,
      code: "cloning.ligation.insert-empty",
      message: `Insert source ${JSON.stringify(document.name)} has no residues`,
    };
  }
  if (enzymes.length === 0) {
    return {
      ok: false,
      code: "cloning.ligation.no-enzymes",
      message:
        "Choose at least one enzyme for this session (Ctrl+E), then select the two cuts that bound the insert fragment",
    };
  }
  try {
    const digest = runCloningDigest({ enzymes }, [templateOf(document)]);
    return {
      ok: true,
      cuts: cutRows(digest.cuts, digest.topology, document.residues.length),
      fragments: digest.fragments,
      topology: digest.topology,
    };
  } catch (error) {
    if (!(error instanceof ScienceHandlerRejection)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
}

/** The digest fragments bounded by two published cuts, as selectable choices. */
function sourceFragmentChoices(
  digest: Extract<InsertSourceDigest, { readonly ok: true }>,
  size: number,
): readonly InsertSourceFragmentChoice[] {
  const byCut = new Map<number, DeleteFragmentCutRow>();
  for (const cut of digest.cuts) {
    if (!byCut.has(cut.cut)) byCut.set(cut.cut, cut);
  }
  const rows = buildDigestFragmentRows(digest.fragments, digest.topology, size);
  const fragments: InsertSourceFragmentChoice[] = [];
  for (const [index, fragment] of digest.fragments.entries()) {
    const row = rows[index];
    if (row === undefined) continue;
    const first = byCut.get(fragment.start);
    const second = byCut.get(fragment.end);
    // A terminal fragment has only one cut; this selection needs two so the
    // science can publish both prepared ends. A whole source remains available
    // for one-cut and uncut sources.
    if (first === undefined || second === undefined || first.cut === second.cut) continue;
    fragments.push({
      key: `${first.id}>${second.id}`,
      firstCutId: first.id,
      secondCutId: second.id,
      start: fragment.start,
      end: fragment.end,
      length: fragment.length,
      cutsLabel: `${cutLabel(first)} → ${cutLabel(second)}`,
      spanLabel: `${formatPosition(row.startPosition)}–${formatPosition(row.endPosition)}${
        row.wrapped ? ", wraps origin" : ""
      }`,
      leftEndLabel: endLabel(fragment.leftEnd),
      rightEndLabel: endLabel(fragment.rightEnd),
    });
  }
  return fragments;
}

/**
 * The selected source's available cut rows and two-cut fragments.
 *
 * The dialog uses this to offer the source document plus the same digest rows
 * the rest of the restriction workflow uses. It is not a second digest model:
 * every cut, fragment boundary and end is `cloning-digest`'s answer for the
 * session's enzymes.
 */
export function insertSourceOptions(
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
): InsertSourceOptions {
  const digest = digestInsertSource(document, enzymes);
  if (!digest.ok) {
    return {
      cuts: [],
      fragments: [],
      wholeLength: document.residues.length,
      refusal: { code: digest.code, message: digest.message },
    };
  }
  return {
    cuts: digest.cuts,
    fragments: sourceFragmentChoices(digest, document.residues.length),
    wholeLength: document.residues.length,
    refusal: null,
  };
}

/** One half-open source interval, in source coordinates. */
interface SourceSegment {
  readonly start: number;
  readonly end: number;
}

/**
 * The pieces of one source segment that fall inside the selected fragment arc.
 *
 * A circular digest fragment is a directed arc that may cross the source
 * origin, so the same source segment is tested in the adjacent copies of the
 * circle and the intersection is expressed in fragment-local coordinates. The
 * fragment is a linear molecule: its left end is coordinate 0 even when it
 * crosses the source origin.
 */
function fragmentPieces(
  segment: SourceSegment,
  start: number,
  length: number,
  size: number,
  circular: boolean,
): readonly SourceSegment[] {
  if (!circular) {
    const from = Math.max(segment.start, start);
    const to = Math.min(segment.end, start + length);
    return to > from ? [{ start: from - start, end: to - start }] : [];
  }
  const windowStart = modulo(start, size);
  const pieces: SourceSegment[] = [];
  for (const shift of [-size, 0, size]) {
    const from = Math.max(segment.start + shift, windowStart);
    const to = Math.min(segment.end + shift, windowStart + length);
    if (to > from) pieces.push({ start: from - windowStart, end: to - windowStart });
  }
  return pieces;
}

function featureLength(feature: Feature): number {
  return feature.location.segments.reduce(
    (total, segment) => total + (segment.end - segment.start),
    0,
  );
}

/**
 * Clip stored source annotations to the selected digest fragment.
 *
 * This is the same core `clip` policy the other cloning wizards use: a feature
 * that crosses a fragment boundary keeps the bases the fragment retains, a
 * feature wholly outside it is not carried (truthful, because it is not in the
 * selected fragment), and a feature that intersects but cannot be represented
 * is refused by name instead of being dropped. No new biology is derived here:
 * the fragment residues and ends are the digest's, and the feature projection
 * is coordinate mapping over them.
 */
function clipFragmentFeatures(
  document: MoleculeDocument,
  start: number,
  length: number,
  topology: "linear" | "circular",
): { readonly features: readonly Feature[]; readonly unrepresentable: readonly string[] } {
  const size = document.residues.length;
  const circular = topology === "circular";
  const features: Feature[] = [];
  const unrepresentable: string[] = [];
  for (const feature of document.features) {
    const pieces: SourceSegment[] = [];
    for (const segment of feature.location.segments) {
      pieces.push(...fragmentPieces(segment, start, length, size, circular));
    }
    if (pieces.length === 0) continue;
    pieces.sort((left, right) => left.start - right.start);
    const exact =
      pieces.reduce((total, piece) => total + (piece.end - piece.start), 0) ===
      featureLength(feature);
    let decision = remapProjectedFeature({
      policy: "clip",
      template: feature.location.kind,
      pieces,
      exact,
      productLength: length,
    });
    // A source circular-wrap may become a legitimate multi-segment feature in a
    // linear fragment after clipping. Core's wrap template rejects the
    // non-contiguous shape, so the same pieces are retried as a joined location;
    // this preserves the annotation rather than dropping it.
    if (decision.kind === "drop" && pieces.length > 1) {
      decision = remapProjectedFeature({
        policy: "clip",
        template: "joined",
        pieces,
        exact,
        productLength: length,
      });
    }
    if (decision.kind === "keep") {
      features.push({ ...feature, location: decision.location });
    } else {
      unrepresentable.push(feature.name);
    }
  }
  return { features, unrepresentable };
}

function productName(
  mode: CloningLigationMode,
  vectorDocument: MoleculeDocument,
  inserts: readonly ResolvedInsert[],
): string {
  const insertNames = inserts.map((insert) => insert.documentName);
  return mode === "insert-fragment"
    ? `${vectorDocument.name} + ${insertNames.join(" + ")}`
    : `${insertNames.join(" + ")} ligation`;
}

function insertLabel(insert: ResolvedInsert): string {
  return insert.sourceFragment === null
    ? insert.documentName
    : `${insert.documentName} (${insert.sourceFragment.cutsLabel})`;
}

function historyLabel(
  mode: CloningLigationMode,
  vectorDocument: MoleculeDocument,
  inserts: readonly ResolvedInsert[],
  vectorOrientation: "+" | "-",
): string {
  const insertNames = inserts.map((insert) => {
    const name = insertLabel(insert);
    return insert.orientation === "reverse" ? `${name} (reverse)` : name;
  });
  const vectorName =
    vectorOrientation === "-" ? `${vectorDocument.name} (reverse)` : vectorDocument.name;
  return mode === "insert-fragment"
    ? `Insert ${insertNames.join(" + ")} into ${vectorName}`
    : `Ligate ${insertNames.join(" + ")}`;
}

/** One insert entry for the create payload and History parameters. */
function insertParameterFacts(insert: ResolvedInsert): JsonObject {
  const base: JsonObject = {
    documentId: insert.documentId,
    documentName: insert.documentName,
    orientation: insert.orientation,
    length: insert.length,
    leftEnd: insert.leftEndLabel,
    rightEnd: insert.rightEndLabel,
  };
  if (insert.sourceFragment === null) return base;
  return {
    ...base,
    fragment: {
      start: insert.sourceFragment.start,
      end: insert.sourceFragment.end,
      length: insert.sourceFragment.length,
      cuts: [insert.sourceFragment.start, insert.sourceFragment.end],
      label: insert.sourceFragment.cutsLabel,
    },
  };
}

interface OpenedVector {
  readonly cuts: readonly DeleteFragmentCutRow[];
  readonly length: number;
  readonly product: string;
  /** 0-based product offset of the vector's first residue; null in linear mode. */
  readonly start: number | null;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
  readonly cutsLabel: string;
}

interface OpenedVectorOk extends OpenedVector {
  readonly ok: true;
}

interface OpenedVectorRefusal {
  readonly ok: false;
  readonly code: string;
  readonly message: string;
  /** The digest's cuts at the moment of refusal, for the dialog's context. */
  readonly cuts: readonly DeleteFragmentCutRow[];
}

type OpenVectorOutcome = OpenedVectorOk | OpenedVectorRefusal;

const EMPTY_VECTOR: OpenedVectorOk = Object.freeze({
  ok: true,
  cuts: [],
  length: 0,
  product: "",
  start: null,
  leftEnd: BLUNT_END,
  rightEnd: BLUNT_END,
  cutsLabel: "",
});

type CutSelection =
  | {
      readonly ok: true;
      readonly first: DeleteFragmentCutRow;
      readonly second: DeleteFragmentCutRow;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The two checked cuts, or the named reason they do not open the vector. */
function selectVectorCuts(
  cuts: readonly DeleteFragmentCutRow[],
  selectedCutIds: readonly string[],
  size: number,
): CutSelection {
  if (selectedCutIds.length !== 2) {
    return {
      ok: false,
      code: "cloning.ligation.cut-count",
      message: `Select exactly two cuts to open the vector: the fragment between them is removed and the inserts take its place. ${String(
        selectedCutIds.length,
      )} ${selectedCutIds.length === 1 ? "cut is" : "cuts are"} selected`,
    };
  }
  const first = cuts.find((row) => row.id === selectedCutIds[0]);
  const second = cuts.find((row) => row.id === selectedCutIds[1]);
  if (first === undefined || second === undefined) {
    return {
      ok: false,
      code: "cloning.ligation.cut-missing",
      message:
        "One of the selected cuts is no longer in the digest for this enzyme selection; reselect the two cuts",
    };
  }
  if (first.cut === second.cut) {
    return {
      ok: false,
      code: "cloning.ligation.zero-length",
      message: `Both selected cuts are at position ${formatPosition(first.position)}; there is no fragment between them`,
    };
  }
  if (modulo(second.cut - first.cut, size) === 0) {
    return {
      ok: false,
      code: "cloning.ligation.zero-length",
      message: "The selected cuts bound no residues; there is no fragment to replace",
    };
  }
  return { ok: true, first, second };
}

/** Read the kept arc's end chemistry; an empty list cannot reach here. */
function keptEnds(kept: readonly { readonly leftEnd: DnaEnd; readonly rightEnd: DnaEnd }[]): {
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
} {
  const firstKept = kept[0];
  const lastKept = kept[kept.length - 1];
  return {
    leftEnd: firstKept?.leftEnd ?? BLUNT_END,
    rightEnd: lastKept?.rightEnd ?? BLUNT_END,
  };
}

type DigestOutcome =
  | { readonly ok: true; readonly digest: ReturnType<typeof runCloningDigest> }
  | { readonly ok: false; readonly code: string; readonly message: string };

function digestVector(
  vectorDocument: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
): DigestOutcome {
  try {
    return { ok: true, digest: runCloningDigest({ enzymes }, [templateOf(vectorDocument)]) };
  } catch (error) {
    if (!(error instanceof ScienceHandlerRejection)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
}

/** Open the circular vector at its two checked cuts and read the kept arc. */
function openVector(
  vectorDocument: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
  selectedCutIds: readonly string[],
): OpenVectorOutcome {
  if (vectorDocument.topology !== "circular") {
    return {
      ok: false,
      cuts: [],
      code: "cloning.ligation.vector-topology",
      message:
        "Insert Fragment opens a circular vector at two cuts; a linear vector has no circle to close, so this workflow is refused",
    };
  }
  if (enzymes.length === 0) {
    return {
      ok: false,
      cuts: [],
      code: "cloning.ligation.no-enzymes",
      message:
        "Choose at least one enzyme for this session (Ctrl+E), then select the two cuts that open the vector",
    };
  }
  const digested = digestVector(vectorDocument, enzymes);
  if (!digested.ok) return { ...digested, cuts: [] };
  const cuts = cutRows(
    digested.digest.cuts,
    digested.digest.topology,
    vectorDocument.residues.length,
  );
  const selection = selectVectorCuts(cuts, selectedCutIds, vectorDocument.residues.length);
  if (!selection.ok) return { ...selection, cuts };
  const { first, second } = selection;
  const kept = survivingFragments(
    digested.digest.fragments,
    first.cut,
    second.cut,
    digested.digest.topology,
  );
  if (kept === null || kept.length === 0) {
    return {
      ok: false,
      cuts,
      code: "cloning.ligation.no-vector",
      message:
        "The selected cuts would remove the whole molecule; choose two cuts that leave a vector to keep",
    };
  }
  // The vector is the fragments the two cuts keep, assembled in the circle's
  // own order. It is not ligated on its own: the inserts close the circle, and
  // a vector whose ends are not cohesive with each other is exactly what the
  // inserts replace.
  const product = kept.map((fragment) => fragment.residues).join("");
  return {
    ok: true,
    cuts,
    length: product.length,
    product,
    start: second.cut,
    ...keptEnds(kept),
    cutsLabel: `${first.enzyme} ${formatPosition(first.position)} + ${second.enzyme} ${formatPosition(
      second.position,
    )}`,
  };
}

/** Open the oriented vector in insert mode, or leave the line empty in linear mode. */
function openedVectorForMode(
  mode: CloningLigationMode,
  document: MoleculeDocument,
  enzymes: readonly EnzymeDefinition[],
  selectedCutIds: readonly string[],
): OpenVectorOutcome {
  return mode === "insert-fragment"
    ? openVector(document, enzymes, selectedCutIds)
    : { ...EMPTY_VECTOR, ok: true };
}

/** The refusals that need only the active document, before any digest runs. */
function validateLigationDocument(
  mode: CloningLigationMode,
  vectorDocument: MoleculeDocument,
  context: AnalysisBase,
): CloningLigationAnalysis | null {
  if (vectorDocument.molecule !== "dna") {
    return refused(
      context,
      "cloning.ligation.unsupported-molecule",
      `Restriction cloning needs a DNA document; this document is ${vectorDocument.molecule.toUpperCase()}`,
    );
  }
  if (mode === "insert-fragment" && vectorDocument.residues.length === 0) {
    return refused(
      context,
      "cloning.ligation.empty-document",
      "The active document has no residues to assemble",
    );
  }
  const methylation = vectorDocument.methylation;
  if (mode === "insert-fragment" && (methylation.dam || methylation.dcm || methylation.ecoki)) {
    return refused(
      context,
      "cloning.ligation.methylation",
      "cloning-digest cannot model Dam/Dcm/EcoKI blocked cuts, so this document's declared methylation cannot be honoured; clear the flags before assembling a product",
    );
  }
  return null;
}

interface ResolvedInsertRow {
  readonly insert: ResolvedInsert;
  readonly mapped: MappedInsert;
  readonly fragment: LigationFragment;
}

type InsertRowOutcome =
  | ({ readonly ok: true } & ResolvedInsertRow)
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Resolve one declared insert row, or name the reason it cannot join. */
type InsertDocumentOutcome =
  | { readonly ok: true; readonly document: MoleculeDocument }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The row's selected open document, or the row's own named refusal. */
function insertDocumentForRow(
  row: CloningInsertRow,
  index: number,
  documents: readonly MoleculeDocument[],
): InsertDocumentOutcome {
  if (row.documentId === null) {
    return {
      ok: false,
      code: "cloning.ligation.insert-unresolved",
      message: `Select a document for insert ${String(index + 1)}`,
    };
  }
  const document = documents.find((candidate) => candidate.documentId === row.documentId);
  if (document === undefined) {
    return {
      ok: false,
      code: "cloning.ligation.insert-missing",
      message: `Insert ${String(index + 1)} refers to a document that is no longer open; reselect it`,
    };
  }
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "cloning.ligation.insert-molecule",
      message: `Insert ${String(index + 1)} (${JSON.stringify(document.name)}) is ${document.molecule.toUpperCase()}; only DNA fragments can be ligated`,
    };
  }
  if (document.residues.length === 0) {
    return {
      ok: false,
      code: "cloning.ligation.insert-empty",
      message: `Insert ${String(index + 1)} (${JSON.stringify(document.name)}) has no residues`,
    };
  }
  return { ok: true, document };
}

interface InsertPayloadOk {
  readonly ok: true;
  readonly residues: string;
  readonly leftEnd: DnaEnd;
  readonly rightEnd: DnaEnd;
  readonly features: readonly Feature[];
  readonly length: number;
  readonly sourceFragment: ResolvedInsert["sourceFragment"];
}

type InsertPayloadOutcome =
  | InsertPayloadOk
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The original whole-document insertion, including digest-recorded ends. */
function wholeDocumentInsert(
  insertDocument: MoleculeDocument,
  documents: readonly MoleculeDocument[],
): InsertPayloadOutcome {
  const ends = resolveInsertEnds(insertDocument, documents);
  if (!ends.ok) return { ok: false, code: ends.code, message: ends.message };
  return {
    ok: true,
    residues: insertDocument.residues,
    leftEnd: ends.leftEnd,
    rightEnd: ends.rightEnd,
    features: insertDocument.features,
    length: insertDocument.residues.length,
    sourceFragment: null,
  };
}

/**
 * Read one row's selected source cut pair from the existing digest answer.
 *
 * The digest's own fragment supplies the residues, prepared ends and length;
 * core's clip policy supplies the stored annotations that survive the selected
 * source window. No cut, boundary, residue or end is derived here.
 */
function cutSourceInsert(
  insertDocument: MoleculeDocument,
  index: number,
  selectedCutIds: readonly string[],
  enzymes: readonly EnzymeDefinition[],
): InsertPayloadOutcome {
  if (selectedCutIds.length !== 2) {
    return {
      ok: false,
      code: "cloning.ligation.insert-cut-count",
      message:
        `Select exactly two cuts to bound insert ${String(index + 1)}'s source fragment, ` +
        `or both to the whole source. ${String(selectedCutIds.length)} ` +
        `${selectedCutIds.length === 1 ? "cut is" : "cuts are"} selected`,
    };
  }
  const digest = digestInsertSource(insertDocument, enzymes);
  if (!digest.ok) return { ok: false, code: digest.code, message: digest.message };
  const first = digest.cuts.find((cut) => cut.id === selectedCutIds[0]);
  const second = digest.cuts.find((cut) => cut.id === selectedCutIds[1]);
  if (first === undefined || second === undefined) {
    return {
      ok: false,
      code: "cloning.ligation.insert-cut-missing",
      message:
        `One of insert ${String(index + 1)}'s selected source cuts is no longer in the digest ` +
        "for this enzyme selection; reselect the two cuts or use the whole source",
    };
  }
  if (first.cut === second.cut) {
    return {
      ok: false,
      code: "cloning.ligation.insert-zero-length",
      message:
        `Both insert ${String(index + 1)} cuts are at position ${formatPosition(first.position)}; ` +
        "there is no source fragment between them",
    };
  }
  const fragment = digest.fragments.find(
    (candidate) => candidate.start === first.cut && candidate.end === second.cut,
  );
  if (fragment === undefined) {
    return {
      ok: false,
      code: "cloning.ligation.insert-cut-fragment",
      message:
        `Cuts ${cutLabel(first)} and ${cutLabel(second)} do not bound one digest fragment of ` +
        `${JSON.stringify(insertDocument.name)} with the session enzymes; choose the two cuts ` +
        "that bound the fragment to insert, or use the whole source",
    };
  }
  const clipped = clipFragmentFeatures(
    insertDocument,
    fragment.start,
    fragment.length,
    digest.topology,
  );
  if (clipped.unrepresentable.length > 0) {
    return {
      ok: false,
      code: "cloning.ligation.feature-unrepresentable",
      message:
        `The selected source fragment cannot represent ` +
        `${clipped.unrepresentable.map((name) => JSON.stringify(name)).join(", ")}; ` +
        "a source annotation that crosses the fragment boundary in a way a location cannot express " +
        "refuses the product instead of being dropped",
    };
  }
  return {
    ok: true,
    residues: fragment.residues,
    leftEnd: fragment.leftEnd,
    rightEnd: fragment.rightEnd,
    features: clipped.features,
    length: fragment.length,
    sourceFragment: {
      start: fragment.start,
      end: fragment.end,
      length: fragment.length,
      cutsLabel: `${cutLabel(first)} → ${cutLabel(second)}`,
    },
  };
}

function resolveInsertRow(
  row: CloningInsertRow,
  index: number,
  documents: readonly MoleculeDocument[],
  offset: number,
  enzymes: readonly EnzymeDefinition[],
): InsertRowOutcome {
  const found = insertDocumentForRow(row, index, documents);
  if (!found.ok) return found;
  const insertDocument = found.document;

  const selectedCutIds = row.sourceCutIds ?? [];
  const payload =
    selectedCutIds.length === 0
      ? wholeDocumentInsert(insertDocument, documents)
      : cutSourceInsert(insertDocument, index, selectedCutIds, enzymes);
  if (!payload.ok) return { ok: false, code: payload.code, message: payload.message };

  const reversed = row.orientation === "reverse";
  const productResidues = reversed
    ? reversedResidues(payload.residues, payload.leftEnd, payload.rightEnd)
    : payload.residues;
  // Reversing swaps the sides but not the protrusion: the same strand's same
  // 5' or 3' tip moves to the other end, so each label carries over unchanged.
  const productLeftEnd = reversed ? payload.rightEnd : payload.leftEnd;
  const productRightEnd = reversed ? payload.leftEnd : payload.rightEnd;
  return {
    ok: true,
    insert: {
      rowId: row.id,
      documentId: insertDocument.documentId,
      documentName: insertDocument.name,
      orientation: row.orientation,
      length: productResidues.length,
      leftEndLabel: endLabel(productLeftEnd),
      rightEndLabel: endLabel(productRightEnd),
      sourceFragment: payload.sourceFragment,
    },
    mapped: {
      document: insertDocument,
      features: payload.features,
      length: payload.length,
      start: offset,
      reversed,
    },
    fragment: { residues: productResidues, leftEnd: productLeftEnd, rightEnd: productRightEnd },
  };
}

interface ResolvedInsertRows {
  readonly inserts: readonly ResolvedInsert[];
  readonly mappedInserts: readonly MappedInsert[];
  readonly ligationInserts: readonly LigationFragment[];
  readonly offset: number;
}

type InsertRowsOutcome =
  | ({ readonly ok: true } & ResolvedInsertRows)
  | {
      readonly ok: false;
      /** The rows resolved before the failing one, for the refusal context. */
      readonly inserts: readonly ResolvedInsert[];
      readonly code: string;
      readonly message: string;
    };

/** Resolve every declared insert row in order, stopping at the first refusal. */
function resolveInsertRows(
  rows: readonly CloningInsertRow[],
  documents: readonly MoleculeDocument[],
  startOffset: number,
  enzymes: readonly EnzymeDefinition[],
): InsertRowsOutcome {
  const inserts: ResolvedInsert[] = [];
  const mappedInserts: MappedInsert[] = [];
  const ligationInserts: LigationFragment[] = [];
  let offset = startOffset;
  for (const [index, row] of rows.entries()) {
    const resolved = resolveInsertRow(row, index, documents, offset, enzymes);
    if (!resolved.ok) {
      return {
        ok: false,
        inserts,
        code: resolved.code,
        message: resolved.message,
      };
    }
    inserts.push(resolved.insert);
    mappedInserts.push(resolved.mapped);
    ligationInserts.push(resolved.fragment);
    offset += resolved.insert.length;
  }
  return { ok: true, inserts, mappedInserts, ligationInserts, offset };
}

/** The dialog's vector context: the kept arc in insert mode, null in linear mode. */
function vectorContext(
  mode: CloningLigationMode,
  vectorDocument: MoleculeDocument,
  vector: OpenedVector,
): CloningLigationAnalysis["vector"] {
  if (mode !== "insert-fragment") return null;
  return {
    name: vectorDocument.name,
    length: vector.length,
    cutsLabel: vector.cutsLabel,
    leftEndLabel: endLabel(vector.leftEnd),
    rightEndLabel: endLabel(vector.rightEnd),
  };
}

/** Refuse a row count the operation cannot join. */
function insertCountRefusal(
  mode: CloningLigationMode,
  context: AnalysisBase,
  inserts: readonly ResolvedInsert[],
): CloningLigationAnalysis | null {
  const minimum = mode === "insert-fragment" ? 1 : 2;
  if (inserts.length >= minimum) return null;
  return refused(
    context,
    "cloning.ligation.no-inserts",
    mode === "insert-fragment"
      ? "Add at least one insert fragment to close the opened vector"
      : "Add at least two linear fragments to ligate end to end",
  );
}

type LigationOutcome =
  | {
      readonly ok: true;
      readonly output: LigationOutput;
      readonly junctionEnds: readonly LigationJunctionMetadata[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

function ligate(fragments: readonly LigationFragment[], circular: boolean): LigationOutcome {
  try {
    // One invocation reports both the serialized output and the prepared-end
    // metadata of the joins its own compatibility check validated.
    const result = runCloningLigationWithJunctions({ fragments, circular });
    return { ok: true, output: result.output, junctionEnds: result.junctionEnds };
  } catch (error) {
    if (!(error instanceof ScienceHandlerRejection)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
}

/** The digest's cut offsets selected for the product, or [] in linear mode. */
function cutOffsets(
  vectorStart: number | null,
  cuts: readonly DeleteFragmentCutRow[],
  selectedCutIds: readonly string[],
): readonly number[] {
  if (vectorStart === null) return [];
  return [
    cuts.find((row) => row.id === selectedCutIds[0])?.cut ?? 0,
    cuts.find((row) => row.id === selectedCutIds[1])?.cut ?? 0,
  ];
}

type LigationOutput = ReturnType<typeof runCloningLigation>;

function buildLigationProduct(
  sourceDocument: MoleculeDocument,
  vectorOrientation: "+" | "-",
  mode: CloningLigationMode,
  enzymes: readonly EnzymeDefinition[],
  cuts: readonly DeleteFragmentCutRow[],
  selectedCutIds: readonly string[],
  inserts: readonly ResolvedInsert[],
  features: readonly Feature[],
  vectorStart: number | null,
  output: LigationOutput,
): ScienceProduct {
  return {
    product: output.product,
    name: productName(mode, sourceDocument, inserts),
    topology: output.topology,
    molecule: "dna",
    features,
    provenance: [
      {
        id: `cloning-ligation:${sourceDocument.documentId}:${String(output.length)}`,
        source: "cloning-ligation",
        timestamp: null,
        detail: {
          sourceDocumentId: sourceDocument.documentId,
          sourceDocumentName: sourceDocument.name,
          sourceOrientation: vectorOrientation,
          operation: mode,
          enzymes: enzymes.map((enzyme) => enzyme.name),
          cuts: cutOffsets(vectorStart, cuts, selectedCutIds),
          inserts: inserts.map(insertParameterFacts),
          junctions: [...output.junctions],
          productLength: output.length,
          topology: output.topology,
        },
      },
    ],
  };
}

function ligationParameters(
  sourceDocument: MoleculeDocument,
  vectorOrientation: "+" | "-",
  mode: CloningLigationMode,
  enzymes: readonly EnzymeDefinition[],
  cuts: readonly DeleteFragmentCutRow[],
  selectedCutIds: readonly string[],
  vectorStart: number | null,
  inserts: readonly ResolvedInsert[],
  output: LigationOutput,
): JsonObject {
  return {
    sourceDocumentId: sourceDocument.documentId,
    sourceDocumentName: sourceDocument.name,
    sourceOrientation: vectorOrientation,
    operation: mode === "insert-fragment" ? "insert-restriction-fragment" : "linear-ligation",
    enzymes: enzymes.map((enzyme) => enzyme.name),
    cuts: cutOffsets(vectorStart, cuts, selectedCutIds),
    inserts: inserts.map(insertParameterFacts),
    junctions: [...output.junctions],
    productLength: output.length,
    topology: output.topology,
  };
}

/**
 * Analyse one insert-fragment or linear-ligation request.
 *
 * `selectedCutIds` are the checked vector cut rows in check order: the vector is
 * the circle with the arc from the first cut to the second removed, exactly as
 * Delete Restriction Fragment reads them. `rows` are the insert rows in declared
 * order. A refusal is the science's own code and message.
 */
export function analyseCloningLigation(
  mode: CloningLigationMode,
  vectorDocument: MoleculeDocument | null,
  documents: readonly MoleculeDocument[],
  enzymes: readonly EnzymeDefinition[],
  selectedCutIds: readonly string[],
  rows: readonly CloningInsertRow[],
  vectorOrientation: "+" | "-" = "+",
): CloningLigationAnalysis {
  const initial = base(mode);
  if (vectorDocument === null) {
    return refused(
      initial,
      "cloning.ligation.no-document",
      "Open a DNA document first; the wizard reads the active document from the core authority",
    );
  }
  const documentRefusal = validateLigationDocument(mode, vectorDocument, initial);
  if (documentRefusal !== null) return documentRefusal;
  const orientedDocument = orientedVectorDocument(vectorDocument, vectorOrientation);

  const opened = openedVectorForMode(mode, orientedDocument, enzymes, selectedCutIds);
  if (!opened.ok) return refused(base(mode, opened.cuts), opened.code, opened.message);
  const vector = opened;
  const cuts = vector.cuts;
  const context = base(mode, cuts, vectorContext(mode, vectorDocument, vector));

  const resolvedRows = resolveInsertRows(rows, documents, vector.length, enzymes);
  if (!resolvedRows.ok) {
    return refused(
      base(mode, cuts, context.vector, resolvedRows.inserts),
      resolvedRows.code,
      resolvedRows.message,
    );
  }
  const { inserts, mappedInserts, ligationInserts } = resolvedRows;

  const withInserts = base(mode, cuts, context.vector, inserts);
  const countRefusal = insertCountRefusal(mode, withInserts, inserts);
  if (countRefusal !== null) return countRefusal;

  const vectorFragment: LigationFragment = {
    residues: vector.product,
    leftEnd: vector.leftEnd,
    rightEnd: vector.rightEnd,
  };

  const fragments: readonly LigationFragment[] =
    mode === "insert-fragment" ? [vectorFragment, ...ligationInserts] : ligationInserts;

  const ligated = ligate(fragments, mode === "insert-fragment");
  if (!ligated.ok) return refused(withInserts, ligated.code, ligated.message);
  const output = ligated.output;
  const junctionEnds = ligated.junctionEnds;

  const mapped = mapFeatures(
    orientedDocument,
    vector.start,
    vector.length,
    mappedInserts,
    output.length,
    output.topology,
  );
  if (!mapped.ok) {
    return refused(withInserts, mapped.code, mapped.message);
  }

  const name = productName(mode, vectorDocument, inserts);
  const product = buildLigationProduct(
    vectorDocument,
    vectorOrientation,
    mode,
    enzymes,
    cuts,
    selectedCutIds,
    inserts,
    mapped.features,
    vector.start,
    output,
  );
  const parameters = ligationParameters(
    vectorDocument,
    vectorOrientation,
    mode,
    enzymes,
    cuts,
    selectedCutIds,
    vector.start,
    inserts,
    output,
  );

  return {
    ...withInserts,
    product: {
      residues: output.product,
      length: output.length,
      topology: output.topology,
    },
    junctions: output.junctions,
    // Reporting-only: the prepared ends and measured offsets of the joins this
    // successful ligation already checked, reported by the same invocation.
    junctionEnds,
    payload: createPayloadFromProduct(product),
    name,
    history: {
      label: historyLabel(mode, vectorDocument, inserts, vectorOrientation),
      parameters,
    },
    features: { kept: mapped.kept },
    refusal: null,
  };
}

/** Concise, user-facing reason a restriction join publishes no overlap Tm. */
const RESTRICTION_OVERLAP_TM_UNAVAILABLE =
  "No overlap Tm is published for restriction ligation joins.";

/** One declared restriction part in the fragment order the science ligated. */
interface LigationJunctionPart {
  readonly occurrenceId: string;
  readonly partName: string;
  readonly orientation: AssemblyOrientation | null;
}

/**
 * The declared parts in ligation order: the kept vector first in insert mode,
 * then the inserts in declared order. This is the same order the model hands
 * `cloning-ligation`, so a join's index names its left fragment and the next
 * fragment (wrapping at the closing join) names its right fragment.
 */
function ligationJunctionParts(analysis: CloningLigationAnalysis): readonly LigationJunctionPart[] {
  const parts: LigationJunctionPart[] = [];
  if (analysis.mode === "insert-fragment" && analysis.vector !== null) {
    parts.push({
      occurrenceId: "vector",
      partName: analysis.vector.name,
      // The analysis publishes no vector orientation, so none is asserted.
      orientation: null,
    });
  }
  for (const insert of analysis.inserts) {
    parts.push({
      occurrenceId: insert.rowId,
      partName: insert.documentName,
      orientation: insert.orientation === "forward" ? "+" : "-",
    });
  }
  return parts;
}

/**
 * One restriction terminal side from the validated prepared end. The end
 * chemistry and its sequence come from the science's `DnaEnd`; a homology
 * sequence, prepared interval and wrap are not published by restriction, so
 * those fields stay null. Part identity and name come from the declared part
 * when present, never from an enzyme or cut label.
 */
function physicalTerminalSide(
  end: DnaEnd,
  junctionSide: "left" | "right",
  partEnd: "left" | "right",
  part: LigationJunctionPart | undefined,
  fallbackPartName: string,
): JunctionTerminalSide {
  return {
    occurrenceId: part?.occurrenceId ?? null,
    partName: part?.partName ?? fallbackPartName,
    junctionSide,
    partEnd,
    orientation: part?.orientation ?? null,
    sequence: end.kind === "blunt" ? "" : end.sequence,
    physicalEnd: end,
    preparedStart: null,
    preparedEnd: null,
    wraps: null,
  };
}

/**
 * Project the junctions of a successful restriction ligation onto the
 * method-independent junction-evidence facade (CU06).
 *
 * This computes nothing. Each join's evidence is the `physical-ends` pair the
 * science already checked and joined, carried by identity from the prepared
 * ends, so no cut, match or compatibility is derived and no enzyme is
 * attributed. The measured offset is the join's fusion boundary; the explicit
 * circular closing join is reported with its closure flag and a null boundary,
 * because the science validates it but publishes no offset for it. Both
 * terminal sides carry the declared part names and occurrence identities, the
 * right end of the left fragment and the left end of the right fragment, and
 * the validated physical end chemistry. Overlap Tm is `unavailable` rather
 * than recomputed, and the source publishes no oriented prepared spans, so
 * `sides` stays empty. A refused analysis, or one with no product, has no
 * successful check branch and projects no junctions.
 */
export function projectCloningLigationJunctionEvidence(input: {
  readonly candidateKey: string;
  readonly analysis: CloningLigationAnalysis;
}): readonly JunctionEvidenceProjection[] {
  // Refuse stale offsets: with an explicit refusal or no product, there is no
  // successful ligation to describe, so nothing is projected.
  if (input.analysis.refusal !== null || input.analysis.product === null) return [];
  const parts = ligationJunctionParts(input.analysis);
  return input.analysis.junctionEnds.map((join, index) => {
    const leftPart = parts[index];
    const rightPart = join.closing ? parts[0] : parts[index + 1];
    return {
      candidateKey: input.candidateKey,
      junctionKey: `junction-${String(index)}`,
      // The prepared ends are authoritative terminal evidence for this join.
      status: "resolved",
      // The measured offset is a known fusion position; the closing join has none.
      fusionBoundary: join.offset,
      // The science tells closure per join now: false for an internal join, true
      // only for the explicit circular closing join.
      closure: join.closing,
      // A physical-ends source publishes no shared interval, so wrap is unknown.
      wraps: null,
      evidence: { kind: "physical-ends", left: join.leftEnd, right: join.rightEnd },
      overlapTm: { kind: "unavailable", reason: RESTRICTION_OVERLAP_TM_UNAVAILABLE },
      sides: [],
      terminalSides: [
        physicalTerminalSide(
          join.leftEnd,
          "left",
          "right",
          leftPart,
          `Left end ${String(index + 1)}`,
        ),
        physicalTerminalSide(
          join.rightEnd,
          "right",
          "left",
          rightPart,
          `Right end ${String(index + 1)}`,
        ),
      ],
      // The join exists only inside a successful compatibility check.
      compatible: true,
    };
  });
}
