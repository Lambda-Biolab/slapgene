/**
 * Catalog and value helpers behind the three primer insertion tools.
 *
 * The tools in this directory are presentational: they render one catalog
 * choice and hand the caller a `PrimerInsertion`; this module owns every value
 * they compose. It is pure, has no React import and never reads a document,
 * the store or the science engine.
 *
 * Short features are ported verbatim from the legacy primer 5' extension
 * library; the eight DNA sequences are quoted in `PRIMER_SHORT_FEATURES` with
 * their provenance. Codons
 * and recognition sequences are never copied here: they come from
 * `@slapgene/science`, so the tool cannot drift from the genetic codes or the
 * enzyme catalog the rest of the application searches.
 *
 * Orientation is explicit. Each resolver takes `reverseComplemented` and flips
 * the composed segment as a whole, which is what the user sees after choosing a
 * bottom-strand orientation. A refusal is a named value, never an empty or
 * ambiguous insertion: the tool disables Insert on a refusal and shows its
 * message.
 */
import {
  codonTableById,
  fullEnzymeDefinitions,
  reverseComplement,
  SUPPORTED_CODON_TABLES,
  type EnzymeDefinition,
} from "@slapgene/science";

import { PROTEIN_AMINO_ACID_INFO } from "../../protein-properties-model";
import type { PrimerInsertion } from "./primer-contracts";

/** Where one short feature and its DNA came from. */
interface PrimerShortFeatureProvenance {
  /** The legacy library the sequence is quoted from. */
  readonly source: string;
  /** Why the sequence is safe to redistribute. */
  readonly license: string;
  /** What the sequence is, for a reader checking it independently. */
  readonly reference: string;
}

/** One named peptide tag or promoter offered by the short-feature tool. */
export interface PrimerShortFeatureDefinition {
  readonly name: string;
  readonly sequence: string;
  readonly provenance: PrimerShortFeatureProvenance;
}

const SHORT_FEATURE_SOURCE = "legacy primer short-feature catalog";
const SHORT_FEATURE_LICENSE = "public-domain-fact";
const SHORT_FEATURE_REFERENCE =
  "Published peptide-tag and promoter DNA sequences, 5'->3', carried by the " +
  "legacy primer 5' extension builder";

function shortFeature(name: string, sequence: string): PrimerShortFeatureDefinition {
  return {
    name,
    sequence,
    provenance: {
      source: SHORT_FEATURE_SOURCE,
      license: SHORT_FEATURE_LICENSE,
      reference: SHORT_FEATURE_REFERENCE,
    },
  };
}

/**
 * The eight legacy short features, in library order and byte-for-byte as the
 * Python catalog defines them. Do not regenerate or optimise these sequences:
 * they are the tags and promoters the legacy primer builder inserted.
 */
export const PRIMER_SHORT_FEATURES: readonly PrimerShortFeatureDefinition[] = Object.freeze([
  shortFeature("6xHis", "CACCATCACCATCACCAT"),
  shortFeature("FLAG", "GATTACAAGGATGACGATGACAAG"),
  shortFeature("HA", "TACCCATACGATGTTCCAGATTACGCT"),
  shortFeature("V5", "GGTAAGCCTATCCCTAACCCTCTCCTCGGTCTCGATTCTACG"),
  shortFeature("Myc", "GAACAAAAACTCATCTCAGAAGAGGATCTG"),
  shortFeature("T7 promoter", "TAATACGACTCACTATAGGG"),
  shortFeature("SP6 promoter", "ATTTAGGTGACACTATAG"),
  shortFeature("lac operator", "AATTGTGAGCGGATAACAATT"),
]);

/** Every shipped enzyme, resolved once; the tool never rebuilds the catalog. */
export const PRIMER_INSERTION_ENZYMES: readonly EnzymeDefinition[] =
  Object.freeze(fullEnzymeDefinitions());

