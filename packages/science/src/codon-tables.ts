/**
 * NCBI genetic codes used by translation and ORF finding.
 *
 * Every table NCBI currently defines in the 1-33 range is shipped: 1-6, 9-16
 * and 21-33. NCBI leaves 7, 8, 17, 18, 19 and 20 unassigned; those ids stay
 * absent and are rejected by name, never mapped to a neighbouring code.
 *
 * The 64-codon maps are the public NCBI translation tables, recorded from the
 * NCBI Genetic Codes page (last updated Sep. 23, 2024) and cross-checked
 * against Biopython 1.87 `Bio.Data.CodonTable` offline. Biopython is a test
 * oracle only; it is not a runtime dependency. Tables where NCBI marks a codon
 * as both a sense codon and a stop (27, 28 and 31) keep the sense residue in
 * `codons` and also list the codon in `stopCodons`, matching Biopython's
 * `forward_table` plus `stop_codons` split.
 *
 * ORF start codons follow the legacy finder, not the full NCBI start list:
 * table 1 recognises only ATG (the legacy `_STANDARD_START_CODONS`), while
 * every other table uses the Biopython/NCBI start list.
 *
 * Translation ambiguity also follows the legacy paths: table 1 uses the exact
 * local dictionary, so any codon outside it is `X`; every other table
 * reproduces Biopython's IUPAC-degenerate resolution (`GCN` -> `A`, `AGR` ->
 * `*` for table 2, `TAR` -> `Q` for table 6), resolved by expansion and
 * returning `X` when the expansions disagree outside the standard `B`/`Z`/`J`
 * pairs.
 */

/** The 64-codon standard code (NCBI table 1); stops are `*`. */
const STANDARD_CODONS: Readonly<Record<string, string>> = {
  TTT: "F",
  TTC: "F",
  TTA: "L",
  TTG: "L",
  CTT: "L",
  CTC: "L",
  CTA: "L",
  CTG: "L",
  ATT: "I",
  ATC: "I",
  ATA: "I",
  ATG: "M",
  GTT: "V",
  GTC: "V",
  GTA: "V",
  GTG: "V",
  TCT: "S",
  TCC: "S",
  TCA: "S",
  TCG: "S",
  CCT: "P",
  CCC: "P",
  CCA: "P",
  CCG: "P",
  ACT: "T",
  ACC: "T",
  ACA: "T",
  ACG: "T",
  GCT: "A",
  GCC: "A",
  GCA: "A",
  GCG: "A",
  TAT: "Y",
  TAC: "Y",
  TAA: "*",
  TAG: "*",
  CAT: "H",
  CAC: "H",
  CAA: "Q",
  CAG: "Q",
  AAT: "N",
  AAC: "N",
  AAA: "K",
  AAG: "K",
  GAT: "D",
  GAC: "D",
  GAA: "E",
  GAG: "E",
  TGT: "C",
  TGC: "C",
  TGA: "*",
  TGG: "W",
  CGT: "R",
  CGC: "R",
  CGA: "R",
  CGG: "R",
  AGT: "S",
  AGC: "S",
  AGA: "R",
  AGG: "R",
  GGT: "G",
  GGC: "G",
  GGA: "G",
  GGG: "G",
};

/** Table 2 differs from the standard code at four codons. */
const TABLE_2_CODONS: Readonly<Record<string, string>> = {
  ...STANDARD_CODONS,
  TGA: "W",
  ATA: "M",
  AGA: "*",
  AGG: "*",
};

export interface CodonTableDefinition {
  readonly id: number;
  readonly name: string;
  readonly codons: Readonly<Record<string, string>>;
  readonly startCodons: readonly string[];
  readonly stopCodons: readonly string[];
  /** Resolve IUPAC-degenerate codons the way Biopython's table path does. */
  readonly resolveAmbiguousCodons: boolean;
}

