/**
 * The Gibson-parity target experiment, generated in memory.
 *
 * REAL-OR-SYNTHETIC: the user's files `pIDMv5K-J23100-aeBlue-B1006.dna`
 * (circular, 2,445 bp) and `CAGA12-Luc2 reporter construct.dna` (linear,
 * 2,151 bp) are NOT present in this repository or in the sibling worktrees
 * searched on 20 Nov 2026 (see `docs/qa/gibson-parity/discrepancy-ledger.md`).
 * This module therefore builds deterministic, motif-free placeholder molecules
 * with exactly the reported lengths and coordinates. Every residue is
 * synthetic. Expectations derived from this module are labelled SYNTHETIC; no
 * assertion here may be reported as evidence about the real plasmids.
 *
 * The arithmetic is deliberately plain: slices, reverse complements and a
 * circular walk. No production planner, primer designer or amplifier is
 * imported, so these values can be the independent oracle for tests that do
 * call them.
 *
 * Coordinates
 * - Residues are 0-based internally; GenBank features and the app's Info panel
 *   are 1-based inclusive; product spans are 0-based half-open (as the Features
 *   table prints them).
 * - The vector removes residues 89..796 (708 bp) and retains 1,737 bp.
 * - The insert's `luc2` region is residues 301..1653 (1,353 bp).
 */

export interface ParityFeature {
  readonly label: string;
  readonly type: "misc_feature" | "CDS";
  /** 1-based inclusive, the GenBank convention. */
  readonly start: number;
  readonly end: number;
}

export const REAL_FILES_AVAILABLE = false;

/**
 * LOCUS names are kept short and say `synth`: no reader may mistake this
 * fixture for the real experiment. The real files are named in the ledger.
 */
export const VECTOR_NAME = "pIDMv5K_synth";
export const INSERT_NAME = "CAGA12_Luc2_syn";

export const VECTOR_LENGTH = 2445;
export const INSERT_LENGTH = 2151;

/** 1-based inclusive removed span and its length. */
export const REMOVED_START_ONE_BASED = 89;
export const REMOVED_END_ONE_BASED = 796;
export const REMOVED_LENGTH = REMOVED_END_ONE_BASED - REMOVED_START_ONE_BASED + 1;
export const RETAINED_LENGTH = VECTOR_LENGTH - REMOVED_LENGTH;

/** 1-based inclusive `luc2` region and its length. */
export const LUC2_START_ONE_BASED = 301;
export const LUC2_END_ONE_BASED = 1653;
export const LUC2_LENGTH = LUC2_END_ONE_BASED - LUC2_START_ONE_BASED + 1;

/** Fixed 40-base overlap offered by the primer dialog's 40-base mode. */
export const HOMOLOGY_LENGTH = 40;
/** Annealing length this oracle assumes; the science may choose another. */
export const ORACLE_BINDING_LENGTH = 20;

export const PRODUCT_LENGTH = RETAINED_LENGTH + LUC2_LENGTH;
export const INSERT_AMPLICON_LENGTH = HOMOLOGY_LENGTH + LUC2_LENGTH + HOMOLOGY_LENGTH;

/**
 * Vector annotations used to check remap across a replaced region. VEC_CORE
 * and VEC_ORI_TAIL survive; REMOVED_MARK is inside the removed span and must be
 * recorded as excluded rather than silently remapped.
 */
export const VECTOR_FEATURES: readonly ParityFeature[] = [
  { label: "VEC_ORI_TAIL", type: "misc_feature", start: 20, end: 60 },
  { label: "REMOVED_SPAN", type: "misc_feature", start: 89, end: 796 },
  { label: "REMOVED_REGION", type: "misc_feature", start: 300, end: 400 },
  { label: "VEC_CORE", type: "misc_feature", start: 1001, end: 1050 },
];

