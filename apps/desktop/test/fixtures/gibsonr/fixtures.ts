/**
 * Synthetic fixtures for the annotation-resilience acceptance lane.
 *
 * No real plasmid is used or claimed. Every molecule is generated from a
 * seeded LCG, so the files are byte-stable and no capture can be mistaken for
 * the user's real experiment. The LOCUS names carry `_syn`/`_ann`.
 *
 * The arithmetic is deliberately plain: slices, concatenation and modulo only.
 * No production planner, primer designer or remapper is imported, so the
 * expected product and feature spans below are independent of the code under
 * test.
 *
 * Coordinates
 * - internal residues are 0-based;
 * - GenBank features are 1-based inclusive;
 * - the Features table prints 0-based half-open spans joined by an en dash.
 *
 * Geometry (hand-derived, mirrored by the unit test):
 *
 *   The 2,400 bp circular vector carries one SmaI site CCCGGG at 600..606.
 *   The Gibson wizard's cut is at 603, so the rotated vector is
 *   V[603..] + V[..603] and the product is that arc followed by the insert's
 *   kept window.
 *
 *   Each 1,600 bp insert is a linear molecule: a 300 bp left flank, the
 *   900 bp kept window 300..1200 and a 400 bp right flank. Selecting the
 *   window feature makes the row a PCR template; the designed pair uses
 *   40-base overlap tails. The product is therefore
 *   rotatedVector + insert[300..1200] = 3,300 bp.
 *
 *   `GBR_INS_CROSS` carries two large, KanR-like annotations that cross a
 *   retained-window edge: KANR starts at 200 (100 bases inside the removed
 *   left flank) and AMP_SIGNAL ends at 1300 (100 bases inside the removed
 *   right flank). Their surviving pieces are the clipped spans 300..1100 and
 *   900..1200.
 *
 *   `GBR_INS_FLANK` carries only annotations that lie wholly in the trimmed
 *   flanks, so the same assembly must exclude them without blocking creation.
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

/** Count non-overlapping-agnostic occurrences of `needle` in `haystack`. */
export function occurrences(haystack: string, needle: string): number {
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at >= 0) {
    count += 1;
    at = haystack.indexOf(needle, at + 1);
  }
  return count;
}

/* ------------------------------------------------------------------------- *
 * Molecules
 * ------------------------------------------------------------------------- */

export const HOMOLOGY_LENGTH = 40;

export const VECTOR_NAME = "GBR_VEC_ann";
export const VECTOR_LENGTH = 2400;
/** 0-based start of the unique SmaI site CCCGGG. */
export const VECTOR_SITE_START = 600;
/** The wizard publishes the cut as `SmaI:<cut>`. */
export const VECTOR_CUT = VECTOR_SITE_START + 3;

const vectorPrefix = generatedResidues(VECTOR_SITE_START, 0x51ab_1e5);
const vectorSuffix = generatedResidues(VECTOR_LENGTH - VECTOR_SITE_START - 6, 0x51ab_1e6);
export const VECTOR_RESIDUES = `${vectorPrefix}CCCGGG${vectorSuffix}`;

export const VECTOR_FEATURES: readonly SyntheticFeature[] = [
  { label: "VEC_MARK", type: "misc_feature", start: 101, end: 300 },
];

export const INSERT_CROSS_NAME = "GBR_INS_X_ann";
export const INSERT_FLANK_NAME = "GBR_INS_F_ann";
export const INSERT_LENGTH = 1600;
/** 0-based half-open kept window, selected through the INS_CORE feature. */
export const WINDOW_START = 300;
export const WINDOW_END = 1200;
export const WINDOW_LENGTH = WINDOW_END - WINDOW_START;

export const INSERT_CROSS_RESIDUES = generatedResidues(INSERT_LENGTH, 0x0000_c0de);
export const INSERT_FLANK_RESIDUES = generatedResidues(INSERT_LENGTH, 0x0000_c0df);

