/**
 * Synthetic molecules for the linear Gibson acceptance lane.
 *
 * No real plasmid is used or claimed. Every molecule is generated
 * deterministically from a seeded generator, and every LOCUS name carries
 * `_ann` so no capture can be mistaken for the user's real DNA.
 *
 * The arithmetic here is deliberately plain: slices, concatenation, reverse
 * complements and string comparisons. No production planner, primer designer,
 * amplifier, remapper or science engine is imported, so every expectation in
 * the E2E and unit specs is independent of the code under test.
 *
 * Coordinates
 * - internal residues are 0-based;
 * - GenBank features are 1-based inclusive;
 * - the Features table prints 0-based half-open spans joined by an en dash;
 * - primer source labels print 1-based inclusive spans.
 *
 * Four scenarios share one module:
 *
 *   two-part   linear 2,600 bp vector + linear 2,000 bp insert whose kept
 *              region is 601..1400 (1-based). The whole vector is amplified
 *              once; the insert pair carries the vector's 3' 40 bases and no
 *              closing tail. The product is linear, 3,400 bp, one junction.
 *
 *   multi      linear 1,800 bp vector + two linear sources whose kept regions
 *              are 201..700 and 301..900 (1-based). Product 2,900 bp, two
 *              internal junctions, free ends, no closing junction.
 *
 *   topology   the two-part molecules again. A circular design adds the closing
 *              tail (the vector's 5' 40 bases) to the insert reverse primer;
 *              a linear design does not. Both products have the same residues;
 *              only topology and junction count differ.
 *
 *   refusals   no homology, 25 bp only, an orientation that only works after
 *              reverse-complementing the insert, an unprepared circular row,
 *              a repeated primer site (ambiguous PCR), and a region edit after
 *              design (stale pair).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface SyntheticFeature {
  readonly label: string;
  readonly type: "misc_feature" | "CDS";
  /** 1-based inclusive, the GenBank convention. */
  readonly start: number;
  readonly end: number;
}

export type Topology = "linear" | "circular";

const BASES = "ACGT";
const COMPLEMENTS: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };

export function reverseComplement(sequence: string): string {
  return [...sequence]
    .reverse()
    .map((base) => COMPLEMENTS[base] ?? base)
    .join("");
}

/**
 * One seeded LCG with the high bits used, so consecutive draws are not
 * correlated. A four-base run is rejected so no accidental homopolymer makes a
 * primer search trivially ambiguous.
 */
export function generatedResidues(length: number, seed: number): string {
  let state = seed >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 16;
  };
  const residues: string[] = [];
  while (residues.length < length) {
    const base = BASES[next() % 4]!;
    const last = residues.at(-1);
    if (residues.length >= 4 && residues.slice(-4).every((value) => value === last)) {
      if (base === last) continue;
    }
    residues.push(base);
  }
  return residues.join("");
}

/** Count every occurrence of `needle` in `haystack`, overlaps included. */
export function occurrences(haystack: string, needle: string): number {
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at >= 0) {
    count += 1;
    at = haystack.indexOf(needle, at + 1);
  }
  return count;
}

/** The UI groups thousands in lengths. */
export function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

/** The Features table prints 0-based half-open spans with an en dash. */
export function spanText(span: { readonly start: number; readonly end: number }): string {
  return `${String(span.start)}\u2013${String(span.end)}`;
}

/** The primer inspection row prints 1-based inclusive source coordinates. */
export function sourceSpanText(span: { readonly start: number; readonly end: number }): string {
  return `${String(span.start + 1)}\u2013${String(span.end)}`;
}

/* ------------------------------------------------------------------------- *
 * Two-part linear scenario
 * ------------------------------------------------------------------------- */

export const VECTOR_NAME = "GLIN_VEC_ann";
export const INSERT_NAME = "GLIN_INS_ann";

export const VECTOR_LENGTH = 2600;
export const INSERT_LENGTH = 2000;
export const HOMOLOGY_LENGTH = 40;

/** 0-based half-open kept insert region: 601..1400 when printed 1-based. */
export const INSERT_SPAN = { start: 600, end: 1400 } as const;
export const INSERT_KEPT_LENGTH = INSERT_SPAN.end - INSERT_SPAN.start;
export const PRODUCT_LENGTH = VECTOR_LENGTH + INSERT_KEPT_LENGTH;

export const VECTOR_RESIDUES = generatedResidues(VECTOR_LENGTH, 0x1a2b_3c4d);
export const INSERT_RESIDUES = generatedResidues(INSERT_LENGTH, 0x5e6f_7a8b);

/** 0-based half-open annotation spans. */
export const VEC_HEAD_SPAN = { start: 0, end: 120 } as const;
export const VEC_CORE_SPAN = { start: 1200, end: 1400 } as const;
export const VEC_TAIL_SPAN = { start: 2400, end: 2600 } as const;
export const INS_OUTSIDE_SPAN = { start: 0, end: 100 } as const;
export const INS_EDGE_SPAN = { start: 550, end: 700 } as const;
export const INS_REGION_SPAN = { start: 600, end: 1400 } as const;
export const INS_INSIDE_SPAN = { start: 800, end: 1000 } as const;

function toGenbank(span: { readonly start: number; readonly end: number }): {
  readonly start: number;
  readonly end: number;
} {
  return { start: span.start + 1, end: span.end };
}