/** Insert annotations: the selected `luc2` CDS and a flank outside the window. */
export const INSERT_FEATURES: readonly ParityFeature[] = [
  { label: "LUC_FLANK", type: "misc_feature", start: 1, end: 100 },
  { label: "luc2", type: "CDS", start: LUC2_START_ONE_BASED, end: LUC2_END_ONE_BASED },
];

const BASES = "ACGT";
const COMPLEMENTS: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };

export function reverseComplement(sequence: string): string {
  return [...sequence]
    .reverse()
    .map((base) => COMPLEMENTS[base] ?? base)
    .join("");
}

/** One seeded LCG with the high bits used, as in the remediation fixture. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 16;
  };
}

/** A deterministic ~50% GC sequence with no run longer than four bases. */
export function generatedResidues(length: number, seed: number): string {
  const next = lcg(seed);
  const out: string[] = [];
  while (out.length < length) {
    const base = BASES[next() % 4]!;
    const run = out.length >= 4 && out.slice(-4).every((value) => value === out.at(-1));
    if (run && out.at(-1) === base) continue;
    out.push(base);
  }
  return out.join("");
}

export const VECTOR_RESIDUES = generatedResidues(VECTOR_LENGTH, 0x51ab_1e5);
export const INSERT_RESIDUES = generatedResidues(INSERT_LENGTH, 0x9e37_79b);

/** The retained backbone: V[797..2445] followed by V[1..88]. */
export function retainedBackbone(vector: string = VECTOR_RESIDUES): string {
  return `${vector.slice(REMOVED_END_ONE_BASED)}${vector.slice(0, REMOVED_START_ONE_BASED - 1)}`;
}

/** The removed bases themselves, for negative assertions. */
export function removedRegion(vector: string = VECTOR_RESIDUES): string {
  return vector.slice(REMOVED_START_ONE_BASED - 1, REMOVED_END_ONE_BASED);
}

/** The selected insert region, 0-based half-open. */
export function luc2Region(insert: string = INSERT_RESIDUES): string {
  return insert.slice(LUC2_START_ONE_BASED - 1, LUC2_END_ONE_BASED);
}

/** Overlap the vector end contributes: the last 40 bases of the backbone. */
export function vectorEndOverlap(backbone: string = retainedBackbone()): string {
  return backbone.slice(-HOMOLOGY_LENGTH);
}

/** Overlap the vector start contributes: the first 40 bases of the backbone. */
export function vectorStartOverlap(backbone: string = retainedBackbone()): string {
  return backbone.slice(0, HOMOLOGY_LENGTH);
}

/**
 * Vector inverse-PCR pair. The vector is amplified without extensions (the
 * insert primers carry the tails), so the pair is exactly two 20-base annealers
 * with no synthetic 5' bases.
 */
export interface OraclePrimer {
  readonly sequence: string;
  /** 0-based start of the annealing region on the top strand of the source. */
  readonly bindingStart: number;
  /** Annealing length in bases. */
  readonly bindingLength: number;
  /** Extra 5' bases not present in the template. */
  readonly tail: string;
}

export function oracleVectorForward(backbone: string = retainedBackbone()): OraclePrimer {
  const binding = backbone.slice(0, ORACLE_BINDING_LENGTH);
  return {
    // Backbone position 0 is vector residue 797 (0-based 796).
    sequence: binding,
    bindingStart: REMOVED_END_ONE_BASED,
    bindingLength: binding.length,
    tail: "",
  };
}

export function oracleVectorReverse(backbone: string = retainedBackbone()): OraclePrimer {
  const binding = backbone.slice(-ORACLE_BINDING_LENGTH);
  return {
    sequence: reverseComplement(binding),
    // Backbone's last base is vector residue 88 (0-based 87).
    bindingStart: REMOVED_START_ONE_BASED - 1 - binding.length,
    bindingLength: binding.length,
    tail: "",
  };
}

