/**
 * GX11 independent oracles (26 November 2026).
 *
 * Every expected sequence, length, junction and rotation in the GX fixtures is
 * produced here from a deterministic ACGT generator and plain string
 * arithmetic. This file imports no production planner, primer designer or
 * readiness code. `docs/qa/gibson-gx/derive-oracles.mjs` recomputes the same
 * values with a second, separate implementation as a cross-check.
 */

const BASES = ["A", "C", "G", "T"] as const;

/** Deterministic template residues. `seed` makes every arm reproducible. */
export function acgt(length: number, seed: number): string {
  let state = seed >>> 0;
  let sequence = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    sequence += BASES[(state >>> 16) & 3] ?? "A";
  }
  return sequence;
}

/** Independently written Watson-Crick complement (no science import). */
export function reverseComplement(residues: string): string {
  const complement: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  return [...residues]
    .reverse()
    .map((base) => complement[base] ?? "N")
    .join("");
}

/** Rotate a circular molecule so `position` becomes its first base. */
export function rotateCircular(residues: string, position: number): string {
  return `${residues.slice(position)}${residues.slice(0, position)}`;
}

/** Longest suffix(left)/prefix(right) match of at least `minimum` bases. */
export function terminalOverlap(left: string, right: string, minimum: number): number {
  const ceiling = Math.min(left.length, right.length);
  for (let length = ceiling; length >= minimum; length -= 1) {
    if (left.endsWith(right.slice(0, length))) return length;
  }
  return 0;
}

/** Literal occurrence count, used to prove fixture arms are unambiguous. */
export function occurrences(haystack: string, needle: string): number {
  if (needle.length === 0) return 0;
  let count = 0;
  for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    if (haystack.slice(index, index + needle.length) === needle) count += 1;
  }
  return count;
}

/* ------------------------------------------------------------------------- *
 * GX3 — 600 bp direct vector + 39 bp PCR insert, 40 bp intended homology
 * ------------------------------------------------------------------------- */

/** Vector prefix B, 40 bases, unique in the vector and absent from the insert. */
export const START_ARM = acgt(40, 11);
/** Vector suffix A, 40 bases, unique in the vector and absent from the insert. */
export const END_ARM = acgt(40, 33);
const VECTOR_MIDDLE = acgt(520, 22);

/** 40 + 520 + 40 = 600 bp. */
export const DIRECT_VECTOR_600 = `${START_ARM}${VECTOR_MIDDLE}${END_ARM}`;
/** The physical PCR template region: 39 bases, no tail. */
export const INSERT_SOURCE_39 = acgt(39, 44);
/** 40 + 39 + 40 = 119 bp prepared insert. */
export const PREPARED_INSERT_119 = `${END_ARM}${INSERT_SOURCE_39}${START_ARM}`;
/** 600 + 39 = 639 bp circle: each 40 bp tail replaces a vector end. */
export const EXPECTED_CIRCLE_639 = `${DIRECT_VECTOR_600}${INSERT_SOURCE_39}`;

export const GX3_EXPECTED = Object.freeze({
  vectorLength: 600,
  insertSourceLength: 39,
  insertAmpliconLength: 119,
  circleLength: 639,
  junctionOne: { length: 40, sequence: END_ARM, leftPart: 0, rightPart: 1, productStart: 560 },
  junctionTwo: { length: 40, sequence: START_ARM, leftPart: 1, rightPart: 0, productStart: 0 },
});

/* ------------------------------------------------------------------------- *
 * GX1/GX2 — intact circular donor, two origin rotations, both closing intents
 * ------------------------------------------------------------------------- */

/** 80 bp intact closed donor; its only terminal self-match is 1 bp. */
export const CIRCULAR_DONOR_80 = acgt(80, 55);
/** Same molecule, origin moved to base 24 (0-based 23). */
export const CIRCULAR_DONOR_ROTATED_23 = rotateCircular(CIRCULAR_DONOR_80, 23);
export const CLOSING_INTENTS = ["circular", "linear"] as const;

/* ------------------------------------------------------------------------- *
 * GX4 — 17 bp direct/direct join with an explicit 20 bp minimum
 * ------------------------------------------------------------------------- */

