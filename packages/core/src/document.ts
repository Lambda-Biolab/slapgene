/**
 * Canonical v1 molecule document contract.
 *
 * The document is plain, immutable, JSON-serializable data. Identity is
 * `documentId`; `name` is display text and may collide. `revision` is the
 * biological revision only and is distinct from `schemaVersion`.
 */
import * as z from "zod";

import { jsonObjectSchema, type JsonObject } from "./json.js";
import {
  dateAddedSchema,
  displayTextSchema,
  nonEmptyTextSchema,
  revisionSchema,
  stableIdSchema,
  timestampSchema,
  type StableId,
} from "./scalars.js";
import { spanIssues, spanSchema, spanWithinIssues } from "./span.js";
import {
  appendDiagnostic,
  parseContract,
  parseJsonContract,
  SCHEMA_VERSION,
  schemaVersionSchema,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

/**
 * Version 1 validation policy, not a product maximum. The 1,000,000 residue
 * bound protects the contract from unbounded untrusted input; large-genome
 * support is a release-gap item that requires caller-configured limits in a
 * future schema version, not a silent parity claim.
 */
export const DOCUMENT_LIMITS = Object.freeze({
  maxResidues: 1_000_000,
  maxPrimerResidues: 10_000,
  maxFeatures: 10_000,
  maxPrimers: 10_000,
  maxTranslations: 10_000,
  maxEditMarkers: 10_000,
  maxProvenanceRecords: 10_000,
  maxQualifiersPerFeature: 1_000,
});

export const DNA_IUPAC_ALPHABET = "ACGTRYSWKMBDHVN";
export const RNA_IUPAC_ALPHABET = "ACGURYSWKMBDHVN";
export const PROTEIN_IUPAC_ALPHABET = "ACDEFGHIKLMNPQRSTVWYBZXJUO*";

export const moleculeTypeSchema = z.enum(["dna", "rna", "protein"]);
export type MoleculeType = z.infer<typeof moleculeTypeSchema>;

export const topologySchema = z.enum(["linear", "circular"]);
export type Topology = z.infer<typeof topologySchema>;

export const strandednessSchema = z.enum(["double", "single"]);

const strandSchema = z.enum(["forward", "reverse"]);
export type Strand = z.infer<typeof strandSchema>;

const editKindSchema = z.enum(["insertion", "deletion", "substitution"]);

const residueLengthSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const qualifierSchema = z
  .strictObject({
    key: z.string().min(1).max(256),
    value: z.string().max(100_000),
  })
  .readonly();
export type Qualifier = z.infer<typeof qualifierSchema>;

const featureSegmentSchema = z
  .strictObject({
    start: residueLengthSchema,
    end: residueLengthSchema,
  })
  .readonly();
export type FeatureSegment = z.infer<typeof featureSegmentSchema>;

const singleLocationSchema = z
  .strictObject({
    kind: z.literal("single"),
    segments: z.array(featureSegmentSchema).length(1).readonly(),
  })
  .readonly();

const joinedLocationSchema = z
  .strictObject({
    kind: z.literal("joined"),
    segments: z.array(featureSegmentSchema).min(2).readonly(),
  })
  .readonly();

const circularWrapLocationSchema = z
  .strictObject({
    kind: z.literal("circular-wrap"),
    segments: z.array(featureSegmentSchema).length(2).readonly(),
  })
  .readonly();

const featureLocationSchema = z.discriminatedUnion("kind", [
  singleLocationSchema,
  joinedLocationSchema,
  circularWrapLocationSchema,
]);
export type FeatureLocation = z.infer<typeof featureLocationSchema>;

export const featureSchema = z
  .strictObject({
    id: stableIdSchema,
    name: displayTextSchema,
    type: nonEmptyTextSchema,
    strand: strandSchema,
    location: featureLocationSchema,
    color: z.string().min(1).max(64).nullable(),
    qualifiers: z.array(qualifierSchema).max(DOCUMENT_LIMITS.maxQualifiersPerFeature).readonly(),
    originNodeId: stableIdSchema.nullable(),
    metadata: jsonObjectSchema,
  })
  .readonly();
export type Feature = z.infer<typeof featureSchema>;

export const primerSchema = z
  .strictObject({
    id: stableIdSchema,
    name: displayTextSchema,
    sequence: z
      .string()
      .min(1)
      .max(DOCUMENT_LIMITS.maxPrimerResidues)
      .regex(/^[A-Z]+$/u, "Primer sequences must be uppercase IUPAC DNA"),
    notes: z.string().max(100_000),
    color: z.string().min(1).max(64).nullable(),
    phosphorylated5Prime: z.boolean(),
    dateAdded: dateAddedSchema,
    metadata: jsonObjectSchema,
  })
  .readonly();
export type Primer = z.infer<typeof primerSchema>;

const translationFrameSchema = z.union([
  z.literal(-3),
  z.literal(-2),
  z.literal(-1),
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);
export type TranslationFrame = z.infer<typeof translationFrameSchema>;

export const translationSchema = z
  .strictObject({
    id: stableIdSchema,
    residues: z
      .string()
      .max(DOCUMENT_LIMITS.maxResidues)
      .regex(/^[A-Z*]*$/u, "Translation residues must be uppercase IUPAC protein"),
    source: spanSchema,
    frame: translationFrameSchema,
    codonTable: z.number().int().min(1).max(33),
    sourceStrand: strandSchema,
    notes: z.string().max(100_000),
    metadata: jsonObjectSchema,
  })
  .readonly();
export type Translation = z.infer<typeof translationSchema>;

const editMarkerSchema = z
  .strictObject({
    kind: editKindSchema,
    span: spanSchema,
  })
  .readonly();
export type EditMarker = z.infer<typeof editMarkerSchema>;

export const methylationFlagsSchema = z
  .strictObject({
    dam: z.boolean(),
    dcm: z.boolean(),
    ecoki: z.boolean(),
  })
  .readonly();
export type MethylationFlags = z.infer<typeof methylationFlagsSchema>;

const provenanceRecordSchema = z
  .strictObject({
    id: stableIdSchema,
    source: nonEmptyTextSchema,
    timestamp: timestampSchema.nullable(),
    detail: jsonObjectSchema,
  })
  .readonly();
export type ProvenanceRecord = z.infer<typeof provenanceRecordSchema>;

export const moleculeDocumentSchema = z
  .strictObject({
    schemaVersion: schemaVersionSchema,
    documentId: stableIdSchema,
    revision: revisionSchema,
    name: nonEmptyTextSchema,
    molecule: moleculeTypeSchema,
    topology: topologySchema,
    strandedness: strandednessSchema,
    residues: z.string().max(DOCUMENT_LIMITS.maxResidues),
    features: z.array(featureSchema).max(DOCUMENT_LIMITS.maxFeatures).readonly(),
    primers: z.array(primerSchema).max(DOCUMENT_LIMITS.maxPrimers).readonly(),
    translations: z.array(translationSchema).max(DOCUMENT_LIMITS.maxTranslations).readonly(),
    editMarkers: z.array(editMarkerSchema).max(DOCUMENT_LIMITS.maxEditMarkers).readonly(),
    methylation: methylationFlagsSchema,
    metadata: jsonObjectSchema,
    provenance: z
      .array(provenanceRecordSchema)
      .max(DOCUMENT_LIMITS.maxProvenanceRecords)
      .readonly(),
  })
  .readonly();

export type MoleculeDocument = z.infer<typeof moleculeDocumentSchema>;

/**
 * Everything a caller knows when it creates a new document from typed input.
 *
 * Identity is supplied by the caller because it is never derived from a display
 * name. The fields that follow from the molecule or from "a document that has
 * never been saved" (schema version, revision 0, strandedness, no edit markers,
 * cleared methylation flags, empty metadata) are filled here, so the creation
 * path and the codecs cannot disagree about what a fresh document is.
 */
interface MoleculeDraft {
  readonly documentId: StableId;
  readonly name: string;
  readonly molecule: MoleculeType;
  readonly topology: Topology;
  readonly residues: string;
  readonly features?: readonly Feature[];
  readonly primers?: readonly Primer[];
  readonly translations?: readonly Translation[];
  readonly provenance?: readonly ProvenanceRecord[];
  readonly metadata?: JsonObject;
}

/**
 * Assemble a schema-version-1 document from a draft. The result is not
 * validated here: callers pass it through `parseMoleculeDocument`, which is the
 * single authority for residue alphabet, topology, id-uniqueness and size
 * bounds. Strandedness follows the same rule the FASTA reader uses: DNA is
 * double-stranded, RNA and protein are single-stranded.
 */
export function moleculeDocumentFromDraft(draft: MoleculeDraft): MoleculeDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    documentId: draft.documentId,
    revision: 0,
    name: draft.name,
    molecule: draft.molecule,
    topology: draft.topology,
    strandedness: draft.molecule === "dna" ? "double" : "single",
    residues: draft.residues,
    features: draft.features ?? [],
    primers: draft.primers ?? [],
    translations: draft.translations ?? [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: draft.metadata ?? {},
    provenance: draft.provenance ?? [],
  };
}

interface InvalidResidue {
  readonly index: number;
  readonly residue: string;
}

export function findInvalidResidue(
  residues: string,
  molecule: MoleculeType,
): InvalidResidue | null {
  const alphabet =
    molecule === "dna"
      ? DNA_IUPAC_ALPHABET
      : molecule === "rna"
        ? RNA_IUPAC_ALPHABET
        : PROTEIN_IUPAC_ALPHABET;
  for (let index = 0; index < residues.length; index += 1) {
    const residue = residues.charAt(index);
    if (!alphabet.includes(residue)) {
      return { index, residue };
    }
  }
  return null;
}

function residueIssues(
  residues: string,
  molecule: MoleculeType,
  path: string,
): readonly Diagnostic[] {
  const invalid = findInvalidResidue(residues, molecule);
  if (invalid === null) {
    return [];
  }
  return [
    {
      code: "document.invalid-residues",
      path,
      message: `Residue ${JSON.stringify(invalid.residue)} at index ${String(invalid.index)} is not in the ${molecule} IUPAC alphabet`,
      severity: "error",
    },
  ];
}

function segmentIssues(
  segment: FeatureSegment,
  moleculeLength: number,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (segment.end <= segment.start) {
    appendDiagnostic(
      issues,
      "feature.segment-empty",
      path,
      "Feature segments must be non-empty half-open ranges; use a caret for insertion anchors",
    );
  }
  if (segment.end > moleculeLength) {
    appendDiagnostic(
      issues,
      "feature.segment-out-of-bounds",
      path,
      `Feature segment end ${String(segment.end)} exceeds molecule length ${String(moleculeLength)}`,
    );
  }
  return issues;
}

export function featureIssues(
  feature: Feature,
  moleculeLength: number,
  topology: Topology,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  feature.location.segments.forEach((segment, index) => {
    issues.push(
      ...segmentIssues(segment, moleculeLength, `${path}.location.segments[${String(index)}]`),
    );
  });

  if (feature.location.kind === "circular-wrap") {
    if (topology !== "circular") {
      appendDiagnostic(
        issues,
        "feature.wrap-on-linear",
        `${path}.location`,
        "A circular-wrap location requires circular topology",
      );
    }
    // Both arm orders are valid: the length arm may come first (canonical
    // display order) or second (the biological order of a low-first wrap). The
    // arms must still meet at the origin: one ends at the molecule length and
    // the other starts at 0.
    const lengthArm = feature.location.segments.find((segment) => segment.end === moleculeLength);
    const originArm = feature.location.segments.find(
      (segment) => segment.start === 0 && segment !== lengthArm,
    );
    if (lengthArm === undefined) {
      appendDiagnostic(
        issues,
        "feature.wrap-length-arm",
        `${path}.location.segments`,
        "A circular-wrap location needs one segment ending exactly at the molecule length",
      );
    }
    if (originArm === undefined) {
      appendDiagnostic(
        issues,
        "feature.wrap-origin-arm",
        `${path}.location.segments`,
        "A circular-wrap location needs one segment starting at position 0",
      );
    }
  }
  return issues;
}

function primerIssues(primer: Primer, path: string): readonly Diagnostic[] {
  return residueIssues(primer.sequence, "dna", `${path}.sequence`);
}

function translationIssues(
  translation: Translation,
  moleculeLength: number,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  issues.push(...spanIssues(translation.source, `${path}.source`));
  if (translation.source.kind !== "range") {
    appendDiagnostic(
      issues,
      "translation.source-not-range",
      `${path}.source`,
      "A translation source must be a non-empty range, not a caret",
    );
  }
  issues.push(...spanWithinIssues(translation.source, moleculeLength, `${path}.source`));
  issues.push(...residueIssues(translation.residues, "protein", `${path}.residues`));
  const expectedStrand = translation.frame > 0 ? "forward" : "reverse";
  if (translation.sourceStrand !== expectedStrand) {
    appendDiagnostic(
      issues,
      "translation.strand-frame-mismatch",
      `${path}.sourceStrand`,
      `Frame ${String(translation.frame)} requires ${expectedStrand} strand`,
    );
  }
  return issues;
}

function editMarkerIssues(
  marker: EditMarker,
  moleculeLength: number,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  issues.push(...spanIssues(marker.span, `${path}.span`));
  issues.push(...spanWithinIssues(marker.span, moleculeLength, `${path}.span`));
  if (marker.kind === "deletion" && marker.span.kind !== "caret") {
    appendDiagnostic(
      issues,
      "edit-marker.deletion-not-caret",
      `${path}.span`,
      "A deletion marker is a zero-width caret at the join point",
    );
  }
  if (marker.kind !== "deletion" && marker.span.kind !== "range") {
    appendDiagnostic(
      issues,
      "edit-marker.edit-not-range",
      `${path}.span`,
      "Insertion and substitution markers span the new bases as a range",
    );
  }
  return issues;
}

function duplicateIssue(ids: readonly string[], path: string, noun: string): readonly Diagnostic[] {
  const seen = new Set<string>();
  const issues: Diagnostic[] = [];
  ids.forEach((id, index) => {
    if (seen.has(id)) {
      appendDiagnostic(
        issues,
        "document.duplicate-id",
        `${path}[${String(index)}].id`,
        `Duplicate ${noun} ID ${JSON.stringify(id)}; IDs are stable identity and must be unique`,
      );
    }
    seen.add(id);
  });
  return issues;
}

export function documentIssues(document: MoleculeDocument): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const length = document.residues.length;

  if (document.topology === "circular" && length === 0) {
    appendDiagnostic(
      issues,
      "document.empty-circular",
      "$.residues",
      "An empty circular molecule is invalid; empty documents are linear only",
    );
  }
  if (document.molecule === "protein") {
    if (document.topology !== "linear") {
      appendDiagnostic(
        issues,
        "document.protein-topology",
        "$.topology",
        "Protein documents must be linear",
      );
    }
    if (document.strandedness !== "single") {
      appendDiagnostic(
        issues,
        "document.protein-strandedness",
        "$.strandedness",
        "Protein documents must be single-stranded",
      );
    }
  }
  issues.push(...residueIssues(document.residues, document.molecule, "$.residues"));

  issues.push(
    ...duplicateIssue(
      document.features.map((feature) => feature.id),
      "$.features",
      "feature",
    ),
  );
  document.features.forEach((feature, index) => {
    issues.push(
      ...featureIssues(feature, length, document.topology, `$.features[${String(index)}]`),
    );
  });

  issues.push(
    ...duplicateIssue(
      document.primers.map((primer) => primer.id),
      "$.primers",
      "primer",
    ),
  );
  document.primers.forEach((primer, index) => {
    issues.push(...primerIssues(primer, `$.primers[${String(index)}]`));
  });

  issues.push(
    ...duplicateIssue(
      document.translations.map((translation) => translation.id),
      "$.translations",
      "translation",
    ),
  );
  document.translations.forEach((translation, index) => {
    issues.push(...translationIssues(translation, length, `$.translations[${String(index)}]`));
  });

  document.editMarkers.forEach((marker, index) => {
    issues.push(...editMarkerIssues(marker, length, `$.editMarkers[${String(index)}]`));
  });

  issues.push(
    ...duplicateIssue(
      document.provenance.map((record) => record.id),
      "$.provenance",
      "provenance record",
    ),
  );

  return issues;
}

export function parseMoleculeDocument(input: unknown): ValidationResult<MoleculeDocument> {
  return parseContract(input, moleculeDocumentSchema, documentIssues);
}

export function validateMoleculeDocument(input: unknown): readonly Diagnostic[] {
  const parsed = parseMoleculeDocument(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseMoleculeDocumentJson(text: string): ValidationResult<MoleculeDocument> {
  return parseJsonContract(text, moleculeDocumentSchema, documentIssues);
}