/**
 * Two large-donor annotations cross the retained window on either side:
 * - KANR is a 900 bp CDS, 200..1100 in source coordinates;
 * - AMP_SIGNAL is a 400 bp misc feature, 900..1300.
 * `INS_CORE` names the kept window itself, so the map click that selects the
 * row's region is a feature gesture, exactly like the multi-fragment fixture.
 */
export const INSERT_CROSS_FEATURES: readonly SyntheticFeature[] = [
  { label: "KANR", type: "CDS", start: 201, end: 1100 },
  { label: "INS_CORE", type: "misc_feature", start: WINDOW_START + 1, end: WINDOW_END },
  { label: "AMP_SIGNAL", type: "misc_feature", start: 901, end: 1300 },
];

/**
 * The exclusion case: every non-window annotation lies wholly in a trimmed
 * flank. Both must be excluded from the product without blocking it.
 */
export const INSERT_FLANK_FEATURES: readonly SyntheticFeature[] = [
  { label: "LEFT_REMOVED", type: "misc_feature", start: 1, end: 200 },
  { label: "INS_CORE", type: "misc_feature", start: WINDOW_START + 1, end: WINDOW_END },
  { label: "RIGHT_REMOVED", type: "misc_feature", start: 1301, end: 1500 },
];

/* ------------------------------------------------------------------------- *
 * Independent product oracle
 * ------------------------------------------------------------------------- */

export const ROTATED_VECTOR = `${VECTOR_RESIDUES.slice(VECTOR_CUT)}${VECTOR_RESIDUES.slice(
  0,
  VECTOR_CUT,
)}`;
export const INSERT_WINDOW_RESIDUES = INSERT_CROSS_RESIDUES.slice(WINDOW_START, WINDOW_END);
export const FLANK_WINDOW_RESIDUES = INSERT_FLANK_RESIDUES.slice(WINDOW_START, WINDOW_END);
export const PRODUCT_LENGTH = VECTOR_LENGTH + WINDOW_LENGTH;
export const PRODUCT_RESIDUES = `${ROTATED_VECTOR}${INSERT_WINDOW_RESIDUES}`;
export const FLANK_PRODUCT_RESIDUES = `${ROTATED_VECTOR}${FLANK_WINDOW_RESIDUES}`;

export const PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_CROSS_NAME}`;
export const FLANK_PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_FLANK_NAME}`;

/** 0-based half-open product spans, in the order the Features table prints them. */
export const VEC_MARK_PRODUCT_SPAN = {
  start: (100 - VECTOR_CUT + VECTOR_LENGTH) % VECTOR_LENGTH,
  end: (300 - VECTOR_CUT + VECTOR_LENGTH) % VECTOR_LENGTH,
} as const;

/** KANR survives only from the window start to its own end: 300..1100. */
export const KANR_SOURCE_SPAN = { start: 200, end: 1100 } as const;
export const KANR_CLIPPED_SPAN = { start: WINDOW_START, end: KANR_SOURCE_SPAN.end } as const;
export const KANR_PRODUCT_SPAN = {
  start: VECTOR_LENGTH,
  end: VECTOR_LENGTH + (KANR_SOURCE_SPAN.end - WINDOW_START),
} as const;

/** AMP_SIGNAL survives from its own start to the window end: 900..1200. */
export const AMP_SIGNAL_SOURCE_SPAN = { start: 900, end: 1300 } as const;
export const AMP_SIGNAL_CLIPPED_SPAN = {
  start: AMP_SIGNAL_SOURCE_SPAN.start,
  end: WINDOW_END,
} as const;
export const AMP_SIGNAL_PRODUCT_SPAN = {
  start: VECTOR_LENGTH + (AMP_SIGNAL_SOURCE_SPAN.start - WINDOW_START),
  end: PRODUCT_LENGTH,
} as const;

export const INS_CORE_PRODUCT_SPAN = { start: VECTOR_LENGTH, end: PRODUCT_LENGTH } as const;

