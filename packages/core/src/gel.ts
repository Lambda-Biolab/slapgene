/**
 * Gel document contract (analysis-document kind `gel`).
 *
 * A gel is a self-contained analysis document: every sample lane snapshots the
 * source sequence it was created from (`name`, `residues`, `topology`), so the
 * document does not depend on the molecule documents being open. The science is
 * computed by the renderer from those snapshots; nothing here reimplements it.
 *
 * `kind` is the only discriminator. Molecule documents stay exactly as they
 * were and therefore omit it; a document with `kind: "gel"` is a gel.
 */
import * as z from "zod";

import {
  DOCUMENT_LIMITS,
  findInvalidResidue,
  parseMoleculeDocument,
  topologySchema,
  type MoleculeDocument,
} from "./document.js";
import { reverseComplementResidues } from "./editing.js";
import { nonEmptyTextSchema, revisionSchema, stableIdSchema } from "./scalars.js";
import {
  appendDiagnostic,
  parseContract,
  SCHEMA_VERSION,
  schemaVersionSchema,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

export const GEL_LIMITS = Object.freeze({
  /** Display order is fixed at creation; this is the bound, not a target. */
  maxLanes: 12,
  maxLaneResidues: DOCUMENT_LIMITS.maxResidues,
  maxEnzymesPerLane: 4,
  maxPrimersPerLane: 2,
  maxPrimerLength: 200,
  maxLaneLabelLength: 1024,
  maxLadderIdLength: 256,
  minAgarosePercent: 0.5,
  maxAgarosePercent: 2,
});

const gelBufferSchema = z.enum(["TBE", "TAE"]);
export type GelBuffer = z.infer<typeof gelBufferSchema>;

const gelLaneKindSchema = z.enum(["marker", "sample"]);

const gelLaneModeSchema = z.enum(["uncut", "digest", "pcr"]);
export type GelLaneMode = z.infer<typeof gelLaneModeSchema>;

/** A primer snapshotted with the lane source, so a PCR lane stays self-contained. */
export const gelPrimerSchema = z
  .strictObject({
    name: z.string().min(1).max(GEL_LIMITS.maxLaneLabelLength),
    sequence: z
      .string()
      .min(1)
      .max(GEL_LIMITS.maxPrimerLength)
      .regex(/^[ACGTRYSWKMBDHVN]+$/u, "Primer sequences must be uppercase IUPAC DNA"),
  })
  .readonly();
export type GelPrimer = z.infer<typeof gelPrimerSchema>;

/** The sequence snapshot a sample lane carries. A marker lane has none. */
const gelSourceSchema = z
  .strictObject({
    name: nonEmptyTextSchema,
    residues: z.string().max(GEL_LIMITS.maxLaneResidues),
    topology: topologySchema,
    /**
     * Primers available for a PCR lane. Older documents omit the field; an
     * omitted list means the lane offers no PCR choice.
     */
    primers: z.array(gelPrimerSchema).max(GEL_LIMITS.maxPrimersPerLane).readonly().optional(),
  })
  .readonly();
export type GelSource = z.infer<typeof gelSourceSchema>;

/** The primer pair a PCR lane amplifies; null on every other mode. */
const gelPcrSchema = z
  .strictObject({
    forward: gelPrimerSchema,
    reverse: gelPrimerSchema,
  })
  .readonly();
export type GelPcr = z.infer<typeof gelPcrSchema>;

const gelLaneSchema = z
  .strictObject({
    id: stableIdSchema,
    kind: gelLaneKindSchema,
    label: z.string().min(1).max(GEL_LIMITS.maxLaneLabelLength),
    source: gelSourceSchema.nullable(),
    mode: gelLaneModeSchema,
    enzymes: z.array(nonEmptyTextSchema).max(GEL_LIMITS.maxEnzymesPerLane).readonly(),
    /** Present only for a PCR lane; older documents omit it. */
    pcr: gelPcrSchema.nullable().readonly().optional(),
  })
  .readonly();
export type GelLane = z.infer<typeof gelLaneSchema>;

const gelDocumentSchema = z
  .strictObject({
    schemaVersion: schemaVersionSchema,
    kind: z.literal("gel"),
    documentId: stableIdSchema,
    revision: revisionSchema,
    name: nonEmptyTextSchema,
    lanes: z.array(gelLaneSchema).min(1).max(GEL_LIMITS.maxLanes).readonly(),
    markerLadderId: z.string().min(1).max(GEL_LIMITS.maxLadderIdLength),
    agarosePercent: z.number().min(GEL_LIMITS.minAgarosePercent).max(GEL_LIMITS.maxAgarosePercent),
    buffer: gelBufferSchema,
  })
  .readonly();
export type GelDocument = z.infer<typeof gelDocumentSchema>;

interface GelDraft {
  readonly documentId: string;
  readonly name: string;
  readonly lanes: readonly GelLane[];
  readonly markerLadderId: string;
  readonly agarosePercent: number;
  readonly buffer: GelBuffer;
}

export function gelDocumentFromDraft(draft: GelDraft): GelDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    kind: "gel",
    documentId: draft.documentId,
    revision: 0,
    name: draft.name,
    lanes: draft.lanes,
    markerLadderId: draft.markerLadderId,
    agarosePercent: draft.agarosePercent,
    buffer: draft.buffer,
  };
}