export const VECTOR_FEATURES: readonly SyntheticFeature[] = [
  { label: "VEC_HEAD", type: "misc_feature", ...toGenbank(VEC_HEAD_SPAN) },
  { label: "VEC_CORE", type: "misc_feature", ...toGenbank(VEC_CORE_SPAN) },
  { label: "VEC_TAIL", type: "misc_feature", ...toGenbank(VEC_TAIL_SPAN) },
];

export const INSERT_FEATURES: readonly SyntheticFeature[] = [
  { label: "INS_OUTSIDE", type: "misc_feature", ...toGenbank(INS_OUTSIDE_SPAN) },
  { label: "INS_EDGE", type: "misc_feature", ...toGenbank(INS_EDGE_SPAN) },
  { label: "INS_REGION", type: "misc_feature", ...toGenbank(INS_REGION_SPAN) },
  { label: "INS_INSIDE", type: "CDS", ...toGenbank(INS_INSIDE_SPAN) },
];

/** The features the specs select through the workspace. */
export const WINDOW_FEATURE = "INS_REGION";
export const SECOND_WINDOW_FEATURE = "INS_INSIDE";

/** The vector's last 40 bases: the one internal junction's homology. */
export function vectorEndArm(vector: string = VECTOR_RESIDUES): string {
  return vector.slice(-HOMOLOGY_LENGTH);
}

/** The vector's first 40 bases: the closing homology of a circular design. */
export function vectorStartArm(vector: string = VECTOR_RESIDUES): string {
  return vector.slice(0, HOMOLOGY_LENGTH);
}

export function insertKeptRegion(insert: string = INSERT_RESIDUES): string {
  return insert.slice(INSERT_SPAN.start, INSERT_SPAN.end);
}

export const VECTOR_AMPLICON = VECTOR_RESIDUES;
export const INSERT_REGION = insertKeptRegion();
/** The linear insert amplicon: vector 3' arm + kept region, no closing tail. */
export const INSERT_AMPLICON = `${vectorEndArm()}${INSERT_REGION}`;
export const INSERT_AMPLICON_LENGTH = HOMOLOGY_LENGTH + INSERT_KEPT_LENGTH;