/** The source span the designed pair's amplicon covers (1-based, inclusive, as printed). */
export const AMPLICON_SOURCE_TEXT = `${String(WINDOW_START + 1)}..${String(WINDOW_END)}`;
export const AMPLICON_LENGTH = WINDOW_LENGTH + 2 * HOMOLOGY_LENGTH;

/** The features table prints 0-based half-open spans with an en dash. */
export function spanText(span: { readonly start: number; readonly end: number }): string {
  return `${String(span.start)}\u2013${String(span.end)}`;
}

/** The UI groups thousands in lengths. */
export function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

/** Site and length conflicts for the vector molecule. */
function vectorConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (VECTOR_RESIDUES.length !== VECTOR_LENGTH) {
    conflicts.push(`the vector is ${String(VECTOR_RESIDUES.length)} bp`);
  }
  if (VECTOR_RESIDUES.slice(VECTOR_SITE_START, VECTOR_SITE_START + 6) !== "CCCGGG") {
    conflicts.push("the SmaI site is not at the declared position");
  }
  const siteCount = occurrences(VECTOR_RESIDUES, "CCCGGG") + occurrences(VECTOR_RESIDUES, "GGGCCC");
  if (siteCount !== 1) {
    conflicts.push(`the vector carries ${String(siteCount)} SmaI sites, not one`);
  }
  return conflicts;
}

/** One terminal arm must occur once in the vector and never in an insert. */
function armConflicts(
  label: "start" | "end",
  arm: string,
  vector: string,
  inserts: readonly string[],
): readonly string[] {
  const conflicts: string[] = [];
  if (occurrences(vector, arm) !== 1) {
    conflicts.push(`the vector ${label} arm is not unique in the vector`);
  }
  for (const insert of inserts) {
    if (occurrences(insert, arm) !== 0) {
      conflicts.push(`the vector ${label} arm occurs in an insert`);
    }
  }
  return conflicts;
}

export interface HomologyGuardInput {
  readonly vector: string;
  /** 0-based source position where the circle is opened. */
  readonly cut: number;
  readonly inserts: readonly string[];
  readonly homologyLength?: number;
}

/** `length` bases of a circular sequence starting at `start` (which may wrap). */
export function circularArm(sequence: string, start: number, length: number): string {
  const size = sequence.length;
  const residues: string[] = [];
  for (let offset = 0; offset < length; offset += 1) {
    residues.push(sequence[(((start + offset) % size) + size) % size]!);
  }
  return residues.join("");
}

/**
 * Terminal-homology conflicts for a circular vector opened at `cut`.
 *
 * The biology uses the two arms adjacent to the cut: the retained molecule
 * starts at the cut and ends at the base before it. Checking the molecule's
 * origin and last base instead would pass a fixture whose actual overlap arms
 * collide elsewhere.
 */
export function homologyConflictsFor(input: HomologyGuardInput): readonly string[] {
  const length = input.homologyLength ?? HOMOLOGY_LENGTH;
  const vectorStartArm = circularArm(input.vector, input.cut, length);
  const vectorEndArm = circularArm(input.vector, input.cut - length, length);
  return [
    ...(vectorStartArm === vectorEndArm ? ["the vector's two overlap arms are identical"] : []),
    ...armConflicts("start", vectorStartArm, input.vector, input.inserts),
    ...armConflicts("end", vectorEndArm, input.vector, input.inserts),
  ];
}

/** Terminal-homology conflicts: both cut-adjacent arms distinct, unique and absent from inserts. */
function homologyConflicts(): readonly string[] {
  return homologyConflictsFor({
    vector: VECTOR_RESIDUES,
    cut: VECTOR_CUT,
    inserts: [INSERT_CROSS_RESIDUES, INSERT_FLANK_RESIDUES],
  });
}