/**
 * The first top-strand start where `pattern` binds, or -1 when it does not.
 * A circular source is searched as two copies so a site that itself crosses
 * the origin is found; a pattern longer than the source cannot bind.
 *
 * Matching is exact, including IUPAC ambiguity codes: a code in the primer is
 * a literal character. A 5'-tailed primer that anneals through a shorter 3'
 * region is not recognized here; that richer binding model belongs to the
 * renderer's PCR operation, so this snapshot check stays a simple gate rather
 * than a second annealing simulation.
 */
function bindingStart(template: string, pattern: string, circular: boolean): number {
  if (pattern.length === 0 || pattern.length > template.length) {
    return -1;
  }
  const haystack = circular ? template + template : template;
  const start = haystack.indexOf(pattern);
  return start < template.length ? start : -1;
}

function markerLaneIssues(lane: GelLane, path: string, issues: Diagnostic[]): void {
  if (lane.source !== null) {
    appendDiagnostic(
      issues,
      "gel.marker-source",
      `${path}.source`,
      "A marker lane is the ladder itself and has no source sequence",
    );
  }
  if (lane.mode !== "uncut") {
    appendDiagnostic(
      issues,
      "gel.marker-mode",
      `${path}.mode`,
      "A marker lane is never digested; its mode is uncut",
    );
  }
  if (lane.enzymes.length > 0) {
    appendDiagnostic(
      issues,
      "gel.marker-enzymes",
      `${path}.enzymes`,
      "A marker lane carries no enzymes",
    );
  }
  if (lane.pcr != null) {
    appendDiagnostic(issues, "gel.marker-pcr", `${path}.pcr`, "A marker lane carries no PCR pair");
  }
}

function sampleSourceIssues(
  source: NonNullable<GelLane["source"]>,
  path: string,
  issues: Diagnostic[],
): void {
  if (source.residues.length === 0) {
    appendDiagnostic(
      issues,
      "gel.empty-source",
      `${path}.source.residues`,
      "A sample lane source has no residues to separate",
    );
  }
  const invalid = findInvalidResidue(source.residues, "dna");
  if (invalid !== null) {
    appendDiagnostic(
      issues,
      "gel.invalid-residues",
      `${path}.source.residues`,
      `Residue ${JSON.stringify(invalid.residue)} at index ${String(invalid.index)} is not in the DNA IUPAC alphabet`,
    );
  }
  const primerSequences = new Set<string>();
  (source.primers ?? []).forEach((primer, index) => {
    if (primerSequences.has(primer.sequence)) {
      appendDiagnostic(
        issues,
        "gel.duplicate-primer",
        `${path}.source.primers[${String(index)}]`,
        `Primer ${JSON.stringify(primer.name)} duplicates another primer in this lane source`,
      );
    }
    primerSequences.add(primer.sequence);
  });
}

function pcrBindingIssues(
  source: NonNullable<GelLane["source"]>,
  pcr: NonNullable<GelLane["pcr"]>,
  path: string,
  issues: Diagnostic[],
): void {
  const top = source.residues.toUpperCase();
  const circular = source.topology === "circular";
  const forward = pcr.forward.sequence;
  const reverseBinding = reverseComplementResidues(pcr.reverse.sequence, "dna");
  const forwardAt = bindingStart(top, forward, circular);
  // On a linear source the first forward site and the last reverse site
  // decide whether any ordered pair exists. On a circular source the pair
  // may span the origin in either order, so binding alone is enough.
  const reverseAt = circular
    ? bindingStart(top, reverseBinding, circular)
    : top.lastIndexOf(reverseBinding);
  if (forwardAt < 0) {
    appendDiagnostic(
      issues,
      "gel.primer-not-in-source",
      `${path}.pcr.forward`,
      "The forward primer does not bind the lane source on the top strand",
    );
  }
  if (reverseAt < 0) {
    appendDiagnostic(
      issues,
      "gel.primer-not-in-source",
      `${path}.pcr.reverse`,
      "The reverse primer does not bind the lane source on the bottom strand",
    );
  }
  if (!circular && forwardAt >= 0 && reverseAt >= 0 && reverseAt < forwardAt) {
    appendDiagnostic(
      issues,
      "gel.pcr-pair-inverted",
      `${path}.pcr`,
      "The forward primer must lie left of the reverse primer on a linear source",
    );
  }
}

function pcrPairIssues(
  lane: GelLane,
  pcr: NonNullable<GelLane["pcr"]>,
  path: string,
  issues: Diagnostic[],
): void {
  if (pcr.forward.sequence === pcr.reverse.sequence) {
    appendDiagnostic(
      issues,
      "gel.duplicate-primer",
      `${path}.pcr`,
      "The forward and reverse primers must be different primers",
    );
  }
  if (lane.source !== null) {
    pcrBindingIssues(lane.source, pcr, path, issues);
  }
}

