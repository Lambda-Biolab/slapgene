/**
 * R6 independent oracles for the GX5/GX10 R1 science and R2 mapping slices.
 *
 * Every residue below is generated here from a seeded integer recurrence and
 * plain string slicing, concatenation and reverse complement. This module
 * imports no production planner, primer designer, amplifier, mapper or UI code.
 * `docs/qa/gibson-r/derive-oracles.mjs` recomputes every value with a separate
 * script; the checked-in derived table is in `docs/qa/gibson-r/R6-oracles.md`.
 *
 * Coordinates: internal spans are 0-based half-open; GenBank features are
 * 1-based inclusive. A span whose end is smaller than its start wraps the
 * origin of a circular molecule.
 */

const BASES: readonly string[] = ["A", "C", "G", "T"];
const COMPLEMENT: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };

/** Seeded residues with a recurrence different from the GX/GU fixture lanes. */
export function residues(length: number, seed: number): string {
  let state = (seed ^ 0x9e37_79b9) >>> 0;
  let sequence = "";
  while (sequence.length < length) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    const base = BASES[state & 3] ?? "A";
    // Reason: long homopolymers make a primer footprint ambiguous; the fixture
    // must give a unique intended annealing site without a fallback search.
    if (sequence.length >= 3 && sequence.slice(-3) === base.repeat(3)) continue;
    sequence += base;
  }
  return sequence;
}

export function reverseComplement(sequence: string): string {
  return [...sequence]
    .reverse()
    .map((base) => COMPLEMENT[base] ?? "N")
    .join("");
}

export function rotate(sequence: string, position: number): string {
  return `${sequence.slice(position)}${sequence.slice(0, position)}`;
}

/** Longest suffix(left)/prefix(right) identity, longest first. */
export function sharedSuffixPrefix(left: string, right: string, minimum = 1): number {
  const ceiling = Math.min(left.length, right.length);
  for (let length = ceiling; length >= minimum; length -= 1) {
    if (left.endsWith(right.slice(0, length))) return length;
  }
  return 0;
}

export function occurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  for (let position = 0; position <= haystack.length - needle.length; position += 1) {
    if (haystack.slice(position, position + needle.length) === needle) count += 1;
  }
  return count;
}

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** Wrap-aware slice of a circular source, written without production helpers. */
export function spanResidues(source: string, span: Span): string {
  if (span.start < span.end) return source.slice(span.start, span.end);
  return `${source.slice(span.start)}${source.slice(0, span.end)}`;
}

/** 1-based inclusive UI text for a span. */
export function spanText(span: Span): string {
  return `${String(span.start + 1)}–${String(span.end)}`;
}

/* ------------------------------------------------------------------------- *
 * R1-1: one PCR insert beside a direct linear vector
 * ------------------------------------------------------------------------- */

export const VECTOR_START_40 = residues(40, 301);
export const VECTOR_END_40 = residues(40, 302);
const VECTOR_MIDDLE_520 = residues(520, 303);

/** 40 + 520 + 40 = 600 bp, already prepared and linear. */
export const DIRECT_VECTOR_600 = `${VECTOR_START_40}${VECTOR_MIDDLE_520}${VECTOR_END_40}`;
/** The 39 bases the insert PCR copies from its source. */
export const INSERT_SOURCE_39 = residues(39, 304);
/** 40 + 39 + 40 = 119 bp: each end arm is copied once. */
export const PREPARED_INSERT_119 = `${VECTOR_END_40}${INSERT_SOURCE_39}${VECTOR_START_40}`;
/** 600 + 119 - 40 - 40 = 639 bp circle, vector origin first. */
export const MIXED_CIRCLE_639 = `${DIRECT_VECTOR_600}${INSERT_SOURCE_39}`;

export const MIXED_EXPECTED = Object.freeze({
  vectorLength: 600,
  insertAmpliconLength: 119,
  circleLength: 639,
  junctionLengths: [40, 40] as readonly number[],
  junctionSequences: [VECTOR_END_40, VECTOR_START_40] as readonly string[],
  primersDesigned: 2,
  historyNodes: 2,
});

/* ------------------------------------------------------------------------- *
 * R1-2: two PCR parts with their own exact native homology
 * ------------------------------------------------------------------------- */