/** Product and clipping conflicts for both insert molecules. */
function productConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (PRODUCT_RESIDUES.length !== PRODUCT_LENGTH) {
    conflicts.push(`the product is ${String(PRODUCT_RESIDUES.length)} bp`);
  }
  if (!PRODUCT_RESIDUES.startsWith(ROTATED_VECTOR)) {
    conflicts.push("the product does not start with the rotated vector");
  }
  if (!PRODUCT_RESIDUES.endsWith(INSERT_WINDOW_RESIDUES)) {
    conflicts.push("the product does not end with the insert window");
  }
  if (FLANK_PRODUCT_RESIDUES !== `${ROTATED_VECTOR}${FLANK_WINDOW_RESIDUES}`) {
    conflicts.push("the flank product is not the rotated vector plus its window");
  }
  if (INSERT_WINDOW_RESIDUES === FLANK_WINDOW_RESIDUES) {
    conflicts.push("the two inserts share an identical window sequence");
  }
  if (KANR_CLIPPED_SPAN.end - KANR_CLIPPED_SPAN.start !== 800) {
    conflicts.push("KANR does not survive as an 800 bp piece");
  }
  if (AMP_SIGNAL_CLIPPED_SPAN.end - AMP_SIGNAL_CLIPPED_SPAN.start !== 300) {
    conflicts.push("AMP_SIGNAL does not survive as a 300 bp piece");
  }
  return conflicts;
}

/**
 * Reject a fixture set that could assemble some other way: the harboured site
 * must be unique, the terminal vector arms must be unique across both
 * molecules, and the window arithmetic must agree with the expected spans.
 */
export function fixtureConflicts(): readonly string[] {
  return [...vectorConflicts(), ...homologyConflicts(), ...productConflicts()];
}

/* ------------------------------------------------------------------------- *
 * Writing
 * ------------------------------------------------------------------------- */

/** GenBank text; features carry 1-based inclusive spans. */
export function genbank(
  name: string,
  topology: "linear" | "circular",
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
  const featureLines = features.flatMap((feature) => [
    `     ${feature.type.padEnd(16)}${String(feature.start)}..${String(feature.end)}`,
    `                     /label="${feature.label}"`,
  ]);
  return [
    `LOCUS       ${name.slice(0, 16).padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 21-NOV-2026`,
    "DEFINITION  Synthetic annotation-resilience fixture (not a real plasmid).",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function writeDocument(
  directory: string,
  file: string,
  name: string,
  topology: "linear" | "circular",
  residues: string,
  features: readonly SyntheticFeature[],
): string {
  const target = path.join(directory, file);
  writeFileSync(target, genbank(name, topology, residues, features), "utf8");
  return target;
}

export interface CrossingFixtures {
  readonly vector: string;
  readonly insert: string;
}

/** The crossing case: vector + a single insert whose features cross the window. */
export function writeCrossingFixtures(root: string): CrossingFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    vector: writeDocument(
      directory,
      "gbr-vector-synthetic.gb",
      VECTOR_NAME,
      "circular",
      VECTOR_RESIDUES,
      VECTOR_FEATURES,
    ),
    insert: writeDocument(
      directory,
      "gbr-insert-cross-synthetic.gb",
      INSERT_CROSS_NAME,
      "linear",
      INSERT_CROSS_RESIDUES,
      INSERT_CROSS_FEATURES,
    ),
  };
}

export interface ExclusionFixtures {
  readonly vector: string;
  readonly insert: string;
}

/** The exclusion case: the same vector and an insert with flank-only features. */
export function writeExclusionFixtures(root: string): ExclusionFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    vector: writeDocument(
      directory,
      "gbr-vector-synthetic.gb",
      VECTOR_NAME,
      "circular",
      VECTOR_RESIDUES,
      VECTOR_FEATURES,
    ),
    insert: writeDocument(
      directory,
      "gbr-insert-flank-synthetic.gb",
      INSERT_FLANK_NAME,
      "linear",
      INSERT_FLANK_RESIDUES,
      INSERT_FLANK_FEATURES,
    ),
  };
}