/** Insert PCR pair: vector end / vector start tails plus 20-base annealers. */
export function oracleInsertForward(insert = luc2Region()): OraclePrimer {
  const binding = insert.slice(0, ORACLE_BINDING_LENGTH);
  const tail = vectorEndOverlap();
  return {
    sequence: `${tail}${binding}`,
    bindingStart: LUC2_START_ONE_BASED - 1,
    bindingLength: binding.length,
    tail,
  };
}

export function oracleInsertReverse(insert = luc2Region()): OraclePrimer {
  const binding = reverseComplement(insert.slice(-ORACLE_BINDING_LENGTH));
  const tail = reverseComplement(vectorStartOverlap());
  return {
    sequence: `${tail}${binding}`,
    // 0-based start of the annealing region on the top strand.
    bindingStart: LUC2_END_ONE_BASED - ORACLE_BINDING_LENGTH,
    bindingLength: binding.length,
    tail,
  };
}

/**
 * Amplify a circular template between the pair's annealing sites, using only
 * the template's own residues. The product starts at the forward binding and
 * walks forward (wrapping once) through the reverse binding's last base.
 */
export function amplifyCircular(
  template: string,
  forward: OraclePrimer,
  reverse: OraclePrimer,
): string {
  const size = template.length;
  const forwardKmer = forward.sequence;
  const reverseKmer = reverseComplement(reverse.sequence);
  const starts = (kmer: string): readonly number[] => {
    const found: number[] = [];
    for (let start = 0; start < size; start += 1) {
      let matches = true;
      for (let offset = 0; offset < kmer.length; offset += 1) {
        if (template[(start + offset) % size] !== kmer[offset]) {
          matches = false;
          break;
        }
      }
      if (matches) found.push(start);
    }
    return found;
  };
  const forwardStarts = starts(forwardKmer);
  const reverseStarts = starts(reverseKmer);
  if (forwardStarts.length !== 1 || reverseStarts.length !== 1) {
    throw new Error(
      `circular amplification is ambiguous: ${String(forwardStarts.length)} forward and ${String(
        reverseStarts.length,
      )} reverse sites`,
    );
  }
  const start = forwardStarts[0]!;
  const end = (reverseStarts[0]! + reverse.bindingLength) % size;
  const length = (end - start + size) % size;
  if (length === 0) throw new Error("circular amplification spans the whole template");
  const product: string[] = [];
  for (let offset = 0; offset < length; offset += 1) {
    product.push(template[(start + offset) % size]!);
  }
  return product.join("");
}

/** Amplify a linear template, including the primers' synthetic 5' tails. */
export function amplifyLinear(
  template: string,
  forward: OraclePrimer,
  reverse: OraclePrimer,
): string {
  const forwardBinding = forward.sequence.slice(forward.tail.length);
  const reverseTopStrand = reverseComplement(reverse.sequence.slice(reverse.tail.length));
  const start = template.indexOf(forwardBinding);
  const end = template.indexOf(reverseTopStrand);
  if (start < 0 || end < 0 || end < start) {
    throw new Error("linear amplification could not place both primers on the template");
  }
  // The forward tail is already written 5'->3' on the top strand; the reverse
  // tail is written on the bottom strand, so the product carries its
  // reverse complement.
  return `${forward.tail}${template.slice(start, end + reverseTopStrand.length)}${reverseComplement(
    reverse.tail,
  )}`;
}

/** The vector inverse-PCR product: the retained backbone, byte for byte. */
export function oracleVectorAmplicon(): string {
  return amplifyCircular(VECTOR_RESIDUES, oracleVectorForward(), oracleVectorReverse());
}

/** The insert PCR product: vector end + luc2 + vector start. */
export function oracleInsertAmplicon(): string {
  return amplifyLinear(INSERT_RESIDUES, oracleInsertForward(), oracleInsertReverse());
}

/** The assembled circle: backbone followed by the selected luc2 region. */
export function oracleProduct(): string {
  return `${retainedBackbone()}${luc2Region()}`;
}