/** Standard one-letter residue order, alphabetical by three-letter code. */
const AMINO_ACID_ORDER: readonly string[] = Object.freeze([
  "A",
  "R",
  "N",
  "D",
  "C",
  "Q",
  "E",
  "G",
  "H",
  "I",
  "L",
  "K",
  "M",
  "F",
  "P",
  "S",
  "T",
  "W",
  "Y",
  "V",
]);

/** The three-letter code for a standard residue, or null. */
function aminoAcidCode(residue: string): string | null {
  return PROTEIN_AMINO_ACID_INFO[residue]?.code ?? null;
}

/** One amino acid the selected genetic code translates. */
interface PrimerAminoAcidOption {
  readonly residue: string;
  readonly code: string;
  readonly name: string;
  /** Display label in the SnapGene form, e.g. `Ala (A)`. */
  readonly label: string;
}

/** One codon of a selected residue, labelled with its amino acid. */
interface PrimerCodonOption {
  readonly codon: string;
  /** Display label in the SnapGene form, e.g. `Ala (GCA)`. */
  readonly label: string;
}

/** A genetic code the tool offers. */
interface PrimerCodonTableOption {
  readonly id: number;
  readonly name: string;
}

/** One enzyme row the searchable list shows. */
interface PrimerEnzymeOption {
  readonly value: string;
  readonly label: string;
  readonly description: string;
}

/** Normalized upstream bases, or the refusal that names the bad character. */
type PrimerUpstreamResult =
  | { readonly ok: true; readonly value: string }
  | {
      readonly ok: false;
      readonly code: "primer-insertion.invalid-upstream";
      readonly message: string;
    };

/** A composed insertion, or the refusal that keeps Insert disabled. */
export type PrimerInsertionResolution =
  | { readonly ok: true; readonly insertion: PrimerInsertion }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The genetic codes the codon tool offers, in NCBI order. */
export function primerCodonTables(): readonly PrimerCodonTableOption[] {
  return SUPPORTED_CODON_TABLES.map((table) => ({ id: table.id, name: table.name }));
}

/** The standard residues `tableId` translates, excluding stops and ambiguity. */
export function primerAminoAcids(tableId: number): readonly PrimerAminoAcidOption[] {
  const table = codonTableById(tableId);
  if (table === undefined) return [];
  const coded = new Set(Object.values(table.codons));
  const options: PrimerAminoAcidOption[] = [];
  for (const residue of AMINO_ACID_ORDER) {
    if (!coded.has(residue)) continue;
    const entry = PROTEIN_AMINO_ACID_INFO[residue];
    if (entry === undefined) continue;
    options.push({
      residue,
      code: entry.code,
      name: entry.name,
      label: `${entry.code} (${residue})`,
    });
  }
  return options;
}

/**
 * The codons `tableId` uses for `aminoAcid`, in table order.
 *
 * A stop (`*`), an ambiguity code (`X`, `B`, `Z`, `J`) or an unshipped table
 * returns no codons: the tool must not offer a codon it cannot name.
 */
export function primerCodonOptions(
  tableId: number,
  aminoAcid: string,
): readonly PrimerCodonOption[] {
  const residue = aminoAcid.trim().toUpperCase();
  if (!AMINO_ACID_ORDER.includes(residue)) return [];
  const table = codonTableById(tableId);
  if (table === undefined) return [];
  const code = aminoAcidCode(residue);
  if (code === null) return [];
  const options: PrimerCodonOption[] = [];
  for (const [codon, coded] of Object.entries(table.codons)) {
    if (coded === residue) options.push({ codon, label: `${code} (${codon})` });
  }
  return options;
}

/** One short feature by name, case-insensitively, or null. */
export function findPrimerShortFeature(
  name: string,
  features: readonly PrimerShortFeatureDefinition[] = PRIMER_SHORT_FEATURES,
): PrimerShortFeatureDefinition | null {
  const wanted = name.trim().toUpperCase();
  if (wanted.length === 0) return null;
  return features.find((feature) => feature.name.toUpperCase() === wanted) ?? null;
}

