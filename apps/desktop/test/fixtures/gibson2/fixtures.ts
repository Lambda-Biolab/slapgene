/**
 * Synthetic fixtures for the independent Gibson acceptance QA lane.
 *
 * No real plasmid is used or claimed. `REAL_FILES_AVAILABLE` stays false: the
 * user's `pIDMv5K-J23100-aeBlue-B1006.dna` and
 * `CAGA12-Luc2 reporter construct.dna` are absent from every searched
 * worktree, so every molecule here is generated deterministically. LOCUS names
 * carry `_syn`/`_ann` so no capture can be mistaken for the real experiment.
 *
 * The arithmetic is deliberately plain: slices and concatenation only. No
 * production planner or primer designer is imported, so these values are
 * independent expectations for the E2E specs.
 *
 * Coordinates
 * - internal residues are 0-based;
 * - GenBank features are 1-based inclusive;
 * - the Features table prints 0-based half-open spans joined by an en dash.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const REAL_FILES_AVAILABLE = false;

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

/* ------------------------------------------------------------------------- *
 * Single-insert slot fixture
 *
 * The journey only needs a vector and two other DNA documents the Fragment
 * source ports can open, replace and list as Recent. The molecules do not need
 * terminal homology because this scenario never assembles a product.
 * ------------------------------------------------------------------------- */

export const SINGLE_VECTOR_NAME = "SLOT_VEC_syn";
export const SINGLE_INSERT_A_NAME = "SLOT_INS_A_syn";
export const SINGLE_INSERT_B_NAME = "SLOT_INS_B_syn";

export const SINGLE_VECTOR_RESIDUES = generatedResidues(1800, 0x51ab_1e5);
export const SINGLE_INSERT_A_RESIDUES = generatedResidues(300, 0x0bad_f00d);
export const SINGLE_INSERT_B_RESIDUES = generatedResidues(420, 0x1234_abcd);
export const SINGLE_PASTE_RESIDUES = generatedResidues(200, 0x00c0_ffee);

export interface SingleInsertFixtures {
  readonly vector: string;
  readonly insertA: string;
  readonly insertB: string;
}

/* ------------------------------------------------------------------------- *
 * Annotated direct-fragment fixture
 *
 * A linear vector and a linear insert whose 40-base terminal sequences
 * cross-match, so the Gibson graph search can close the circle with no PCR.
 * The insert therefore contributes only its middle 520 bases; the two 40-base
 * overlaps are shared with the vector's ends and must not be duplicated.
 * ------------------------------------------------------------------------- */

export const DIRECT_VECTOR_NAME = "DIRECT_VEC_ann";
export const DIRECT_INSERT_NAME = "DIRECT_INS_ann";

export const HOMOLOGY_LENGTH = 40;
export const DIRECT_VECTOR_LENGTH = 2000;
export const DIRECT_INSERT_LENGTH = 600;
export const DIRECT_INSERT_KEPT_LENGTH = DIRECT_INSERT_LENGTH - 2 * HOMOLOGY_LENGTH;
export const DIRECT_PRODUCT_LENGTH = DIRECT_VECTOR_LENGTH + DIRECT_INSERT_KEPT_LENGTH;

const OVERLAP_START = generatedResidues(HOMOLOGY_LENGTH, 0x1234_abcd);
const OVERLAP_END = generatedResidues(HOMOLOGY_LENGTH, 0x0bad_f00d);
const VECTOR_MIDDLE = generatedResidues(1920, 0x00c0_ffee);
const INSERT_MIDDLE = generatedResidues(DIRECT_INSERT_KEPT_LENGTH, 0x0000_1515);

export const DIRECT_VECTOR_RESIDUES = `${OVERLAP_START}${VECTOR_MIDDLE}${OVERLAP_END}`;
export const DIRECT_INSERT_RESIDUES = `${OVERLAP_END}${INSERT_MIDDLE}${OVERLAP_START}`;

/** The assembled circle: the whole vector then the insert's kept middle. */
export const DIRECT_PRODUCT_RESIDUES = `${DIRECT_VECTOR_RESIDUES}${INSERT_MIDDLE}`;

/**
 * Insert annotations:
 * - `INS_CORE` sits entirely inside the kept middle;
 * - `INS_TRIMMED_END` sits entirely inside a homology arm that the join
 *   consumes, so it must be recorded as excluded rather than remapped.
 */
export const DIRECT_VECTOR_FEATURES: readonly SyntheticFeature[] = [
  { label: "VEC_MARK", type: "misc_feature", start: 101, end: 200 },
];

export const DIRECT_INSERT_FEATURES: readonly SyntheticFeature[] = [
  { label: "INS_TRIMMED_END", type: "misc_feature", start: 1, end: HOMOLOGY_LENGTH },
  { label: "INS_CORE", type: "misc_feature", start: HOMOLOGY_LENGTH + 1, end: 560 },
];