export const PCR_BRIDGE_40 = residues(40, 311);
/** 120 + 40 = 160 bp source, ending in the bridge. */
export const PCR_LEFT_SOURCE_160 = `${residues(120, 312)}${PCR_BRIDGE_40}`;
/** 40 + 120 = 160 bp source, starting with the same bridge. */
export const PCR_RIGHT_SOURCE_160 = `${PCR_BRIDGE_40}${residues(120, 313)}`;
/** No tails: the two sources already share exactly the 40 bp bridge. */
export const PREPARED_PCR_LEFT_160 = PCR_LEFT_SOURCE_160;
export const PREPARED_PCR_RIGHT_160 = PCR_RIGHT_SOURCE_160;
/** 160 + 160 - 40 = 280 bp open chain with two free ends. */
export const TWO_PCR_CHAIN_280 = `${PREPARED_PCR_LEFT_160}${PREPARED_PCR_RIGHT_160.slice(40)}`;

export const TWO_PCR_EXPECTED = Object.freeze({
  sourceLength: 160,
  preparedLength: 160,
  nativeShared: 40,
  requestedShared: 40,
  achievedShared: 40,
  chainLength: 280,
  internalJunctions: 1,
  freeEnds: 2,
  junctionLength: 40,
});

/* ------------------------------------------------------------------------- *
 * R1-3: native homology longer than the request is reported, never trimmed
 * ------------------------------------------------------------------------- */

export const NATIVE_60 = residues(60, 321);
export const NATIVE_LEFT_160 = `${residues(100, 322)}${NATIVE_60}`;
export const NATIVE_RIGHT_160 = `${NATIVE_60}${residues(100, 323)}`;
export const NATIVE_OVER_TARGET_EXPECTED = Object.freeze({
  nativeShared: 60,
  requestedShared: 40,
  achievedShared: 60,
  addedArms: 0,
  directBasesUnchanged: true,
});

/* ------------------------------------------------------------------------- *
 * R1-4: one open chain, no closing join
 * ------------------------------------------------------------------------- */

export const CHAIN_ARM_40 = residues(40, 331);
export const CHAIN_LEFT_140 = `${residues(100, 332)}${CHAIN_ARM_40}`;
export const CHAIN_RIGHT_140 = `${CHAIN_ARM_40}${residues(100, 333)}`;
/** 140 + 140 - 40 = 240 bp with two physical free ends. */
export const LINEAR_CHAIN_240 = `${CHAIN_LEFT_140}${CHAIN_RIGHT_140.slice(40)}`;
export const LINEAR_EXPECTED = Object.freeze({
  length: 240,
  internalJunctions: 1,
  freeEnds: 2,
  closingJoin: false,
});

/* ------------------------------------------------------------------------- *
 * R1-5: a direct/direct join with a 17 bp repeat against separate thresholds
 * ------------------------------------------------------------------------- */

export const DIRECT_SEVENTEEN = residues(17, 341);
export const DIRECT_LEFT_77 = `${residues(60, 342)}${DIRECT_SEVENTEEN}`;
export const DIRECT_RIGHT_77 = `${DIRECT_SEVENTEEN}${residues(60, 343)}`;
export const DIRECT_JOIN_77 = `${DIRECT_LEFT_77}${DIRECT_RIGHT_77.slice(17)}`;
export const DIRECT_THRESHOLD_EXPECTED = Object.freeze({
  nativeShared: 17,
  directMinimum: 20,
  designedMinimum: 15,
  passesDirect20: false,
  passesDesigned15: true,
  chainLength: 137,
});

/* ------------------------------------------------------------------------- *
 * R1-6: asymmetric allocation, one spare base on a 41 bp request
 * ------------------------------------------------------------------------- */

/** Two dedicated sources with no native terminal overlap: all 41 bases are added. */
export const ASYMMETRIC_LEFT_160 = residues(160, 351);
export const ASYMMETRIC_RIGHT_160 = residues(160, 352);
export const ASYMMETRIC_REQUEST = 41;
export const ASYMMETRIC_EXPECTED = Object.freeze({
  requestedShared: 41,
  armTotal: 41,
  longerArm: 21,
  shorterArm: 20,
  achievedShared: 41,
});