/** One catalog enzyme by name, case-insensitively, or null. */
export function findInsertionEnzyme(
  name: string,
  enzymes: readonly EnzymeDefinition[] = PRIMER_INSERTION_ENZYMES,
): EnzymeDefinition | null {
  const wanted = name.trim().toUpperCase();
  if (wanted.length === 0) return null;
  return enzymes.find((enzyme) => enzyme.name.toUpperCase() === wanted) ?? null;
}

/** The searchable-list rows for `enzymes`. */
export function primerEnzymeOptions(
  enzymes: readonly EnzymeDefinition[] = PRIMER_INSERTION_ENZYMES,
): readonly PrimerEnzymeOption[] {
  return enzymes.map((enzyme) => ({
    value: enzyme.name,
    label: enzyme.name,
    description: enzyme.site,
  }));
}

/**
 * Normalize the optional upstream bases.
 *
 * Whitespace and case are formatting, so they are dropped and uppercased. The
 * field is concrete DNA only: an ambiguity code would silently change which
 * bases the primer carries, so it is refused by name. An empty string is valid
 * because upstream bases are optional.
 */
export function normaliseUpstreamBases(raw: string): PrimerUpstreamResult {
  const value = raw.replace(/\s+/gu, "").toUpperCase();
  if (/^[ACGT]*$/u.test(value)) return { ok: true, value };
  const invalid = /[^ACGT]/u.exec(value)?.[0] ?? "?";
  return {
    ok: false,
    code: "primer-insertion.invalid-upstream",
    message:
      `The "${invalid}" character is not a concrete DNA base. ` +
      "Use A, C, G or T for the upstream bases; ambiguity codes are not accepted.",
  };
}

/** Flip a segment when the caller chose the reverse-complement orientation. */
function orient(sequence: string, reverseComplemented: boolean): string {
  return reverseComplemented ? reverseComplement(sequence) : sequence;
}

/**
 * IUPAC codes that stand for more than one base. A recognition site publishing
 * one of these is not a definite oligo; the tool must say so.
 */
const IUPAC_AMBIGUITY_CODES = "RYSWKMBDHVN";

/**
 * The distinct ambiguity codes `site` publishes, in the order they appear.
 *
 * This is information about the catalog motif, never a rewrite of it: the
 * insertion keeps the published site, and the tool warns that synthesis has to
 * resolve the codes instead of presenting a definite A/C/G/T purchase sequence.
 */
export function motifAmbiguityCodes(site: string): readonly string[] {
  const found: string[] = [];
  for (const base of site.toUpperCase()) {
    if (IUPAC_AMBIGUITY_CODES.includes(base) && !found.includes(base)) found.push(base);
  }
  return found;
}

/** Label the orientation so a highlighted span is not misread. */
function orientationLabel(label: string, reverseComplemented: boolean): string {
  return reverseComplemented ? `${label} · reverse complement` : label;
}

/** The insertion request the codon tool composes. */
interface PrimerCodonInsertionRequest {
  readonly tableId: number;
  /** One-letter standard residue the user chose. */
  readonly aminoAcid: string;
  readonly codon: string;
  readonly reverseComplemented?: boolean;
}

/**
 * Compose one codon insertion, or the refusal that keeps Insert disabled.
 *
 * The codon must be one this table actually uses for the chosen residue; a
 * stale selection after a table or residue change is refused instead of
 * inserting the previous table's codon.
 */
export function codonInsertion(request: PrimerCodonInsertionRequest): PrimerInsertionResolution {
  const table = codonTableById(request.tableId);
  if (table === undefined) {
    return {
      ok: false,
      code: "primer-insertion.unknown-codon-table",
      message: `Genetic code ${String(request.tableId)} is not a shipped codon table.`,
    };
  }
  const residue = request.aminoAcid.trim().toUpperCase();
  if (residue.length === 0) {
    return {
      ok: false,
      code: "primer-insertion.no-codon",
      message: "Choose an amino acid before inserting a codon.",
    };
  }
  const codon = request.codon.trim().toUpperCase();
  if (codon.length === 0) {
    return {
      ok: false,
      code: "primer-insertion.no-codon",
      message: "Choose one of the offered codons before inserting.",
    };
  }
  const option = primerCodonOptions(request.tableId, residue).find(
    (candidate) => candidate.codon === codon,
  );
  if (option === undefined) {
    return {
      ok: false,
      code: "primer-insertion.no-codon",
      message:
        `${codon} is not a ${table.name} codon for ${residue}. ` +
        "Choose one of the codons the selected genetic code offers.",
    };
  }
  const reverseComplemented = request.reverseComplemented === true;
  return {
    ok: true,
    insertion: {
      sequence: orient(codon, reverseComplemented),
      kind: "codon",
      label: orientationLabel(option.label, reverseComplemented),
    },
  };
}