/** The linear product: the whole vector then the kept region, junction once. */
export const PRODUCT_RESIDUES = `${VECTOR_RESIDUES}${INSERT_REGION}`;
export const PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`;

export interface OracleJunction {
  /** 0-based product position of the fusion point. */
  readonly position: number;
  readonly overlap: number;
  readonly left: string;
  readonly right: string;
}

export const LINEAR_JUNCTIONS: readonly OracleJunction[] = [
  { position: VECTOR_LENGTH, overlap: HOMOLOGY_LENGTH, left: VECTOR_NAME, right: INSERT_NAME },
];

export const CIRCULAR_JUNCTIONS: readonly OracleJunction[] = [
  ...LINEAR_JUNCTIONS,
  { position: 0, overlap: HOMOLOGY_LENGTH, left: INSERT_NAME, right: VECTOR_NAME },
];

/* ------------------------------------------------------------------------- *
 * Primer oracle
 * ------------------------------------------------------------------------- */

export interface OraclePrimer {
  /** The whole 5'->3' primer. */
  readonly sequence: string;
  /** 0-based half-open annealing span on the source's top strand. */
  readonly bindingStart: number;
  readonly bindingLength: number;
  /** Extra 5' bases not present in the template. */
  readonly tail: string;
}

/** Whole-vector PCR on the original linear molecule: both primers are template. */
export function oracleVectorForward(bindingLength: number): OraclePrimer {
  return {
    sequence: VECTOR_RESIDUES.slice(0, bindingLength),
    bindingStart: 0,
    bindingLength,
    tail: "",
  };
}

export function oracleVectorReverse(bindingLength: number): OraclePrimer {
  const start = VECTOR_LENGTH - bindingLength;
  return {
    sequence: reverseComplement(VECTOR_RESIDUES.slice(start)),
    bindingStart: start,
    bindingLength,
    tail: "",
  };
}

/**
 * The insert forward primer: the vector's 3' arm as a 5' homology tail, then
 * the first bases of the kept region. The vector is the upstream neighbour.
 */
export function oracleInsertForward(bindingLength: number): OraclePrimer {
  const binding = INSERT_RESIDUES.slice(INSERT_SPAN.start, INSERT_SPAN.start + bindingLength);
  const tail = vectorEndArm();
  return { sequence: `${tail}${binding}`, bindingStart: INSERT_SPAN.start, bindingLength, tail };
}

/**
 * The linear insert reverse primer: a template annealer at the kept region's
 * end and NO closing tail. Its 5' base is the first base of the binding region.
 */
export function oracleInsertReverse(bindingLength: number): OraclePrimer {
  const start = INSERT_SPAN.end - bindingLength;
  return {
    sequence: reverseComplement(INSERT_RESIDUES.slice(start, INSERT_SPAN.end)),
    bindingStart: start,
    bindingLength,
    tail: "",
  };
}

/**
 * The circular insert reverse primer: the vector's 5' arm as a closing 5'
 * homology tail, then the kept region's end annealer.
 */
export function oracleCircularInsertReverse(bindingLength: number): OraclePrimer {
  const linear = oracleInsertReverse(bindingLength);
  const tail = reverseComplement(vectorStartArm());
  return { ...linear, sequence: `${tail}${linear.sequence}`, tail };
}

/** Amplify a linear template between two annealers, plain string slicing. */
export function amplifyLinear(
  template: string,
  forward: OraclePrimer,
  reverse: OraclePrimer,
): string {
  const start = template.indexOf(forward.sequence.slice(forward.tail.length));
  const reverseTop = reverseComplement(reverse.sequence.slice(reverse.tail.length));
  const end = template.indexOf(reverseTop);
  if (start < 0 || end < 0) throw new Error("primers do not bind the linear template");
  if (occurrences(template, forward.sequence.slice(forward.tail.length)) !== 1) {
    throw new Error("forward annealer is ambiguous");
  }
  if (occurrences(template, reverseTop) !== 1) {
    throw new Error("reverse annealer is ambiguous");
  }
  return `${forward.tail}${template.slice(start, end + reverseTop.length)}${reverseComplement(
    reverse.tail,
  )}`;
}

/** The insert amplicons the oracle expects for each declared topology. */
export function oracleInsertAmplicon(bindingLength: number, topology: Topology): string {
  return amplifyLinear(
    INSERT_RESIDUES,
    oracleInsertForward(bindingLength),
    topology === "linear"
      ? oracleInsertReverse(bindingLength)
      : oracleCircularInsertReverse(bindingLength),
  );
}

/** The vector amplicon is the whole linear molecule. */
export function oracleVectorAmplicon(bindingLength: number): string {
  return amplifyLinear(
    VECTOR_RESIDUES,
    oracleVectorForward(bindingLength),
    oracleVectorReverse(bindingLength),
  );
}

/* ------------------------------------------------------------------------- *
 * Product spans
 * ------------------------------------------------------------------------- */

type Span = { readonly start: number; readonly end: number };

/** A vector feature on the product: the whole vector is kept, unshifted. */
export function vectorProductSpan(span: Span): Span {
  return { ...span };
}

/** An insert feature clipped to the kept region and offset by the vector. */
export function insertProductSpans(span: Span): readonly Span[] {
  const start = Math.max(span.start, INSERT_SPAN.start);
  const end = Math.min(span.end, INSERT_SPAN.end);
  if (start >= end) return [];
  return [
    {
      start: VECTOR_LENGTH + start - INSERT_SPAN.start,
      end: VECTOR_LENGTH + end - INSERT_SPAN.start,
    },
  ];
}

export function insertProductSpan(span: Span): Span {
  const spans = insertProductSpans(span);
  if (spans.length !== 1) throw new Error(`expected one insert product span, got ${spans.length}`);
  return spans[0]!;
}

/** The product span of a carried insert primer's binding footprint. */
export function insertPrimerProductSpan(primer: OraclePrimer): Span {
  return {
    start: VECTOR_LENGTH + primer.bindingStart - INSERT_SPAN.start,
    end: VECTOR_LENGTH + primer.bindingStart - INSERT_SPAN.start + primer.bindingLength,
  };
}

/* ------------------------------------------------------------------------- *
 * Multi-part linear scenario
 * ------------------------------------------------------------------------- */

export const MULTI_VECTOR_NAME = "GLIN3_VEC_ann";
export const MULTI_B_NAME = "GLIN3_INS_B_ann";
export const MULTI_C_NAME = "GLIN3_INS_C_ann";

export const MULTI_VECTOR_LENGTH = 1800;
export const MULTI_B_LENGTH = 1200;
export const MULTI_C_LENGTH = 1500;
export const MULTI_B_SPAN = { start: 200, end: 700 } as const;
export const MULTI_C_SPAN = { start: 300, end: 900 } as const;
export const MULTI_B_KEPT_LENGTH = MULTI_B_SPAN.end - MULTI_B_SPAN.start;
export const MULTI_C_KEPT_LENGTH = MULTI_C_SPAN.end - MULTI_C_SPAN.start;

export const MULTI_VECTOR_RESIDUES = generatedResidues(MULTI_VECTOR_LENGTH, 0x0f1e_2d3c);
export const MULTI_B_RESIDUES = generatedResidues(MULTI_B_LENGTH, 0x4b5a_6978);
export const MULTI_C_RESIDUES = generatedResidues(MULTI_C_LENGTH, 0x8697_a8b9);

/** The selected window features are exactly the kept regions. */
export const MULTI_B_FEATURE_SPAN = { ...MULTI_B_SPAN } as const;
export const MULTI_C_FEATURE_SPAN = { ...MULTI_C_SPAN } as const;
/** Features wholly inside each kept region, to prove exact remapping. */
export const MULTI_B_INSIDE_SPAN = { start: 300, end: 500 } as const;
export const MULTI_C_INSIDE_SPAN = { start: 400, end: 600 } as const;

export const MULTI_VECTOR_FEATURES: readonly SyntheticFeature[] = [
  { label: "M3_VEC_MARK", type: "misc_feature", start: 101, end: 220 },
];
export const MULTI_B_FEATURES: readonly SyntheticFeature[] = [
  { label: "M3_B_CORE", type: "misc_feature", ...toGenbank(MULTI_B_FEATURE_SPAN) },
  { label: "M3_B_INSIDE", type: "misc_feature", ...toGenbank(MULTI_B_INSIDE_SPAN) },
  { label: "M3_B_OUTSIDE", type: "misc_feature", start: 1, end: 100 },
];
export const MULTI_C_FEATURES: readonly SyntheticFeature[] = [
  { label: "M3_C_CORE", type: "misc_feature", ...toGenbank(MULTI_C_FEATURE_SPAN) },
  { label: "M3_C_INSIDE", type: "misc_feature", ...toGenbank(MULTI_C_INSIDE_SPAN) },
];

/** The features the multi spec selects through the workspace. */
export const MULTI_B_WINDOW_FEATURE = "M3_B_CORE";
export const MULTI_C_WINDOW_FEATURE = "M3_C_CORE";

export function multiBKept(): string {
  return MULTI_B_RESIDUES.slice(MULTI_B_SPAN.start, MULTI_B_SPAN.end);
}

export function multiCKept(): string {
  return MULTI_C_RESIDUES.slice(MULTI_C_SPAN.start, MULTI_C_SPAN.end);
}

export const MULTI_B_REGION = multiBKept();
export const MULTI_C_REGION = multiCKept();
export const MULTI_PRODUCT_RESIDUES = `${MULTI_VECTOR_RESIDUES}${MULTI_B_REGION}${MULTI_C_REGION}`;
export const MULTI_PRODUCT_LENGTH = MULTI_PRODUCT_RESIDUES.length;
export const MULTI_PRODUCT_NAME = `Gibson Assembly of ${MULTI_VECTOR_NAME} + ${MULTI_B_NAME} + ${MULTI_C_NAME}`;

/**
 * The two fusion boundaries, at the end of each left part's kept run.
 *
 * The first join is the vector's 40-base suffix. The second is the middle
 * amplicon's 40-base suffix (the last fragment's 5' arm) immediately after the
 * middle's 500-base kept region, so the middle contributes 540 bases and the
 * actual shared homology is the two 40-base blocks end to end, 80 bases.
 */
export const MULTI_JUNCTIONS: readonly OracleJunction[] = [
  {
    position: MULTI_VECTOR_LENGTH,
    overlap: HOMOLOGY_LENGTH,
    left: MULTI_VECTOR_NAME,
    right: MULTI_B_NAME,
  },
  {
    position: MULTI_VECTOR_LENGTH + MULTI_B_KEPT_LENGTH + HOMOLOGY_LENGTH,
    overlap: 2 * HOMOLOGY_LENGTH,
    left: MULTI_B_NAME,
    right: MULTI_C_NAME,
  },
];

export function multiVectorForward(bindingLength: number): OraclePrimer {
  return {
    sequence: MULTI_VECTOR_RESIDUES.slice(0, bindingLength),
    bindingStart: 0,
    bindingLength,
    tail: "",
  };
}

export function multiVectorReverse(bindingLength: number): OraclePrimer {
  const start = MULTI_VECTOR_LENGTH - bindingLength;
  return {
    sequence: reverseComplement(MULTI_VECTOR_RESIDUES.slice(start)),
    bindingStart: start,
    bindingLength,
    tail: "",
  };
}

/** The middle fragment's forward tail is the vector's 3' arm; no reverse tail. */
export function multiBForward(bindingLength: number): OraclePrimer {
  const tail = MULTI_VECTOR_RESIDUES.slice(-HOMOLOGY_LENGTH);
  const binding = MULTI_B_RESIDUES.slice(MULTI_B_SPAN.start, MULTI_B_SPAN.start + bindingLength);
  return { sequence: `${tail}${binding}`, bindingStart: MULTI_B_SPAN.start, bindingLength, tail };
}

/** The middle fragment's reverse tail is RC of the last fragment's 5' arm. */
export function multiBReverse(bindingLength: number): OraclePrimer {
  const start = MULTI_B_SPAN.end - bindingLength;
  const tail = reverseComplement(MULTI_C_REGION.slice(0, HOMOLOGY_LENGTH));
  return {
    sequence: `${tail}${reverseComplement(MULTI_B_RESIDUES.slice(start, MULTI_B_SPAN.end))}`,
    bindingStart: start,
    bindingLength,
    tail,
  };
}

/** The last fragment's forward tail is the middle fragment's 3' arm. */
export function multiCForward(bindingLength: number): OraclePrimer {
  const tail = MULTI_B_REGION.slice(-HOMOLOGY_LENGTH);
  const binding = MULTI_C_RESIDUES.slice(MULTI_C_SPAN.start, MULTI_C_SPAN.start + bindingLength);
  return { sequence: `${tail}${binding}`, bindingStart: MULTI_C_SPAN.start, bindingLength, tail };
}

export function multiCReverse(bindingLength: number): OraclePrimer {
  const start = MULTI_C_SPAN.end - bindingLength;
  return {
    sequence: reverseComplement(MULTI_C_RESIDUES.slice(start, MULTI_C_SPAN.end)),
    bindingStart: start,
    bindingLength,
    tail: "",
  };
}

export function multiBAmplicon(bindingLength: number): string {
  return amplifyLinear(
    MULTI_B_RESIDUES,
    multiBForward(bindingLength),
    multiBReverse(bindingLength),
  );
}

export function multiCAmplicon(bindingLength: number): string {
  return amplifyLinear(
    MULTI_C_RESIDUES,
    multiCForward(bindingLength),
    multiCReverse(bindingLength),
  );
}

/** A middle-source feature's product span, clipped to its kept region. */
export function multiBProductSpan(span: Span): readonly Span[] {
  const start = Math.max(span.start, MULTI_B_SPAN.start);
  const end = Math.min(span.end, MULTI_B_SPAN.end);
  if (start >= end) return [];
  return [
    {
      start: MULTI_VECTOR_LENGTH + start - MULTI_B_SPAN.start,
      end: MULTI_VECTOR_LENGTH + end - MULTI_B_SPAN.start,
    },
  ];
}

/** The last source's product span, clipped to its kept region. */
export function multiCProductSpan(span: Span): readonly Span[] {
  const start = Math.max(span.start, MULTI_C_SPAN.start);
  const end = Math.min(span.end, MULTI_C_SPAN.end);
  if (start >= end) return [];
  const offset = MULTI_VECTOR_LENGTH + MULTI_B_KEPT_LENGTH;
  return [{ start: offset + start - MULTI_C_SPAN.start, end: offset + end - MULTI_C_SPAN.start }];
}

export function multiBPrimerProductSpan(primer: OraclePrimer): Span {
  return {
    start: MULTI_VECTOR_LENGTH + primer.bindingStart - MULTI_B_SPAN.start,
    end: MULTI_VECTOR_LENGTH + primer.bindingStart - MULTI_B_SPAN.start + primer.bindingLength,
  };
}

export function multiCPrimerProductSpan(primer: OraclePrimer): Span {
  const offset = MULTI_VECTOR_LENGTH + MULTI_B_KEPT_LENGTH;
  return {
    start: offset + primer.bindingStart - MULTI_C_SPAN.start,
    end: offset + primer.bindingStart - MULTI_C_SPAN.start + primer.bindingLength,
  };
}

/* ------------------------------------------------------------------------- *
 * Refusal scenario molecules
 * ------------------------------------------------------------------------- */

export const NO_HOMOLOGY_VECTOR_NAME = "GLIN_NH_VEC_ann";
export const NO_HOMOLOGY_INSERT_NAME = "GLIN_NH_INS_ann";
export const INSUFFICIENT_VECTOR_NAME = "GLIN_SHT_VEC_ann";
export const INSUFFICIENT_INSERT_NAME = "GLIN_SHT_INS_ann";
export const ORIENTATION_VECTOR_NAME = "GLIN_ORI_VEC_ann";
export const ORIENTATION_INSERT_NAME = "GLIN_ORI_INS_ann";
export const CIRCULAR_ROW_NAME = "GLIN_CIR_INS_ann";
export const AMBIGUOUS_INSERT_NAME = "GLIN_AMB_INS_ann";
export const AMBIG_HOMOLOGY_VECTOR_NAME = "GLIN_AH_VEC_ann";
export const AMBIG_HOMOLOGY_INSERT_NAME = "GLIN_AH_INS_ann";

export const REFUSAL_VECTOR_LENGTH = 800;
export const REFUSAL_INSERT_LENGTH = 600;

export const NO_HOMOLOGY_VECTOR = generatedResidues(REFUSAL_VECTOR_LENGTH, 0xa1b2_c3d4);
export const NO_HOMOLOGY_INSERT = generatedResidues(REFUSAL_INSERT_LENGTH, 0xe5f6_0718);

/** Only 25 bp of terminal homology, below the 40 bp minimum. */
export const SHORT_OVERLAP = 25;
const SHORT_ARM = generatedResidues(SHORT_OVERLAP, 0x1122_3344);
export const INSUFFICIENT_VECTOR = `${generatedResidues(
  REFUSAL_VECTOR_LENGTH - SHORT_OVERLAP,
  0x5566_7788,
)}${SHORT_ARM}`;
export const INSUFFICIENT_INSERT = `${SHORT_ARM}${generatedResidues(
  REFUSAL_INSERT_LENGTH - SHORT_OVERLAP,
  0x99aa_bbcc,
)}`;

export const ORIENTATION_VECTOR = generatedResidues(REFUSAL_VECTOR_LENGTH, 0xddee_ff00);
export const ORIENTATION_INSERT = `${generatedResidues(
  REFUSAL_INSERT_LENGTH - HOMOLOGY_LENGTH,
  0x2468_ace0,
)}${reverseComplement(ORIENTATION_VECTOR.slice(-HOMOLOGY_LENGTH))}`;

/** A circular whole-molecule row: not a free end of a linear product. */
export const CIRCULAR_ROW_RESIDUES = generatedResidues(900, 0x1357_9bdf);

/**
 * Two direct molecules whose junction admits TWO overlap lengths: 60 bp and
 * 40 bp. The 60 bp arm is a 20 bp motif repeated three times, so its first 40
 * bases equal its last 40. The insert's own end carries no vector-start
 * homology, so no circle forms: the science offers two linear products of
 * different lengths and the wizard must require an explicit choice.
 */
const AMBIG_PERIOD = generatedResidues(20, 0x3141_5926);
export const AMBIG_ARM = `${AMBIG_PERIOD}${AMBIG_PERIOD}${AMBIG_PERIOD}`;
export const AMBIG_LONG_OVERLAP = 60;
export const AMBIG_SHORT_OVERLAP = 40;
export const AMBIG_HOMOLOGY_VECTOR_LENGTH = 780;
export const AMBIG_HOMOLOGY_INSERT_LENGTH = 580;
export const AMBIG_HOMOLOGY_VECTOR = `${generatedResidues(
  AMBIG_HOMOLOGY_VECTOR_LENGTH - AMBIG_LONG_OVERLAP,
  0x2384_6264,
)}${AMBIG_ARM}`;
export const AMBIG_HOMOLOGY_INSERT = `${AMBIG_ARM}${generatedResidues(
  AMBIG_HOMOLOGY_INSERT_LENGTH - AMBIG_LONG_OVERLAP,
  0x3383_2795,
)}`;
export const AMBIG_LINEAR_LENGTHS = [
  AMBIG_HOMOLOGY_VECTOR_LENGTH + AMBIG_HOMOLOGY_INSERT_LENGTH - AMBIG_LONG_OVERLAP,
  AMBIG_HOMOLOGY_VECTOR_LENGTH + AMBIG_HOMOLOGY_INSERT_LENGTH - AMBIG_SHORT_OVERLAP,
] as const;

/**
 * A kept region whose forward annealer is repeated later in the same molecule,
 * so amplification has more than one product. The duplicated block starts at
 * 1500 and carries the kept region's first 60 bases.
 */
export const AMBIGUOUS_INSERT = `${generatedResidues(600, 0x0a0b_0c0d)}${generatedResidues(
  800,
  0x1b1c_1d1e,
)}${generatedResidues(100, 0x2e2f_3031)}${generatedResidues(600, 0x4142_4344)}`;
/** 0-based half-open selected region inside AMBIGUOUS_INSERT. */
export const AMBIGUOUS_SPAN = { start: 600, end: 1400 } as const;
export const AMBIGUOUS_REFUSAL_INSERT = `${AMBIGUOUS_INSERT.slice(0, 1500)}${AMBIGUOUS_INSERT.slice(
  AMBIGUOUS_SPAN.start,
  AMBIGUOUS_SPAN.start + 60,
)}${AMBIGUOUS_INSERT.slice(1500)}`;

/* ------------------------------------------------------------------------- *
 * Fixture self-checks
 * ------------------------------------------------------------------------- */

function lengthConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (VECTOR_RESIDUES.length !== VECTOR_LENGTH) conflicts.push("the vector length is wrong");
  if (INSERT_RESIDUES.length !== INSERT_LENGTH) conflicts.push("the insert length is wrong");
  if (INSERT_REGION.length !== INSERT_KEPT_LENGTH)
    conflicts.push("the kept region length is wrong");
  if (PRODUCT_RESIDUES.length !== PRODUCT_LENGTH) conflicts.push("the product length is wrong");
  if (INSERT_AMPLICON.length !== INSERT_AMPLICON_LENGTH) {
    conflicts.push("the insert amplicon length is wrong");
  }
  if (MULTI_PRODUCT_RESIDUES.length !== MULTI_PRODUCT_LENGTH) {
    conflicts.push("the multi product length is wrong");
  }
  return conflicts;
}

function armConflicts(): readonly string[] {
  const conflicts: string[] = [];
  const endArm = vectorEndArm();
  const startArm = vectorStartArm();
  if (endArm === startArm) conflicts.push("the vector's two 40 bp arms are identical");
  if (occurrences(VECTOR_RESIDUES, endArm) !== 1) {
    conflicts.push("the vector 3' arm is not unique in the vector");
  }
  if (occurrences(VECTOR_RESIDUES, startArm) !== 1) {
    conflicts.push("the vector 5' arm is not unique in the vector");
  }
  if (occurrences(INSERT_RESIDUES, endArm) !== 0) {
    conflicts.push("the vector 3' arm occurs in the insert");
  }
  if (occurrences(INSERT_RESIDUES, startArm) !== 0) {
    conflicts.push("the vector 5' arm occurs in the insert");
  }
  // The linear insert's own end must not close the circle by accident.
  if (INSERT_REGION.slice(-HOMOLOGY_LENGTH) === startArm) {
    conflicts.push("the linear insert end carries the vector start arm");
  }
  return conflicts;
}

function amplificationConflicts(): readonly string[] {
  const conflicts: string[] = [];
  for (const bindingLength of [18, 20, 22, 25]) {
    if (oracleVectorAmplicon(bindingLength) !== VECTOR_AMPLICON) {
      conflicts.push(`the vector amplicon at ${String(bindingLength)} bp is not the vector`);
    }
    if (oracleInsertAmplicon(bindingLength, "linear") !== INSERT_AMPLICON) {
      conflicts.push(`the linear insert amplicon at ${String(bindingLength)} bp is wrong`);
    }
    const circular = oracleInsertAmplicon(bindingLength, "circular");
    if (circular !== `${vectorEndArm()}${INSERT_REGION}${vectorStartArm()}`) {
      conflicts.push(`the circular insert amplicon at ${String(bindingLength)} bp is wrong`);
    }
  }
  return conflicts;
}

function twoPartProductConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (!PRODUCT_RESIDUES.startsWith(VECTOR_RESIDUES)) {
    conflicts.push("the product does not start with the vector");
  }
  if (!PRODUCT_RESIDUES.endsWith(INSERT_REGION)) {
    conflicts.push("the product does not end with the kept insert region");
  }
  if (PRODUCT_RESIDUES.slice(VECTOR_LENGTH - HOMOLOGY_LENGTH, VECTOR_LENGTH) !== vectorEndArm()) {
    conflicts.push("the junction does not carry the vector 3' arm once");
  }
  if (
    PRODUCT_RESIDUES.slice(VECTOR_LENGTH, VECTOR_LENGTH + HOMOLOGY_LENGTH) !==
    INSERT_REGION.slice(0, HOMOLOGY_LENGTH)
  ) {
    conflicts.push("the product does not continue with the insert's first bases");
  }
  return conflicts;
}

/** One multi-junction arm: where it must count once, and where it must not be. */
function multiArmConflicts(label: "vector" | "middle", arm: string): readonly string[] {
  const conflicts: string[] = [];
  const where = [
    { name: "vector", count: occurrences(MULTI_VECTOR_RESIDUES, arm) },
    { name: "middle source", count: occurrences(MULTI_B_RESIDUES, arm) },
    { name: "last source", count: occurrences(MULTI_C_RESIDUES, arm) },
  ];
  const expected = label === "vector" ? "vector" : "middle source";
  for (const entry of where) {
    const wanted = entry.name === expected ? 1 : 0;
    if (entry.count !== wanted) {
      conflicts.push(`the multi ${label} arm occurrence in the ${entry.name} is wrong`);
    }
  }
  if (MULTI_PRODUCT_RESIDUES.indexOf(arm) === -1) {
    conflicts.push(`the multi ${label} junction arm is absent from the product`);
  }
  return conflicts;
}

function multiProductConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (!MULTI_PRODUCT_RESIDUES.startsWith(MULTI_VECTOR_RESIDUES)) {
    conflicts.push("the multi product does not start with its vector");
  }
  if (!MULTI_PRODUCT_RESIDUES.endsWith(MULTI_C_REGION)) {
    conflicts.push("the multi product does not end with the last kept region");
  }
  conflicts.push(...multiArmConflicts("vector", MULTI_VECTOR_RESIDUES.slice(-HOMOLOGY_LENGTH)));
  conflicts.push(...multiArmConflicts("middle", MULTI_B_REGION.slice(-HOMOLOGY_LENGTH)));
  return conflicts;
}

function productConflicts(): readonly string[] {
  return [...twoPartProductConflicts(), ...multiProductConflicts()];
}

function annotationConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (insertProductSpans(INS_OUTSIDE_SPAN).length !== 0) {
    conflicts.push("INS_OUTSIDE survives outside the kept region");
  }
  if (insertProductSpan(INS_EDGE_SPAN).start !== VECTOR_LENGTH) {
    conflicts.push("INS_EDGE is not clipped to the kept region's edge");
  }
  if (insertProductSpan(INS_EDGE_SPAN).end !== VECTOR_LENGTH + 100) {
    conflicts.push("INS_EDGE clip length is wrong");
  }
  if (insertProductSpan(INS_REGION_SPAN).end !== PRODUCT_LENGTH) {
    conflicts.push("INS_REGION does not cover the kept region");
  }
  return conflicts;
}

function refusalConflicts(): readonly string[] {
  const conflicts: string[] = [];
  const vectorArm = NO_HOMOLOGY_VECTOR.slice(-HOMOLOGY_LENGTH);
  if (occurrences(NO_HOMOLOGY_INSERT, vectorArm) !== 0) {
    conflicts.push("the no-homology insert accidentally carries the vector arm");
  }
  const shortArm = INSUFFICIENT_VECTOR.slice(-SHORT_OVERLAP);
  if (INSUFFICIENT_INSERT.slice(0, SHORT_OVERLAP) !== shortArm) {
    conflicts.push("the insufficient-overlap fixture does not share exactly 25 bp");
  }
  if (INSUFFICIENT_VECTOR.slice(-HOMOLOGY_LENGTH) === ORIENTATION_VECTOR.slice(-HOMOLOGY_LENGTH)) {
    conflicts.push("the overlap fixtures share an arm");
  }
  if (AMBIG_ARM.slice(0, AMBIG_SHORT_OVERLAP) !== AMBIG_ARM.slice(-AMBIG_SHORT_OVERLAP)) {
    conflicts.push("the ambiguous arm does not admit both overlap lengths");
  }
  if (AMBIG_HOMOLOGY_VECTOR.slice(-AMBIG_LONG_OVERLAP) !== AMBIG_ARM) {
    conflicts.push("the ambiguous vector does not end with the long arm");
  }
  if (!AMBIG_HOMOLOGY_INSERT.startsWith(AMBIG_ARM)) {
    conflicts.push("the ambiguous insert does not start with the long arm");
  }
  const orientationArm = ORIENTATION_VECTOR.slice(-HOMOLOGY_LENGTH);
  if (ORIENTATION_INSERT.startsWith(orientationArm)) {
    conflicts.push("the orientation insert matches in the forward orientation");
  }
  if (!reverseComplement(ORIENTATION_INSERT).startsWith(orientationArm)) {
    conflicts.push("the orientation insert does not match after reverse complementing");
  }
  return conflicts;
}

/** GenBank's LOCUS column is 16 characters; longer names are truncated. */
function nameConflicts(): readonly string[] {
  const names = [
    VECTOR_NAME,
    INSERT_NAME,
    MULTI_VECTOR_NAME,
    MULTI_B_NAME,
    MULTI_C_NAME,
    NO_HOMOLOGY_VECTOR_NAME,
    NO_HOMOLOGY_INSERT_NAME,
    INSUFFICIENT_VECTOR_NAME,
    INSUFFICIENT_INSERT_NAME,
    ORIENTATION_VECTOR_NAME,
    ORIENTATION_INSERT_NAME,
    CIRCULAR_ROW_NAME,
    AMBIGUOUS_INSERT_NAME,
    AMBIG_HOMOLOGY_VECTOR_NAME,
    AMBIG_HOMOLOGY_INSERT_NAME,
  ];
  return names
    .filter((name) => name.length > 16)
    .map((name) => `the LOCUS name ${name} is longer than 16 characters`);
}

/** Plain assertions that the fixture cannot assemble some other way. */
export function fixtureConflicts(): readonly string[] {
  return [
    ...nameConflicts(),
    ...lengthConflicts(),
    ...armConflicts(),
    ...amplificationConflicts(),
    ...productConflicts(),
    ...annotationConflicts(),
    ...refusalConflicts(),
  ];
}

/* ------------------------------------------------------------------------- *
 * Writing
 * ------------------------------------------------------------------------- */

/** GenBank text; features carry 1-based inclusive spans. */
export function genbank(
  name: string,
  topology: Topology,
  residues: string,
  features: readonly SyntheticFeature[],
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
  const featureLines = features.flatMap((entry) => [
    `     ${entry.type.padEnd(16)}${String(entry.start)}..${String(entry.end)}`,
    `                     /label="${entry.label}"`,
  ]);
  return [
    `LOCUS       ${name.slice(0, 16).padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 21-NOV-2026`,
    "DEFINITION  Synthetic linear-Gibson acceptance fixture (not a real plasmid).",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

export interface TwoPartFixtures {
  readonly vector: string;
  readonly insert: string;
}

export interface MultiFixtures {
  readonly vector: string;
  readonly insertB: string;
  readonly insertC: string;
}

export interface RefusalFixtures {
  readonly ambiguousHomologyVector: string;
  readonly ambiguousHomologyInsert: string;
  readonly vector: string;
  readonly insert: string;
  readonly insufficientVector: string;
  readonly insufficientInsert: string;
  readonly orientationVector: string;
  readonly orientationInsert: string;
  readonly circularRow: string;
  readonly ambiguousInsert: string;
}

function writeDocument(
  directory: string,
  file: string,
  name: string,
  topology: Topology,
  residues: string,
  features: readonly SyntheticFeature[],
): string {
  const target = path.join(directory, file);
  writeFileSync(target, genbank(name, topology, residues, features), "utf8");
  return target;
}

export function writeTwoPartFixtures(root: string): TwoPartFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    vector: writeDocument(
      directory,
      "glin-vector-linear.gb",
      VECTOR_NAME,
      "linear",
      VECTOR_RESIDUES,
      VECTOR_FEATURES,
    ),
    insert: writeDocument(
      directory,
      "glin-insert-linear.gb",
      INSERT_NAME,
      "linear",
      INSERT_RESIDUES,
      INSERT_FEATURES,
    ),
  };
}

export function writeMultiFixtures(root: string): MultiFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    vector: writeDocument(
      directory,
      "glin3-vector-linear.gb",
      MULTI_VECTOR_NAME,
      "linear",
      MULTI_VECTOR_RESIDUES,
      MULTI_VECTOR_FEATURES,
    ),
    insertB: writeDocument(
      directory,
      "glin3-insert-b-linear.gb",
      MULTI_B_NAME,
      "linear",
      MULTI_B_RESIDUES,
      MULTI_B_FEATURES,
    ),
    insertC: writeDocument(
      directory,
      "glin3-insert-c-linear.gb",
      MULTI_C_NAME,
      "linear",
      MULTI_C_RESIDUES,
      MULTI_C_FEATURES,
    ),
  };
}

export function writeRefusalFixtures(root: string): RefusalFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    ambiguousHomologyVector: writeDocument(
      directory,
      "glin-ah-vector.gb",
      AMBIG_HOMOLOGY_VECTOR_NAME,
      "linear",
      AMBIG_HOMOLOGY_VECTOR,
      [],
    ),
    ambiguousHomologyInsert: writeDocument(
      directory,
      "glin-ah-insert.gb",
      AMBIG_HOMOLOGY_INSERT_NAME,
      "linear",
      AMBIG_HOMOLOGY_INSERT,
      [],
    ),
    vector: writeDocument(
      directory,
      "glin-nh-vector.gb",
      NO_HOMOLOGY_VECTOR_NAME,
      "linear",
      NO_HOMOLOGY_VECTOR,
      [],
    ),
    insert: writeDocument(
      directory,
      "glin-nh-insert.gb",
      NO_HOMOLOGY_INSERT_NAME,
      "linear",
      NO_HOMOLOGY_INSERT,
      [],
    ),
    insufficientVector: writeDocument(
      directory,
      "glin-short-vector.gb",
      INSUFFICIENT_VECTOR_NAME,
      "linear",
      INSUFFICIENT_VECTOR,
      [],
    ),
    insufficientInsert: writeDocument(
      directory,
      "glin-short-insert.gb",
      INSUFFICIENT_INSERT_NAME,
      "linear",
      INSUFFICIENT_INSERT,
      [],
    ),
    orientationVector: writeDocument(
      directory,
      "glin-ori-vector.gb",
      ORIENTATION_VECTOR_NAME,
      "linear",
      ORIENTATION_VECTOR,
      [],
    ),
    orientationInsert: writeDocument(
      directory,
      "glin-ori-insert.gb",
      ORIENTATION_INSERT_NAME,
      "linear",
      ORIENTATION_INSERT,
      [],
    ),
    circularRow: writeDocument(
      directory,
      "glin-circle-row.gb",
      CIRCULAR_ROW_NAME,
      "circular",
      CIRCULAR_ROW_RESIDUES,
      [],
    ),
    ambiguousInsert: writeDocument(
      directory,
      "glin-amb-insert.gb",
      AMBIGUOUS_INSERT_NAME,
      "linear",
      AMBIGUOUS_REFUSAL_INSERT,
      [{ label: "AMB_REGION", type: "misc_feature", start: 601, end: 1400 }],
    ),
  };
}