/** The vector feature's product span, 0-based half-open: unchanged. */
export const VEC_MARK_PRODUCT_SPAN = { start: 100, end: 200 } as const;

/**
 * `INS_CORE` is exactly the kept middle: product offset 40..560 of the insert
 * is the arm the join consumes, so the core starts at the first insert base on
 * the product (2000) and its 520 bases end at the product end.
 */
export const INS_CORE_PRODUCT_SPAN = {
  start: DIRECT_VECTOR_LENGTH,
  end: DIRECT_PRODUCT_LENGTH,
} as const;

export const DIRECT_PRODUCT_NAME = `Gibson Assembly of ${DIRECT_VECTOR_NAME} + ${DIRECT_INSERT_NAME}`;

/** The features table prints 0-based half-open spans with an en dash. */
export function spanText(span: { readonly start: number; readonly end: number }): string {
  return `${String(span.start)}\u2013${String(span.end)}`;
}

/** The UI groups thousands in lengths. */
export function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

/**
 * Assert the fixture can only assemble through the intended 40-base homologies:
 * the insert has no internal copy of either arm and the product is exactly the
 * vector plus the middle.
 */
export function fixtureConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (!DIRECT_PRODUCT_RESIDUES.startsWith(DIRECT_VECTOR_RESIDUES)) {
    conflicts.push("the product does not start with the vector");
  }
  if (!DIRECT_PRODUCT_RESIDUES.endsWith(INSERT_MIDDLE)) {
    conflicts.push("the product does not end with the insert middle");
  }
  if (DIRECT_PRODUCT_RESIDUES.length !== DIRECT_PRODUCT_LENGTH) {
    conflicts.push(`the product is ${String(DIRECT_PRODUCT_RESIDUES.length)} bp`);
  }
  // Each homology arm must occur exactly once: the suffix arm at the insert's
  // start and the start arm at its end. A repeat inside the middle would make
  // the join ambiguous.
  const occurrences = (haystack: string, needle: string): number => {
    let count = 0;
    let at = haystack.indexOf(needle);
    while (at >= 0) {
      count += 1;
      at = haystack.indexOf(needle, at + 1);
    }
    return count;
  };
  if (occurrences(DIRECT_INSERT_RESIDUES, OVERLAP_START) !== 1) {
    conflicts.push("the insert does not carry exactly one start arm");
  }
  if (occurrences(DIRECT_INSERT_RESIDUES, OVERLAP_END) !== 1) {
    conflicts.push("the insert does not carry exactly one end arm");
  }
  if (INSERT_MIDDLE.length !== DIRECT_INSERT_KEPT_LENGTH) {
    conflicts.push("the kept middle has the wrong length");
  }
  return conflicts;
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
    `LOCUS       ${name.slice(0, 16).padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 20-NOV-2026`,
    "DEFINITION  Synthetic Gibson acceptance-QA fixture (real experiment unverified).",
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

export function writeSingleInsertFixtures(root: string): SingleInsertFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    vector: writeDocument(
      directory,
      "slot-vector-synthetic.gb",
      SINGLE_VECTOR_NAME,
      "circular",
      SINGLE_VECTOR_RESIDUES,
      [{ label: "SLOT_VEC_MARK", type: "misc_feature", start: 1, end: 60 }],
    ),
    insertA: writeDocument(
      directory,
      "slot-insert-a-synthetic.gb",
      SINGLE_INSERT_A_NAME,
      "linear",
      SINGLE_INSERT_A_RESIDUES,
      [{ label: "SLOT_INS_A", type: "misc_feature", start: 21, end: 120 }],
    ),
    insertB: writeDocument(
      directory,
      "slot-insert-b-synthetic.gb",
      SINGLE_INSERT_B_NAME,
      "linear",
      SINGLE_INSERT_B_RESIDUES,
      [{ label: "SLOT_INS_B", type: "misc_feature", start: 21, end: 120 }],
    ),
  };
}

export interface DirectFixtures {
  readonly vector: string;
  readonly insert: string;
}

export function writeDirectFixtures(root: string): DirectFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  return {
    vector: writeDocument(
      directory,
      "direct-vector-annotated-synthetic.gb",
      DIRECT_VECTOR_NAME,
      "linear",
      DIRECT_VECTOR_RESIDUES,
      DIRECT_VECTOR_FEATURES,
    ),
    insert: writeDocument(
      directory,
      "direct-insert-annotated-synthetic.gb",
      DIRECT_INSERT_NAME,
      "linear",
      DIRECT_INSERT_RESIDUES,
      DIRECT_INSERT_FEATURES,
    ),
  };
}