function pcrModeIssues(lane: GelLane, path: string, issues: Diagnostic[]): void {
  const pcr = lane.pcr ?? null;
  if (lane.mode === "pcr" && pcr === null) {
    appendDiagnostic(
      issues,
      "gel.pcr-without-primers",
      `${path}.pcr`,
      "A PCR lane needs a forward and a reverse primer",
    );
  }
  if (lane.mode !== "pcr" && pcr !== null) {
    appendDiagnostic(
      issues,
      "gel.pcr-on-non-pcr-lane",
      `${path}.pcr`,
      "Only a lane in PCR mode carries a primer pair",
    );
  }
  if (lane.mode === "pcr" && lane.enzymes.length > 0) {
    appendDiagnostic(
      issues,
      "gel.pcr-with-enzymes",
      `${path}.enzymes`,
      "A PCR lane amplifies; it carries no digest enzymes",
    );
  }
  if (lane.mode !== "pcr" || pcr === null) {
    return;
  }
  pcrPairIssues(lane, pcr, path, issues);
}

function sampleLaneIssues(lane: GelLane, path: string, issues: Diagnostic[]): void {
  if (lane.source === null) {
    appendDiagnostic(
      issues,
      "gel.sample-source",
      `${path}.source`,
      "A sample lane must snapshot the source sequence it was created from",
    );
  } else {
    sampleSourceIssues(lane.source, path, issues);
  }
  if (lane.mode === "uncut" && lane.enzymes.length > 0) {
    appendDiagnostic(
      issues,
      "gel.uncut-with-enzymes",
      `${path}.enzymes`,
      "An uncut lane carries no enzymes",
    );
  }
  pcrModeIssues(lane, path, issues);
}

function duplicateEnzymeIssues(lane: GelLane, path: string, issues: Diagnostic[]): void {
  const names = new Set<string>();
  lane.enzymes.forEach((enzyme, index) => {
    if (names.has(enzyme)) {
      appendDiagnostic(
        issues,
        "gel.duplicate-enzyme",
        `${path}.enzymes[${String(index)}]`,
        `Enzyme ${JSON.stringify(enzyme)} is listed twice in one lane`,
      );
    }
    names.add(enzyme);
  });
}

function laneIssues(lane: GelLane, path: string, seen: Set<string>): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (seen.has(lane.id)) {
    appendDiagnostic(
      issues,
      "gel.duplicate-lane-id",
      `${path}.id`,
      `Duplicate lane ID ${JSON.stringify(lane.id)}; lane IDs are stable identity`,
    );
  }
  seen.add(lane.id);

  if (lane.kind === "marker") {
    markerLaneIssues(lane, path, issues);
  } else {
    sampleLaneIssues(lane, path, issues);
  }

  duplicateEnzymeIssues(lane, path, issues);
  return issues;
}

function gelDocumentIssues(document: GelDocument): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const seen = new Set<string>();
  document.lanes.forEach((lane, index) => {
    issues.push(...laneIssues(lane, `$.lanes[${String(index)}]`, seen));
  });
  if (document.lanes.length === 0) {
    appendDiagnostic(issues, "gel.no-lanes", "$.lanes", "A gel needs at least one lane");
  }
  if (!document.lanes.some((lane) => lane.kind === "sample")) {
    appendDiagnostic(
      issues,
      "gel.no-sample-lane",
      "$.lanes",
      "A gel needs at least one sample lane; a marker alone separates nothing",
    );
  }
  return issues;
}

export function parseGelDocument(input: unknown): ValidationResult<GelDocument> {
  return parseContract(input, gelDocumentSchema, gelDocumentIssues);
}

/** The document union. A molecule is the default when `kind` is absent. */
export type Document = MoleculeDocument | GelDocument;
type DocumentKind = "molecule" | "gel";

export function isGelDocument(value: Document): value is GelDocument {
  return (value as { readonly kind?: unknown }).kind === "gel";
}

export function isMoleculeDocument(value: Document): value is MoleculeDocument {
  return !isGelDocument(value);
}

export function documentKind(value: Document): DocumentKind {
  return isGelDocument(value) ? "gel" : "molecule";
}

/**
 * Parse either document kind. `kind: "molecule"` is accepted on input for a
 * producer that writes the discriminator explicitly, but the molecule schema
 * itself remains unchanged so a re-saved molecule document stays byte-shaped as
 * before (no new field).
 */
export function parseDocument(input: unknown): ValidationResult<Document> {
  if (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    (input as { readonly kind?: unknown }).kind === "gel"
  ) {
    return parseGelDocument(input);
  }
  if (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    (input as { readonly kind?: unknown }).kind === "molecule"
  ) {
    const rest = { ...(input as Record<string, unknown>) };
    delete rest["kind"];
    return parseMoleculeDocument(rest);
  }
  return parseMoleculeDocument(input);
}