/** The insertion request the enzyme tool composes. */
interface PrimerEnzymeInsertionRequest {
  readonly enzyme: string;
  /** Optional bases 5' of the recognition site; concrete ACGT only. */
  readonly upstreamBases?: string;
  readonly reverseComplemented?: boolean;
}

/**
 * Compose one restriction-site insertion, or the refusal that keeps Insert
 * disabled.
 *
 * The recognition sequence is the catalog's own `site`, including any IUPAC
 * code it publishes (for example `CCWGG` for EcoRII). It is never rewritten to
 * an `N` placeholder. Upstream bases are prepended in the primer's 5'->3'
 * orientation and the whole segment is flipped together when reverse
 * complementing, so the site and its context stay in one piece.
 *
 * The returned insertion names its two parts relative to `sequence`:
 * `recognition` is the motif alone and `flank` is the upstream bases, which are
 * absent when the user added none. Flipping the segment moves the motif to the
 * front of the inserted bases, so the spans are computed after the flip rather
 * than copied: each still covers exactly the bases it names.
 */
export function enzymeInsertion(request: PrimerEnzymeInsertionRequest): PrimerInsertionResolution {
  const enzyme = findInsertionEnzyme(request.enzyme);
  if (enzyme === null) {
    return {
      ok: false,
      code: "primer-insertion.unknown-enzyme",
      message:
        request.enzyme.trim().length === 0
          ? "Choose a restriction enzyme before inserting its site."
          : `The enzyme ${JSON.stringify(request.enzyme)} is not in the shipped catalog.`,
    };
  }
  const upstream = normaliseUpstreamBases(request.upstreamBases ?? "");
  if (!upstream.ok) return upstream;
  const reverseComplemented = request.reverseComplemented === true;
  const motifLength = enzyme.site.length;
  const flankLength = upstream.value.length;
  const motif = reverseComplemented
    ? { start: 0, end: motifLength }
    : { start: flankLength, end: flankLength + motifLength };
  const flank = reverseComplemented
    ? { start: motifLength, end: motifLength + flankLength }
    : { start: 0, end: flankLength };
  return {
    ok: true,
    insertion: {
      sequence: orient(upstream.value + enzyme.site, reverseComplemented),
      kind: "restriction-site",
      label: orientationLabel(enzyme.name, reverseComplemented),
      recognition: motif,
      ...(flankLength === 0 ? {} : { flank }),
    },
  };
}

/** The insertion request the short-feature tool composes. */
interface PrimerShortFeatureInsertionRequest {
  readonly feature: string;
  readonly reverseComplemented?: boolean;
}

/** Compose one short-feature insertion, or the refusal that keeps Insert disabled. */
export function shortFeatureInsertion(
  request: PrimerShortFeatureInsertionRequest,
): PrimerInsertionResolution {
  const feature = findPrimerShortFeature(request.feature);
  if (feature === null) {
    return {
      ok: false,
      code: "primer-insertion.unknown-feature",
      message:
        request.feature.trim().length === 0
          ? "Choose a short feature before inserting it."
          : `The short feature ${JSON.stringify(request.feature)} is not in the shipped catalog.`,
    };
  }
  const reverseComplemented = request.reverseComplemented === true;
  return {
    ok: true,
    insertion: {
      sequence: orient(feature.sequence, reverseComplemented),
      kind: "short-feature",
      label: orientationLabel(feature.name, reverseComplemented),
    },
  };
}