export interface OracleJunction {
  /** 0-based product position of the junction's first base. */
  readonly position: number;
  readonly overlap: number;
  readonly left: "vector" | "insert";
  readonly right: "vector" | "insert";
}

/** Junction 1 opens the insert; junction 2 closes the circle at +0. */
export const ORACLE_JUNCTIONS: readonly OracleJunction[] = [
  { position: RETAINED_LENGTH, overlap: HOMOLOGY_LENGTH, left: "vector", right: "insert" },
  { position: 0, overlap: HOMOLOGY_LENGTH, left: "insert", right: "vector" },
];

/** Product span of a surviving vector feature, 0-based half-open. */
export function productVectorSpan(feature: ParityFeature): { start: number; end: number } {
  const zeroStart = feature.start - 1;
  const zeroEnd = feature.end;
  const removedStart = REMOVED_START_ONE_BASED - 1;
  const removedEnd = REMOVED_END_ONE_BASED;
  if (zeroStart >= removedStart && zeroEnd <= removedEnd) {
    throw new Error(`${feature.label} is inside the removed region and has no product span`);
  }
  // The backbone is V[796..] then V[..88]; the tail starts after the first arc.
  const tailStart = VECTOR_LENGTH - removedEnd;
  if (zeroStart >= removedEnd) {
    return { start: zeroStart - removedEnd, end: zeroEnd - removedEnd };
  }
  return { start: tailStart + zeroStart, end: tailStart + zeroEnd };
}

/** Product span of the selected insert region, 0-based half-open. */
export function productInsertSpan(): { start: number; end: number } {
  return { start: RETAINED_LENGTH, end: PRODUCT_LENGTH };
}

/*
 * Primer binding coordinates: the science chooses the annealing length from
 * its Tm target, so the oracle fixes the start (the insert's kept start) and
 * the end (the product's last base) and derives the length from the designed
 * primer's own sequence minus its synthetic tail. Hard-coding a length here
 * would assert a Tm policy, not a coordinate contract.
 */

/**
 * Build the direct-fragment scenario: a linear vector and a linear insert whose
 * 40-base terminal sequences cross-match, so the Gibson operation can close the
 * circle without PCR or added tails.
 */
export interface DirectScenario {
  readonly vector: string;
  readonly insert: string;
  readonly product: string;
}

export function directScenario(): DirectScenario {
  const prefix = generatedResidues(HOMOLOGY_LENGTH, 0x1234_abcd);
  const suffix = generatedResidues(HOMOLOGY_LENGTH, 0x0bad_f00d);
  const vectorMiddle = generatedResidues(1920, 0x00c0_ffee);
  const insertMiddle = generatedResidues(520, 0x0000_1515);
  const vector = `${prefix}${vectorMiddle}${suffix}`;
  const insert = `${suffix}${insertMiddle}${prefix}`;
  return {
    vector,
    insert,
    product: `${vector}${insertMiddle}`,
  };
}

/** A direct insert whose shared ends are 15 bases: below Gibson's 20-base floor. */
export function shortOverlapScenario(): { readonly vector: string; readonly insert: string } {
  const prefix = generatedResidues(15, 0x0f0f_0f0f);
  const suffix = generatedResidues(15, 0xf0f0_f0f0);
  const vectorMiddle = generatedResidues(1920, 0x2222_3333);
  const insertMiddle = generatedResidues(520, 0x4444_5555);
  return {
    vector: `${prefix}${vectorMiddle}${suffix}`,
    insert: `${suffix}${insertMiddle}${prefix}`,
  };
}

/**
 * Verify that the synthetic molecules cannot form the assembly by accident:
 * the only long terminal homologies are the designed ones.
 */
