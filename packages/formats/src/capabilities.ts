/**
 * Explicit preservation contracts for the R3a codecs.
 *
 * Core requires every capability category to be declared as preserved or
 * omitted with a reason. This module is the single source of truth used by the
 * codecs' tests and documentation. The `.dna` history asymmetry is deliberate:
 * a flat `.dna` repository load decodes native History (`0x07` tree and `0x0B`
 * nodes) read-only into a validated History v2 graph with explicit limitations,
 * and the codec can re-emit an unchanged supplied graph's original packet, while
 * changed or removed graphs and retained trees fail closed and deep History
 * write-back is not enabled, so history remains a declared omission.
 */
import type { RepositoryCapabilities } from "@slapgene/core";

export const FORMAT_IDS = Object.freeze({
  snapgeneDna: "snapgene-dna",
  genbank: "genbank",
  fasta: "fasta",
  fastq: "fastq",
  embl: "embl",
  opengeneProject: "opengene-project",
});

export const SNAPGENE_CAPABILITIES: RepositoryCapabilities = Object.freeze({
  formatId: FORMAT_IDS.snapgeneDna,
  formatVersion: "1",
  preserves: Object.freeze([
    "feature-ids",
    "primer-ids",
    "qualifiers",
    "unknown-metadata",
    "methylation",
  ] as const),
  omissions: Object.freeze([
    {
      feature: "primer-preparation-metadata",
      reason:
        "SnapGene .dna keeps each primer's name, sequence and binding location as SnapGene primer attributes, but it has no field for the core metadata.gibson preparation facts (5' tail, annealer split, overlap and annealing Tm, GC), the core phosphorylated5Prime flag, or the core metadata.binding span and occurrenceId; only an SlapGene project retains them.",
    },
    {
      feature: "translation-ids",
      reason:
        "Feature-embedded translations and unknown child XML are preserved verbatim, but R3a does not synthesize core translation records; translation authoring belongs to R5b.",
    },
    {
      feature: "history",
      reason:
        "Native SnapGene History is decoded read-only on a flat .dna repository load from one 0x07 history tree and its 0x0B node packets into a validated History v2 graph, with explicit limitations: ancestor revisions are derived from tree depth; missing or corrupt intermediate snapshots become unavailable states with warnings; and a missing or corrupt source snapshot, unsupported variant, malformed or invalid tree, or oversized packet keeps the molecule loadable with diagnostics and no graph instead of fabricating one. Writes remain fail-closed: the codec can re-emit an unchanged supplied graph's original 0x0B packet, but changed, missing or removed graphs and retained 0x07 trees fail with codec.dna.history-write-unsupported, and overwriting an existing .dna target that retains History is refused. The category stays omitted because History is read/display only and deep History write-back is not enabled.",
    },
    {
      feature: "provenance",
      reason:
        "SnapGene files carry no core provenance records; R3a records file metadata but does not fabricate history provenance.",
    },
    {
      feature: "edit-markers",
      reason:
        "SnapGene files have no core edit-marker representation; edit markers are preserved only in SlapGene project files (R3b).",
    },
  ] as const),
});

/**
 * The v2 `.sdna` container is the lossless native format: every canonical
 * document field, History graph, save point and preserved legacy payload is
 * stored as validated JSON. The v1 reader was deleted with the decision not to
 * import pre-rewrite projects (AGENT_REQUESTS.md), so there are no per-import
 * omissions left to describe; the v2 container is the only project format.
 */
export const PROJECT_CAPABILITIES: RepositoryCapabilities = Object.freeze({
  formatId: FORMAT_IDS.opengeneProject,
  formatVersion: "2",
  preserves: Object.freeze([
    "feature-ids",
    "primer-ids",
    "primer-preparation-metadata",
    "translation-ids",
    "qualifiers",
    "unknown-metadata",
    "history",
    "methylation",
    "provenance",
    "edit-markers",
  ] as const),
  omissions: Object.freeze([] as const),
});

export const GENBANK_CAPABILITIES: RepositoryCapabilities = Object.freeze({
  formatId: FORMAT_IDS.genbank,
  formatVersion: "1",
  preserves: Object.freeze(["feature-ids", "qualifiers", "unknown-metadata"] as const),
  omissions: Object.freeze([
    {
      feature: "primer-ids",
      reason:
        "GenBank has no core primer record. primer_bind annotations are preserved as features with their qualifiers; core primer records are not synthesized in R3a.",
    },
    {
      feature: "primer-preparation-metadata",
      reason:
        "GenBank has no field for the core primer preparation facts (5' tail, annealer split, overlap and annealing Tm, GC) or the core binding span and occurrence id; only an SlapGene project keeps them.",
    },
    {
      feature: "translation-ids",
      reason:
        "The /translation qualifier and CDS features survive as ordered qualifiers, but R3a does not synthesize core translation records; translation authoring belongs to R5b.",
    },
    {
      feature: "history",
      reason:
        "GenBank has no SlapGene History graph; history persistence belongs to the project codec in R3b.",
    },
    {
      feature: "methylation",
      reason:
        "GenBank has no Dam/Dcm/EcoKI flag representation; methylation state is not round-tripped through GenBank.",
    },
    {
      feature: "provenance",
      reason:
        "GenBank carries no core provenance records; R3a preserves comments/extra lines as metadata rather than fabricating provenance.",
    },
    {
      feature: "edit-markers",
      reason:
        "GenBank has no core edit-marker representation; edit markers are preserved only in SlapGene project files (R3b).",
    },
  ] as const),
});