const DIRECT_SEVENTEEN = acgt(17, 77);
/** Ends with a unique 17-base block. */
export const DIRECT_LEFT = `${acgt(60, 66)}${DIRECT_SEVENTEEN}`;
/** Begins with that same 17-base block. */
export const DIRECT_RIGHT = `${DIRECT_SEVENTEEN}${acgt(60, 88)}`;
export const GX4_EXPECTED = Object.freeze({
  actualSharedBases: 17,
  directJoinMinimum: 20,
  separatePcrRowMinimum: 15,
  passesAdvanced20: false,
  passesDesigned15: true,
});

/* ------------------------------------------------------------------------- *
 * GX5 — two PCR fragments, requested SHARED 40, never a silent 80
 * ------------------------------------------------------------------------- */

/** The single 40 bp homology block both PCR sources already own. */
export const SHARED_HOMOLOGY_40 = acgt(40, 99);
/** 120 + 40 = 160 bp, ending with H. */
export const PCR_SOURCE_LEFT = `${acgt(120, 101)}${SHARED_HOMOLOGY_40}`;
/** 40 + 120 = 160 bp, beginning with H. */
export const PCR_SOURCE_RIGHT = `${SHARED_HOMOLOGY_40}${acgt(120, 102)}`;

/**
 * The v1 per-primer-arm rule copies the previous fragment's last 40 bases onto
 * the forward primer and the next fragment's first 40 bases onto the reverse
 * primer. Because both sources already own H, each prepared amplicon carries H
 * twice at the shared end, so the real junction is 80 bp. This is the outcome
 * the new shared-junction contract must not silently publish under a "40".
 */
export function legacyArmAmpliconLeft(): string {
  return `${PCR_SOURCE_RIGHT.slice(-40)}${PCR_SOURCE_LEFT}${PCR_SOURCE_RIGHT.slice(0, 40)}`;
}
export function legacyArmAmpliconRight(): string {
  return `${PCR_SOURCE_LEFT.slice(-40)}${PCR_SOURCE_RIGHT}${PCR_SOURCE_LEFT.slice(0, 40)}`;
}
export const GX5_EXPECTED = Object.freeze({
  requestedShared: 40,
  naturalShared: 40,
  legacyArmShared: 80,
  acceptableActualShared: [40] as readonly number[],
});

/* ------------------------------------------------------------------------- *
 * GX6 — open one-join chain versus a separately verified closure
 * ------------------------------------------------------------------------- */

const CHAIN_ARM_40 = acgt(40, 112);
/** 100 + 40 = 140 bp, ending with the chain homology. */
export const CHAIN_LEFT = `${acgt(100, 111)}${CHAIN_ARM_40}`;
/** 40 + 100 = 140 bp, beginning with the chain homology. */
export const CHAIN_RIGHT = `${CHAIN_ARM_40}${acgt(100, 113)}`;
/** 140 + 100 = 240 bp open chain. */
export const CHAIN_LINEAR_PRODUCT = `${CHAIN_LEFT}${CHAIN_RIGHT.slice(40)}`;
export const GX6_EXPECTED = Object.freeze({
  chainSharedBases: 40,
  linearLength: 240,
  linearJunctionCount: 1,
  closingOverlapBases: 0,
  circularRequestRefusalCode: "science.gibson-assembly.no-circular-product",
});

/* ------------------------------------------------------------------------- *
 * GX10 — whole-vector PCR, reverse orientation and origin-spanning insert
 * ------------------------------------------------------------------------- */

/** 300 bp circular vector template. */
export const VECTOR_PCR_TEMPLATE = acgt(300, 121);
/** Whole-vector PCR opens at base 31 (0-based 30). */
export const VECTOR_PCR_JUNCTION = 30;
/** 300 bp retained backbone, junction first. */
export const VECTOR_RETAINED_300 = rotateCircular(VECTOR_PCR_TEMPLATE, VECTOR_PCR_JUNCTION);