export function fixtureConflicts(): readonly string[] {
  const conflicts: string[] = [];
  const backbone = retainedBackbone();
  const insert = luc2Region();
  const endOverlap = vectorEndOverlap(backbone);
  const startOverlap = vectorStartOverlap(backbone);
  for (const end of [endOverlap, startOverlap]) {
    const internal = insert.indexOf(end);
    if (internal >= 0) conflicts.push(`insert contains designed overlap at ${String(internal)}`);
  }
  if (insert === backbone) conflicts.push("insert equals backbone");
  if (oracleVectorAmplicon() !== backbone) conflicts.push("vector amplicon differs from backbone");
  if (oracleInsertAmplicon() !== `${endOverlap}${insert}${startOverlap}`) {
    conflicts.push("insert amplicon is not end + region + start");
  }
  const product = oracleProduct();
  if (product.length !== PRODUCT_LENGTH) {
    conflicts.push(`product length is ${String(product.length)}, not ${String(PRODUCT_LENGTH)}`);
  }
  if (!product.startsWith(backbone) || !product.endsWith(luc2Region())) {
    conflicts.push("product does not start with the backbone and end with luc2");
  }
  const direct = directScenario();
  if (
    !direct.product.endsWith(
      direct.insert.slice(HOMOLOGY_LENGTH, direct.insert.length - HOMOLOGY_LENGTH),
    )
  ) {
    conflicts.push("direct product did not keep the insert middle");
  }
  return conflicts;
}

/**
 * GP6 mixed direct + PCR fixture, spelled with the same literals as the unit
 * fixture in `test/unit/gibson-gp6-creation.test.ts`.
 *
 *   V (linear, whole)   = HC + VMID + HA
 *   D (linear, direct)  = HA + DMID + HB
 *   P (linear, PCR)     = PMID, amplified with an HB forward tail and an HC
 *                         reverse tail (the designed reverse primer carries
 *                         reverseComplement(HC))
 *
 * The arms are 25 bp and distinct, so the product walks V, then D's kept
 * DMID + HB, then P's kept PMID, closing P's HC tail onto V's HC prefix.
 * Nothing in this section calls a production planner: the product is plain
 * string concatenation and every feature span is a literal slice of it.
 */
export const MIXED_HA = "ACGTTGCAAGTCCTAGGCATTGCAG";
export const MIXED_HB = "TTGGCCAATTGGCCGTAACCGGTTA";
export const MIXED_HC = "GGCATCCGGATCCGCGGATCCTTAA";
export const MIXED_VMID = "GTGCAATCGGATCACTTGACCAGTTCAGGT";
export const MIXED_DMID = "CATGGCATTGACCTAGGCTA";
export const MIXED_PMID =
  "TTGACCGTATGCCTAGGCATTCAGGTACCTGCATAGCTTGGTACCGATCAGTTGCAGCTAGGCTAACGTTCAGATCGATC";

export const MIXED_VECTOR_NAME = "MIX_V_synth";
export const MIXED_DIRECT_NAME = "MIX_D_synth";
export const MIXED_PCR_NAME = "MIX_P_synth";

export interface MixedFeatureSpan {
  readonly name: string;
  /** 0-based half-open, exactly the Features table's printed coordinates. */
  readonly start: number;
  readonly end: number;
}

export interface MixedScenario {
  readonly vector: string;
  readonly direct: string;
  readonly pcrSource: string;
  readonly vectorFeatures: readonly ParityFeature[];
  readonly directFeatures: readonly ParityFeature[];
  readonly pcrFeatures: readonly ParityFeature[];
  /** V + DMID + HB + PMID; the direct row's HB survives once. */
  readonly product: string;
  readonly featureSpans: readonly MixedFeatureSpan[];
  /** The two requested terminal overlaps, as the wizard must design them. */
  readonly forwardTail: string;
  readonly reverseTail: string;
}