/** Every NCBI genetic code in the contract's 1-33 parameter range. */
export const SUPPORTED_CODON_TABLES: readonly CodonTableDefinition[] = [
  {
    id: 1,
    name: "Standard",
    codons: STANDARD_CODONS,
    startCodons: ["ATG"],
    stopCodons: ["TAA", "TAG", "TGA"],
    resolveAmbiguousCodons: false,
  },
  {
    id: 2,
    name: "Vertebrate Mitochondrial",
    codons: TABLE_2_CODONS,
    startCodons: ["ATT", "ATC", "ATA", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG", "AGA", "AGG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 3,
    name: "Yeast Mitochondrial",
    codons: {
      ...STANDARD_CODONS,
      TGA: "W",
      CTT: "T",
      CTC: "T",
      CTA: "T",
      CTG: "T",
      ATA: "M",
    },
    startCodons: ["ATA", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 4,
    name: "Mold, Protozoan, and Coelenterate Mitochondrial and Mycoplasma/Spiroplasma",
    codons: { ...STANDARD_CODONS, TGA: "W" },
    startCodons: ["TTA", "TTG", "CTG", "ATT", "ATC", "ATA", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 5,
    name: "Invertebrate Mitochondrial",
    codons: { ...STANDARD_CODONS, TGA: "W", ATA: "M", AGA: "S", AGG: "S" },
    startCodons: ["TTG", "ATT", "ATC", "ATA", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 6,
    name: "Ciliate, Dasycladacean and Hexamita Nuclear",
    codons: { ...STANDARD_CODONS, TAA: "Q", TAG: "Q" },
    startCodons: ["ATG"],
    stopCodons: ["TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 9,
    name: "Echinoderm and Flatworm Mitochondrial",
    codons: { ...STANDARD_CODONS, TGA: "W", AAA: "N", AGA: "S", AGG: "S" },
    startCodons: ["ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 10,
    name: "Euplotid Nuclear",
    codons: { ...STANDARD_CODONS, TGA: "C" },
    startCodons: ["ATG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 11,
    name: "Bacterial, Archaeal and Plant Plastid",
    codons: STANDARD_CODONS,
    startCodons: ["TTG", "CTG", "ATT", "ATC", "ATA", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 12,
    name: "Alternative Yeast Nuclear",
    codons: { ...STANDARD_CODONS, CTG: "S" },
    startCodons: ["CTG", "ATG"],
    stopCodons: ["TAA", "TAG", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 13,
    name: "Ascidian Mitochondrial",
    codons: { ...STANDARD_CODONS, TGA: "W", ATA: "M", AGA: "G", AGG: "G" },
    startCodons: ["TTG", "ATA", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 14,
    name: "Alternative Flatworm Mitochondrial",
    codons: { ...STANDARD_CODONS, TAA: "Y", TGA: "W", AAA: "N", AGA: "S", AGG: "S" },
    startCodons: ["ATG"],
    stopCodons: ["TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 15,
    name: "Blepharisma Nuclear",
    codons: { ...STANDARD_CODONS, TAG: "Q" },
    startCodons: ["ATG"],
    stopCodons: ["TAA", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 16,
    name: "Chlorophycean Mitochondrial",
    codons: { ...STANDARD_CODONS, TAG: "L" },
    startCodons: ["ATG"],
    stopCodons: ["TAA", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 21,
    name: "Trematode Mitochondrial",
    codons: { ...STANDARD_CODONS, TGA: "W", ATA: "M", AAA: "N", AGA: "S", AGG: "S" },
    startCodons: ["ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 22,
    name: "Scenedesmus obliquus Mitochondrial",
    codons: { ...STANDARD_CODONS, TCA: "*", TAG: "L" },
    startCodons: ["ATG"],
    stopCodons: ["TCA", "TAA", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 23,
    name: "Thraustochytrium Mitochondrial",
    codons: { ...STANDARD_CODONS, TTA: "*" },
    startCodons: ["ATT", "ATG", "GTG"],
    stopCodons: ["TTA", "TAA", "TAG", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 24,
    name: "Rhabdopleuridae Mitochondrial",
    codons: { ...STANDARD_CODONS, TGA: "W", AGA: "S", AGG: "K" },
    startCodons: ["TTG", "CTG", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 25,
    name: "Candidate Division SR1 and Gracilibacteria",
    codons: { ...STANDARD_CODONS, TGA: "G" },
    startCodons: ["TTG", "ATG", "GTG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 26,
    name: "Pachysolen tannophilus Nuclear",
    codons: { ...STANDARD_CODONS, CTG: "A" },
    startCodons: ["CTG", "ATG"],
    stopCodons: ["TAA", "TAG", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 27,
    name: "Karyorelict Nuclear",
    codons: { ...STANDARD_CODONS, TAA: "Q", TAG: "Q", TGA: "W" },
    startCodons: ["ATG"],
    // TGA is both tryptophan and a stop; Biopython keeps it in both sets too.
    stopCodons: ["TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 28,
    name: "Condylostoma Nuclear",
    codons: { ...STANDARD_CODONS, TAA: "Q", TAG: "Q", TGA: "W" },
    startCodons: ["ATG"],
    stopCodons: ["TAA", "TAG", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 29,
    name: "Mesodinium Nuclear",
    codons: { ...STANDARD_CODONS, TAA: "Y", TAG: "Y" },
    startCodons: ["ATG"],
    stopCodons: ["TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 30,
    name: "Peritrich Nuclear",
    codons: { ...STANDARD_CODONS, TAA: "E", TAG: "E" },
    startCodons: ["ATG"],
    stopCodons: ["TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 31,
    name: "Blastocrithidia Nuclear",
    codons: { ...STANDARD_CODONS, TAA: "E", TAG: "E", TGA: "W" },
    startCodons: ["ATG"],
    stopCodons: ["TAA", "TAG"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 32,
    name: "Balanophoraceae Plastid",
    codons: { ...STANDARD_CODONS, TAG: "W" },
    startCodons: ["TTG", "CTG", "ATT", "ATC", "ATA", "ATG", "GTG"],
    stopCodons: ["TAA", "TGA"],
    resolveAmbiguousCodons: true,
  },
  {
    id: 33,
    name: "Cephalodiscidae Mitochondrial UAA-Tyr",
    codons: { ...STANDARD_CODONS, TAA: "Y", TGA: "W", AGA: "S", AGG: "K" },
    startCodons: ["TTG", "CTG", "ATG", "GTG"],
    stopCodons: ["TAG"],
    resolveAmbiguousCodons: true,
  },
];

export const SUPPORTED_CODON_TABLE_IDS: readonly number[] = SUPPORTED_CODON_TABLES.map(
  (table) => table.id,
);

/** Ids NCBI leaves unassigned inside the contract's 1-33 parameter range. */
export const UNASSIGNED_CODON_TABLE_IDS: readonly number[] = [7, 8, 17, 18, 19, 20];

export function codonTableById(id: number): CodonTableDefinition | undefined {
  return SUPPORTED_CODON_TABLES.find((table) => table.id === id);
}

/** IUPAC DNA code to the concrete bases it represents. */
const IUPAC_BASES: Readonly<Record<string, string>> = {
  A: "A",
  C: "C",
  G: "G",
  T: "T",
  U: "T",
  R: "AG",
  Y: "CT",
  S: "CG",
  W: "AT",
  K: "GT",
  M: "AC",
  B: "CGT",
  D: "AGT",
  H: "ACT",
  V: "ACG",
  N: "ACGT",
};

function expandAmbiguousCodon(codon: string): readonly string[] | undefined {
  let variants: string[] = [""];
  for (const code of codon) {
    const bases = IUPAC_BASES[code];
    if (bases === undefined) {
      return undefined;
    }
    const next: string[] = [];
    for (const prefix of variants) {
      for (const base of bases) {
        next.push(prefix + base);
      }
    }
    variants = next;
  }
  return variants;
}

/** Biopython's two-way ambiguity codes, in sorted-residue-pair order. */
const AMBIGUITY_CODES: Readonly<Record<string, string>> = { DN: "B", EQ: "Z", IL: "J" };

/** The residue each expansion translates to, or `undefined` if any is untranslatable. */
function expandedResidues(
  variants: readonly string[],
  table: CodonTableDefinition,
): Set<string> | undefined {
  const residues = new Set<string>();
  for (const variant of variants) {
    const aminoAcid = table.codons[variant];
    if (aminoAcid === undefined) {
      return undefined;
    }
    residues.add(aminoAcid);
  }
  return residues;
}

/** One residue, else B/Z/J for the standard pairs, else `X`. */
function ambiguityCode(residues: ReadonlySet<string>): string {
  if (residues.size === 1) {
    return residues.values().next().value ?? "X";
  }
  if (residues.size !== 2) {
    return "X";
  }
  return AMBIGUITY_CODES[[...residues].sort().join("")] ?? "X";
}

/**
 * The amino acid for one codon, or `X` for anything outside the table.
 *
 * Table 1 keeps the legacy exact-dictionary behaviour (an ambiguous codon is
 * `X`). Every other table reproduces Biopython's `Seq.translate`: an
 * IUPAC-degenerate codon resolves to one residue when all expansions agree;
 * the standard ambiguity codes `B` (D/N), `Z` (E/Q) and `J` (I/L) are returned
 * when the expansions differ only within those pairs; anything else is `X`.
 * A dual-coding stop (for example `TGA` in table 27) resolves to its sense
 * residue here, while ORF finding still uses it as a stop.
 */
export function aminoAcidFor(codon: string, table: CodonTableDefinition): string {
  const direct = table.codons[codon];
  if (direct !== undefined) {
    return direct;
  }
  if (!table.resolveAmbiguousCodons) {
    return "X";
  }
  const variants = expandAmbiguousCodon(codon);
  if (variants === undefined) {
    return "X";
  }
  const residues = expandedResidues(variants, table);
  return residues === undefined ? "X" : ambiguityCode(residues);
}