/** 300 bp circular insert template (seed chosen for a unique 40 bp wrap). */
export const INSERT_PCR_TEMPLATE = acgt(300, 777);
/** 5 bases ending at 300 plus 35 bases from the origin: 40 bp wrap. */
export const WRAPPED_REGION_40 = rotateCircular(INSERT_PCR_TEMPLATE, 295).slice(0, 40);
export const INSERT_FORWARD_TAIL_20 = acgt(20, 141);
export const INSERT_REVERSE_TAIL_20 = acgt(20, 142);
/** 20 + 40 + 20 = 80 bp reverse-oriented prepared insert. */
export const REVERSE_WRAPPED_PRODUCT_80 = `${INSERT_FORWARD_TAIL_20}${reverseComplement(
  WRAPPED_REGION_40,
)}${reverseComplement(INSERT_REVERSE_TAIL_20)}`;

export const GX10_EXPECTED = Object.freeze({
  vectorTemplateLength: 300,
  vectorRetainedLength: 300,
  vectorJunction: 30,
  vectorWraps: true,
  wrappedRegionLength: 40,
  reverseInsertLength: 80,
  tailLength: 20,
});

/** Fail fast when a fixture edit breaks one of the hand-derived invariants. */
export function fixtureConflicts(): readonly string[] {
  const conflicts: string[] = [];
  const check = (condition: boolean, message: string): void => {
    if (!condition) conflicts.push(message);
  };
  check(DIRECT_VECTOR_600.length === 600, "direct vector must be 600 bp");
  check(INSERT_SOURCE_39.length === 39, "insert source must be 39 bp");
  check(PREPARED_INSERT_119.length === 119, "prepared insert must be 119 bp");
  check(EXPECTED_CIRCLE_639.length === 639, "circle must be 639 bp");
  check(occurrences(DIRECT_VECTOR_600, END_ARM) === 1, "end arm must be unique");
  check(occurrences(DIRECT_VECTOR_600, START_ARM) === 1, "start arm must be unique");
  check(occurrences(INSERT_SOURCE_39, END_ARM) === 0, "insert must not own the end arm");
  check(occurrences(INSERT_SOURCE_39, START_ARM) === 0, "insert must not own the start arm");
  check(
    `${DIRECT_VECTOR_600}${PREPARED_INSERT_119.slice(40)}`.slice(0, 639) === EXPECTED_CIRCLE_639,
    "trimming both 40 bp tails must give the 639 bp circle",
  );
  check(CIRCULAR_DONOR_80.length === 80, "donor must be 80 bp");
  check(CIRCULAR_DONOR_ROTATED_23.length === 80, "rotation must preserve length");
  check(
    `${CIRCULAR_DONOR_ROTATED_23.slice(80 - 23)}${CIRCULAR_DONOR_ROTATED_23.slice(0, 80 - 23)}` ===
      CIRCULAR_DONOR_80,
    "rotating back must restore the donor",
  );
  check(terminalOverlap(DIRECT_LEFT, DIRECT_RIGHT, 1) === 17, "direct join must share 17");
  check(terminalOverlap(DIRECT_LEFT, DIRECT_RIGHT, 20) === 0, "17 must fail a 20 bp minimum");
  check(terminalOverlap(DIRECT_LEFT, DIRECT_RIGHT, 15) === 17, "17 must pass a 15 bp minimum");
  check(
    terminalOverlap(PCR_SOURCE_LEFT, PCR_SOURCE_RIGHT, 1) === 40,
    "PCR sources must share exactly 40",
  );
  check(
    terminalOverlap(legacyArmAmpliconLeft(), legacyArmAmpliconRight(), 1) === 80,
    "v1 per-primer arms must create an 80 bp shared junction",
  );
  check(terminalOverlap(CHAIN_LEFT, CHAIN_RIGHT, 1) === 40, "chain must share 40");
  check(terminalOverlap(CHAIN_RIGHT, CHAIN_LEFT, 1) === 0, "chain must have no closing join");
  check(CHAIN_LINEAR_PRODUCT.length === 240, "chain product must be 240 bp");
  check(VECTOR_PCR_TEMPLATE.length === 300, "vector template must be 300 bp");
  check(VECTOR_RETAINED_300.length === 300, "retained backbone must be 300 bp");
  check(WRAPPED_REGION_40.length === 40, "wrapped region must be 40 bp");
  check(REVERSE_WRAPPED_PRODUCT_80.length === 80, "reverse insert must be 80 bp");
  return conflicts;
}