/**
 * FASTA preserves only the record text: the identifier, description and
 * residues. There is no feature, primer, quality, topology or history syntax to
 * carry the other categories, so each is an explicit omission rather than an
 * untracked loss.
 */
export const FASTA_CAPABILITIES: RepositoryCapabilities = Object.freeze({
  formatId: FORMAT_IDS.fasta,
  formatVersion: "1",
  preserves: Object.freeze(["unknown-metadata"] as const),
  omissions: Object.freeze([
    {
      feature: "feature-ids",
      reason:
        "FASTA has no feature table; features and their stable IDs are omitted when a document is written to FASTA.",
    },
    {
      feature: "primer-ids",
      reason:
        "FASTA has no primer representation; primer records and their stable IDs are omitted.",
    },
    {
      feature: "primer-preparation-metadata",
      reason:
        "FASTA has no primer record, so the core preparation facts (tail, annealer split, Tm, GC) and binding span are omitted; only an SlapGene project keeps them.",
    },
    {
      feature: "translation-ids",
      reason:
        "FASTA has no translation representation; translation records and their stable IDs are omitted.",
    },
    {
      feature: "qualifiers",
      reason: "FASTA headers are not a qualifier table; ordered feature qualifiers are omitted.",
    },
    {
      feature: "history",
      reason:
        "FASTA has no SlapGene History graph; History is omitted and a save with History is reported as not persisted.",
    },
    {
      feature: "methylation",
      reason: "FASTA has no Dam/Dcm/EcoKI flag representation; methylation is omitted.",
    },
    {
      feature: "provenance",
      reason:
        "FASTA cannot hold provenance records; provenance is omitted rather than encoded into the description.",
    },
    {
      feature: "edit-markers",
      reason: "FASTA has no core edit-marker representation; edit markers are omitted.",
    },
  ] as const),
});

/**
 * FASTQ preserves the record header and, additionally, the Phred quality
 * string and offset in `metadata.fastq`; the core document has no first-class
 * quality field. Every annotation category is absent from the format.
 */
export const FASTQ_CAPABILITIES: RepositoryCapabilities = Object.freeze({
  formatId: FORMAT_IDS.fastq,
  formatVersion: "1",
  preserves: Object.freeze(["unknown-metadata"] as const),
  omissions: Object.freeze([
    {
      feature: "feature-ids",
      reason:
        "FASTQ has no feature table; features and their stable IDs are omitted. The quality string itself is preserved through metadata.",
    },
    {
      feature: "primer-ids",
      reason:
        "FASTQ has no primer representation; primer records and their stable IDs are omitted.",
    },
    {
      feature: "primer-preparation-metadata",
      reason:
        "FASTQ has no primer record, so the core preparation facts (tail, annealer split, Tm, GC) and binding span are omitted; only an SlapGene project keeps them.",
    },
    {
      feature: "translation-ids",
      reason:
        "FASTQ has no translation representation; translation records and their stable IDs are omitted.",
    },
    {
      feature: "qualifiers",
      reason: "FASTQ headers are not a qualifier table; ordered feature qualifiers are omitted.",
    },
    {
      feature: "history",
      reason:
        "FASTQ has no SlapGene History graph; History is omitted and a save with History is reported as not persisted.",
    },
    {
      feature: "methylation",
      reason: "FASTQ has no Dam/Dcm/EcoKI flag representation; methylation is omitted.",
    },
    {
      feature: "provenance",
      reason:
        "FASTQ cannot hold provenance records; provenance is omitted rather than encoded into the header.",
    },
    {
      feature: "edit-markers",
      reason: "FASTQ has no core edit-marker representation; edit markers are omitted.",
    },
  ] as const),
});

/**
 * EMBL preserves ordered qualifiers, the index-derived feature IDs and unknown
 * header lines. Primers, translations, History, methylation, provenance and
 * edit markers have no EMBL syntax and are explicit omissions. A changed
 * History never round-trips through a flat file.
 */
export const EMBL_CAPABILITIES: RepositoryCapabilities = Object.freeze({
  formatId: FORMAT_IDS.embl,
  formatVersion: "1",
  preserves: Object.freeze(["feature-ids", "qualifiers", "unknown-metadata"] as const),
  omissions: Object.freeze([
    {
      feature: "primer-ids",
      reason:
        "EMBL has no core primer record; primer_bind features survive as features with their qualifiers, but core primer records and their stable IDs are omitted.",
    },
    {
      feature: "primer-preparation-metadata",
      reason:
        "EMBL has no field for the core primer preparation facts (5' tail, annealer split, overlap and annealing Tm, GC) or the core binding span and occurrence id; only an SlapGene project keeps them.",
    },
    {
      feature: "translation-ids",
      reason:
        "The /translation qualifier survives as an ordered qualifier, but core translation records and their stable IDs are not synthesized.",
    },
    {
      feature: "history",
      reason:
        "EMBL has no SlapGene History graph; History is omitted and a save with History is reported as not persisted.",
    },
    {
      feature: "methylation",
      reason: "EMBL has no Dam/Dcm/EcoKI flag representation; methylation is omitted.",
    },
    {
      feature: "provenance",
      reason:
        "EMBL has no core provenance record; unknown header lines are preserved as metadata rather than fabricating provenance.",
    },
    {
      feature: "edit-markers",
      reason: "EMBL has no core edit-marker representation; edit markers are omitted.",
    },
  ] as const),
});