/* ------------------------------------------------------------------------- *
 * R1-7: opposite orientation, exact residues after reverse complement
 * ------------------------------------------------------------------------- */

export const REVERSE_VECTOR_600 = reverseComplement(DIRECT_VECTOR_600);
/** The reverse row's prepared insert is the reverse complement of the forward one. */
export const REVERSE_INSERT_119 = reverseComplement(PREPARED_INSERT_119);
/** Reverse-complement circle, origin on the reverse vector's first base. */
export const REVERSE_CIRCLE_639 = reverseComplement(MIXED_CIRCLE_639);
export const OPPOSITE_EXPECTED = Object.freeze({
  circleLength: 639,
  sameLengthAsForward: true,
  residuesEqualReverseComplement: true,
});

/* ------------------------------------------------------------------------- *
 * R2: reversed and origin-spanning PCR intermediates
 * ------------------------------------------------------------------------- */

/** 300 bp circular vector; whole-vector PCR opens at 0-based 30. */
export const VECTOR_TEMPLATE_300 = residues(300, 401);
export const VECTOR_OPEN_AT = 30;
/** The retained backbone is the source rotated to the opening position. */
export const VECTOR_BACKBONE_300 = rotate(VECTOR_TEMPLATE_300, VECTOR_OPEN_AT);

/** 300 bp circular insert source; 0-based 290..40 spans the origin. */
export const INSERT_TEMPLATE_300 = residues(300, 402);
export const WRAPPED_REGION_SPAN: Span = { start: 290, end: 40 };
export const WRAPPED_REGION_50 = spanResidues(INSERT_TEMPLATE_300, WRAPPED_REGION_SPAN);
/** A CDS in the high-coordinate arm of the wrap: source positions 293..300. */
export const WRAPPED_CDS_SPAN: Span = { start: 292, end: 300 };
export const WRAPPED_CDS_LENGTH = 8;
export const WRAPPED_CDS_PHASE = 1;
/** Indices of that feature inside the 40 bp wrapped amplicon. */
export const WRAPPED_CDS_IN_REGION: Span = {
  start: (WRAPPED_CDS_SPAN.start - WRAPPED_REGION_SPAN.start + 300) % 300,
  end: (WRAPPED_CDS_SPAN.end - WRAPPED_REGION_SPAN.start + 300) % 300,
};

export const INSERT_FORWARD_TAIL_20 = residues(20, 403);
export const INSERT_REVERSE_TAIL_20 = residues(20, 404);
/**
 * Reverse-oriented row: tail + reverse complement(wrapped source) + reverse
 * complement(reverse tail). 20 + 50 + 20 = 90 bp.
 */
export const REVERSED_WRAPPED_90 = `${INSERT_FORWARD_TAIL_20}${reverseComplement(
  WRAPPED_REGION_50,
)}${reverseComplement(INSERT_REVERSE_TAIL_20)}`;

/** The wrapped CDS inside the reversed amplicon: strand flips, phase becomes (L - p) % 3. */
export const REVERSED_CDS_SPAN: Span = {
  start: INSERT_FORWARD_TAIL_20.length + WRAPPED_REGION_50.length - WRAPPED_CDS_IN_REGION.end,
  end: INSERT_FORWARD_TAIL_20.length + WRAPPED_REGION_50.length - WRAPPED_CDS_IN_REGION.start,
};
/** Core document vocabulary for the flipped feature strand. */
export const REVERSED_CDS_STRAND = "-";
export const REVERSED_CDS_MAPPED_STRAND = "reverse";
export const REVERSED_CDS_PHASE = (WRAPPED_CDS_LENGTH - WRAPPED_CDS_PHASE) % 3;

/** Forward-oriented row with the same wrapped source, for the strand-pair test. */
export const FORWARD_WRAPPED_90 = `${INSERT_FORWARD_TAIL_20}${WRAPPED_REGION_50}${INSERT_REVERSE_TAIL_20}`;