export function mixedScenario(): MixedScenario {
  const vector = `${MIXED_HC}${MIXED_VMID}${MIXED_HA}`;
  const direct = `${MIXED_HA}${MIXED_DMID}${MIXED_HB}`;
  const pcrSource = MIXED_PMID;
  const product = `${vector}${MIXED_DMID}${MIXED_HB}${MIXED_PMID}`;
  return {
    vector,
    direct,
    pcrSource,
    vectorFeatures: [
      {
        label: "MIX_VFEAT",
        type: "misc_feature",
        start: MIXED_HC.length + 1,
        end: MIXED_HC.length + MIXED_VMID.length,
      },
    ],
    directFeatures: [
      {
        label: "MIX_DFEAT",
        type: "misc_feature",
        start: MIXED_HA.length + 1,
        end: MIXED_HA.length + MIXED_DMID.length,
      },
    ],
    pcrFeatures: [{ label: "MIX_PFEAT", type: "misc_feature", start: 1, end: MIXED_PMID.length }],
    product,
    featureSpans: [
      { name: "MIX_VFEAT", start: MIXED_HC.length, end: MIXED_HC.length + MIXED_VMID.length },
      { name: "MIX_DFEAT", start: vector.length, end: vector.length + MIXED_DMID.length },
      {
        name: "MIX_PFEAT",
        start: vector.length + MIXED_DMID.length + MIXED_HB.length,
        end: product.length,
      },
    ],
    forwardTail: MIXED_HB,
    reverseTail: reverseComplement(MIXED_HC),
  };
}

/** The designed arms are distinct and sit on the ends they claim. */
function mixedArmConflicts(scenario: MixedScenario): readonly string[] {
  const conflicts: string[] = [];
  const arms = [MIXED_HA, MIXED_HB, MIXED_HC];
  if (new Set(arms).size !== arms.length) {
    conflicts.push("mixed terminal arms are not distinct");
  }
  if (!scenario.vector.startsWith(MIXED_HC) || !scenario.vector.endsWith(MIXED_HA)) {
    conflicts.push("mixed vector does not start with HC and end with HA");
  }
  if (!scenario.direct.startsWith(MIXED_HA) || !scenario.direct.endsWith(MIXED_HB)) {
    conflicts.push("mixed direct part does not start with HA and end with HB");
  }
  return conflicts;
}

/** The product is one V, one HB and the three literal middle slices. */
function mixedSliceConflicts(scenario: MixedScenario): readonly string[] {
  const conflicts: string[] = [];
  const productLength =
    scenario.vector.length + MIXED_DMID.length + MIXED_HB.length + MIXED_PMID.length;
  if (scenario.product.length !== productLength) {
    conflicts.push(
      `mixed product length is ${String(scenario.product.length)}, not ${String(productLength)}`,
    );
  }
  if (!scenario.product.startsWith(scenario.vector) || !scenario.product.endsWith(MIXED_PMID)) {
    conflicts.push("mixed product is not V followed by the kept direct and PCR middles");
  }
  const sourceMiddles: Readonly<Record<string, string>> = {
    MIX_VFEAT: MIXED_VMID,
    MIX_DFEAT: MIXED_DMID,
    MIX_PFEAT: MIXED_PMID,
  };
  for (const span of scenario.featureSpans) {
    const expected = sourceMiddles[span.name];
    if (expected === undefined || scenario.product.slice(span.start, span.end) !== expected) {
      conflicts.push(
        `mixed product does not slice ${span.name} at ${String(span.start)}..${String(span.end)}`,
      );
    }
  }
  return conflicts;
}

/** Prove the mixed scenario has only its designed overlaps and its slices agree. */
export function mixedFixtureConflicts(): readonly string[] {
  const scenario = mixedScenario();
  return [...mixedArmConflicts(scenario), ...mixedSliceConflicts(scenario)];
}

/** GenBank text for a molecule; features carry 1-based inclusive spans. */
export function genbank(
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: readonly ParityFeature[],
): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const featureLines = features.flatMap((feature) => [
    `     ${feature.type.padEnd(16)}${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  return [
    `LOCUS       ${name.slice(0, 16).padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 20-NOV-2026`,
    "DEFINITION  Synthetic Gibson parity fixture (real experiment unverified).",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}