export const R2_EXPECTED = Object.freeze({
  vectorTemplateLength: 300,
  vectorBackboneLength: 300,
  vectorOpenAt: 30,
  vectorAmpliconWraps: true,
  wrappedRegionLength: 50,
  reversedInsertLength: 90,
  forwardTailLength: 20,
  reverseTailLength: 20,
  cdsSourceSpan: WRAPPED_CDS_SPAN,
  cdsProductSpan: REVERSED_CDS_SPAN,
  cdsProductLength: WRAPPED_CDS_LENGTH,
  cdsProductStrand: REVERSED_CDS_STRAND,
  cdsProductPhase: REVERSED_CDS_PHASE,
  occurrenceIds: ["vector-pcr:1", "insert-pcr:reversed-wrap:1"] as readonly string[],
  historyLabels: ["PCR amplification of INSERT_SOURCE", "GIBSON ASSEMBLY"] as readonly string[],
});

/** Fail fast when an edit makes two derived facts disagree. */
export function fixtureConflicts(): readonly string[] {
  const conflicts: string[] = [];
  const check = (condition: boolean, message: string): void => {
    if (!condition) conflicts.push(message);
  };
  check(DIRECT_VECTOR_600.length === 600, "direct vector must be 600 bp");
  check(PREPARED_INSERT_119.length === 119, "prepared insert must be 119 bp");
  check(MIXED_CIRCLE_639.length === 639, "mixed circle must be 639 bp");
  check(occurrences(DIRECT_VECTOR_600, VECTOR_END_40) === 1, "vector end arm must be unique");
  check(occurrences(DIRECT_VECTOR_600, VECTOR_START_40) === 1, "vector start arm must be unique");
  check(
    sharedSuffixPrefix(DIRECT_VECTOR_600, PREPARED_INSERT_119) === 40,
    "the vector/insert junction must be exactly 40 bp",
  );
  check(
    `${DIRECT_VECTOR_600}${PREPARED_INSERT_119.slice(40)}`.slice(0, 639) === MIXED_CIRCLE_639,
    "trimming one copy of each arm must give the 639 bp circle",
  );
  check(PCR_LEFT_SOURCE_160.length === 160, "left PCR source must be 160 bp");
  check(PCR_RIGHT_SOURCE_160.length === 160, "right PCR source must be 160 bp");
  check(
    sharedSuffixPrefix(PCR_LEFT_SOURCE_160, PCR_RIGHT_SOURCE_160) === 40,
    "PCR sources must share exactly 40 bases natively",
  );
  check(TWO_PCR_CHAIN_280.length === 280, "two-PCR chain must be 280 bp");
  check(
    sharedSuffixPrefix(NATIVE_LEFT_160, NATIVE_RIGHT_160) === 60,
    "native-over-target sources must share exactly 60 bases",
  );
  check(LINEAR_CHAIN_240.length === 240, "linear chain must be 240 bp");
  check(
    sharedSuffixPrefix(CHAIN_RIGHT_140, CHAIN_LEFT_140) < 20,
    "the chain must have no closing join at the 20 bp minimum",
  );
  check(DIRECT_JOIN_77.length === 137, "direct chain must be 137 bp");
  check(
    sharedSuffixPrefix(DIRECT_LEFT_77, DIRECT_RIGHT_77) === 17,
    "direct parts must share exactly 17 bases",
  );
  check(VECTOR_TEMPLATE_300.length === 300, "vector template must be 300 bp");
  check(VECTOR_BACKBONE_300.length === 300, "retained backbone must be 300 bp");
  check(WRAPPED_REGION_50.length === 50, "wrapped region must be 50 bp");
  check(REVERSED_WRAPPED_90.length === 90, "reversed wrapped insert must be 90 bp");
  check(
    REVERSED_WRAPPED_90 ===
      `${INSERT_FORWARD_TAIL_20}${reverseComplement(WRAPPED_REGION_50)}${reverseComplement(
        INSERT_REVERSE_TAIL_20,
      )}`,
    "the reversed insert must carry both reverse-complemented tails",
  );
  check(
    WRAPPED_CDS_IN_REGION.start === 2 && WRAPPED_CDS_IN_REGION.end === 10,
    "the CDS must occupy indices 2..10 of the wrapped region",
  );
  check(
    REVERSED_CDS_SPAN.start === 60 && REVERSED_CDS_SPAN.end === 68,
    "the reversed CDS must occupy product indices 60..68",
  );
  check(REVERSED_CDS_PHASE === 1, "an 8 bp phase-1 CDS reverses to phase 1");
  return conflicts;
}
