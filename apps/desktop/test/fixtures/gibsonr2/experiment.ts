/**
 * Synthetic experiment for the arbitrary-replacement acceptance E2E.
 *
 * The user's real molecules are absent, so this module builds deterministic
 * placeholder DNA with the geometry the workflow needs:
 *
 *   vector  3,000 bp circular, remove 901..1500 (600 bp), retain 2,400 bp;
 *   insert  2,000 bp linear, keep 601..1400 (800 bp);
 *   product 3,200 bp circular = retained backbone + kept insert region.
 *
 * The untouched vector is deliberately NOT a restriction-site cut: the removed
 * range is an arbitrary interior span selected by the user, and the vector pair
 * is an inverse PCR on the original circle. Neither end of the removed range is
 * the origin.
 *
 * The arithmetic is plain: slices, concatenation, reverse complements and
 * modulo. No production planner, primer designer, amplifier or remapper is
 * imported here, so every number below is independent of the code under test.
 *
 * Coordinates
 * - internal residues are 0-based;
 * - GenBank features are 1-based inclusive;
 * - the Features table prints 0-based half-open spans joined by an en dash.
 *
 * Annotations
 * - the vector carries one feature wholly inside the removed range, one that
 *   crosses the kept boundary at 900, and two wholly inside the two kept arcs;
 * - the insert carries one feature wholly outside the kept region, one that
 *   crosses the kept region's left edge, and two wholly inside it.
 * So the product must keep two clipped partials and four exact features, and
 * must exclude the two features with no surviving base.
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

/* ------------------------------------------------------------------------- *
 * Molecules
 * ------------------------------------------------------------------------- */

/** LOCUS names say `ann`; no capture may be mistaken for the user's real DNA. */
export const VECTOR_NAME = "GAR2_VEC_ann";
export const INSERT_NAME = "GAR2_INS_ann";

export const VECTOR_LENGTH = 3000;
export const INSERT_LENGTH = 2000;

/** 0-based half-open replaced span, an arbitrary interior range. */
export const REMOVED_SPAN = { start: 900, end: 1500 } as const;
export const REMOVED_LENGTH = REMOVED_SPAN.end - REMOVED_SPAN.start;
export const RETAINED_LENGTH = VECTOR_LENGTH - REMOVED_LENGTH;

/** 0-based half-open kept insert region, an arbitrary interior range. */
export const SELECTED_SPAN = { start: 600, end: 1400 } as const;
export const SELECTED_LENGTH = SELECTED_SPAN.end - SELECTED_SPAN.start;

export const HOMOLOGY_LENGTH = 40;
export const PRODUCT_LENGTH = RETAINED_LENGTH + SELECTED_LENGTH;
export const INSERT_AMPLICON_LENGTH = HOMOLOGY_LENGTH + SELECTED_LENGTH + HOMOLOGY_LENGTH;

export const VECTOR_RESIDUES = generatedResidues(VECTOR_LENGTH, 0x600d_51ab);
export const INSERT_RESIDUES = generatedResidues(INSERT_LENGTH, 0x600d_1eaf);

/* 0-based half-open annotation spans, held separately so the oracle and the
 * GenBank writer cannot drift. */
export const VEC_DROPPED_SPAN = { start: 900, end: 1500 } as const;
export const VEC_EDGE_SPAN = { start: 849, end: 1000 } as const;
export const VEC_TAIL_SPAN = { start: 100, end: 200 } as const;
export const VEC_MID_SPAN = { start: 2000, end: 2100 } as const;

export const INS_OUTSIDE_SPAN = { start: 100, end: 300 } as const;
export const INS_EDGE_SPAN = { start: 500, end: 700 } as const;
export const INS_SELECTED_SPAN = { start: 600, end: 1400 } as const;
export const INS_INSIDE_SPAN = { start: 900, end: 1200 } as const;

/** GenBank spans are 1-based inclusive. */
function toGenbank(span: { readonly start: number; readonly end: number }): {
  readonly start: number;
  readonly end: number;
} {
  return { start: span.start + 1, end: span.end };
}

export const VECTOR_FEATURES: readonly SyntheticFeature[] = [
  { label: "VEC_EDGE", type: "misc_feature", ...toGenbank(VEC_EDGE_SPAN) },
  { label: "VEC_TAIL", type: "misc_feature", ...toGenbank(VEC_TAIL_SPAN) },
  { label: "VEC_DROPPED", type: "misc_feature", ...toGenbank(VEC_DROPPED_SPAN) },
  { label: "VEC_MID", type: "misc_feature", ...toGenbank(VEC_MID_SPAN) },
];

export const INSERT_FEATURES: readonly SyntheticFeature[] = [
  { label: "INS_OUTSIDE", type: "misc_feature", ...toGenbank(INS_OUTSIDE_SPAN) },
  { label: "INS_EDGE", type: "misc_feature", ...toGenbank(INS_EDGE_SPAN) },
  { label: "INS_SELECTED", type: "misc_feature", ...toGenbank(INS_SELECTED_SPAN) },
  { label: "INS_INSIDE", type: "misc_feature", ...toGenbank(INS_INSIDE_SPAN) },
];

/** The feature whose span becomes the row's selected region. */
export const WINDOW_FEATURE = "INS_SELECTED";
/** The feature whose span becomes the vector's replaced region. */
export const REMOVED_FEATURE = "VEC_DROPPED";

/* ------------------------------------------------------------------------- *
 * Independent product oracle
 * ------------------------------------------------------------------------- */

/** The retained backbone: V[1500..3000] then V[0..900]. */
export function retainedBackbone(vector: string = VECTOR_RESIDUES): string {
  return `${vector.slice(REMOVED_SPAN.end)}${vector.slice(0, REMOVED_SPAN.start)}`;
}

/** The replaced bases themselves, for negative assertions. */
export function removedRegion(vector: string = VECTOR_RESIDUES): string {
  return vector.slice(REMOVED_SPAN.start, REMOVED_SPAN.end);
}

/** The kept insert region. */
export function selectedRegion(insert: string = INSERT_RESIDUES): string {
  return insert.slice(SELECTED_SPAN.start, SELECTED_SPAN.end);
}

/** Overlap the retained backbone's end contributes: its last 40 bases. */
export function vectorEndOverlap(backbone: string = retainedBackbone()): string {
  return backbone.slice(-HOMOLOGY_LENGTH);
}

/** Overlap the retained backbone's start contributes: its first 40 bases. */
export function vectorStartOverlap(backbone: string = retainedBackbone()): string {
  return backbone.slice(0, HOMOLOGY_LENGTH);
}

export const BACKBONE = retainedBackbone();
export const INSERT_REGION = selectedRegion();
export const PRODUCT_RESIDUES = `${BACKBONE}${INSERT_REGION}`;
export const VECTOR_AMPLICON = BACKBONE;
export const INSERT_AMPLICON = `${vectorEndOverlap()}${INSERT_REGION}${vectorStartOverlap()}`;
export const PRODUCT_NAME = `Gibson Assembly of ${VECTOR_NAME} + ${INSERT_NAME}`;

/* ------------------------------------------------------------------------- *
 * Primer oracle
 * ------------------------------------------------------------------------- */

export interface OraclePrimer {
  /** The whole 5'->3' primer. */
  readonly sequence: string;
  /** 0-based start of the annealing region on the top strand of the source. */
  readonly bindingStart: number;
  /** Annealing length in bases. */
  readonly bindingLength: number;
  /** Extra 5' bases not present in the template. */
  readonly tail: string;
}

/**
 * Vector inverse-PCR pair on the original circle. The annealers sit at the two
 * edges of the removed range and the pair carries no synthetic tails; the
 * science chooses the annealing length from its Tm target, so it is a
 * parameter here rather than a constant.
 */
export function oracleVectorForward(bindingLength: number): OraclePrimer {
  const binding = VECTOR_RESIDUES.slice(REMOVED_SPAN.end, REMOVED_SPAN.end + bindingLength);
  return {
    sequence: binding,
    bindingStart: REMOVED_SPAN.end,
    bindingLength,
    tail: "",
  };
}

export function oracleVectorReverse(bindingLength: number): OraclePrimer {
  const binding = reverseComplement(
    VECTOR_RESIDUES.slice(REMOVED_SPAN.start - bindingLength, REMOVED_SPAN.start),
  );
  return {
    sequence: binding,
    bindingStart: REMOVED_SPAN.start - bindingLength,
    bindingLength,
    tail: "",
  };
}

/** Insert pair: a vector end tail plus an annealer at each region edge. */
export function oracleInsertForward(bindingLength: number): OraclePrimer {
  const binding = INSERT_RESIDUES.slice(SELECTED_SPAN.start, SELECTED_SPAN.start + bindingLength);
  const tail = vectorEndOverlap();
  return {
    sequence: `${tail}${binding}`,
    bindingStart: SELECTED_SPAN.start,
    bindingLength,
    tail,
  };
}

export function oracleInsertReverse(bindingLength: number): OraclePrimer {
  const binding = reverseComplement(
    INSERT_RESIDUES.slice(SELECTED_SPAN.end - bindingLength, SELECTED_SPAN.end),
  );
  const tail = reverseComplement(vectorStartOverlap());
  return {
    sequence: `${tail}${binding}`,
    bindingStart: SELECTED_SPAN.end - bindingLength,
    bindingLength,
    tail,
  };
}

/**
 * Amplify a circular template between two annealers, using only the template's
 * own residues: start at the forward binding and walk forward (wrapping once)
 * through the reverse binding's last base.
 */
export function amplifyCircular(
  template: string,
  forward: OraclePrimer,
  reverse: OraclePrimer,
): string {
  const size = template.length;
  const sites = (kmer: string): readonly number[] => {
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
  const forwardStarts = sites(forward.sequence);
  const reverseStarts = sites(reverseComplement(reverse.sequence));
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

/** The insert amplicon: end tail + kept region + start tail, independent of Tm. */
export function oracleInsertAmplicon(bindingLength: number): string {
  const forward = oracleInsertForward(bindingLength);
  const reverse = oracleInsertReverse(bindingLength);
  const start = INSERT_RESIDUES.indexOf(forward.sequence.slice(forward.tail.length));
  const reverseTop = reverseComplement(reverse.sequence.slice(reverse.tail.length));
  const end = INSERT_RESIDUES.indexOf(reverseTop);
  if (start < 0 || end < 0) throw new Error("insert primers do not bind the source");
  return `${forward.tail}${INSERT_RESIDUES.slice(start, end + reverseTop.length)}${reverseComplement(
    reverse.tail,
  )}`;
}

/* ------------------------------------------------------------------------- *
 * Product spans and junctions
 * ------------------------------------------------------------------------- */

type Span = { readonly start: number; readonly end: number };

/** 0-based half-open intersection of a source span with the kept arcs. */
function keptPieces(span: Span): readonly Span[] {
  return [
    { start: span.start, end: Math.min(span.end, REMOVED_SPAN.start) },
    { start: Math.max(span.start, REMOVED_SPAN.end), end: span.end },
  ].filter((piece) => piece.start < piece.end);
}

/**
 * A vector feature's product location. The product begins at the removed
 * range's end, so V[1500..] lands at 0 and V[0..900] lands at 1500.
 */
export function vectorProductSpans(featureSpan: Span): readonly Span[] {
  return keptPieces(featureSpan).map((piece) =>
    piece.start >= REMOVED_SPAN.end
      ? { start: piece.start - REMOVED_SPAN.end, end: piece.end - REMOVED_SPAN.end }
      : {
          start: VECTOR_LENGTH - REMOVED_SPAN.end + piece.start,
          end: VECTOR_LENGTH - REMOVED_SPAN.end + piece.end,
        },
  );
}

/** An insert feature's product location, offset by the retained backbone. */
export function insertProductSpans(featureSpan: Span): readonly Span[] {
  const start = Math.max(featureSpan.start, SELECTED_SPAN.start);
  const end = Math.min(featureSpan.end, SELECTED_SPAN.end);
  if (start >= end) return [];
  return [
    {
      start: RETAINED_LENGTH + start - SELECTED_SPAN.start,
      end: RETAINED_LENGTH + end - SELECTED_SPAN.start,
    },
  ];
}

/** The single product span a fixture feature must have, or a named failure. */
export function vectorProductSpan(featureSpan: Span): Span {
  const spans = vectorProductSpans(featureSpan);
  if (spans.length !== 1) throw new Error(`expected one vector product span, got ${spans.length}`);
  return spans[0]!;
}

export function insertProductSpan(featureSpan: Span): Span {
  const spans = insertProductSpans(featureSpan);
  if (spans.length !== 1) throw new Error(`expected one insert product span, got ${spans.length}`);
  return spans[0]!;
}

export interface OracleJunction {
  /** 0-based product position of the fusion point. */
  readonly position: number;
  readonly overlap: number;
  readonly left: "vector" | "insert";
  readonly right: "vector" | "insert";
}

/** The insert opens at +2,400; the circle closes at +0. */
export const ORACLE_JUNCTIONS: readonly OracleJunction[] = [
  { position: RETAINED_LENGTH, overlap: HOMOLOGY_LENGTH, left: "vector", right: "insert" },
  { position: 0, overlap: HOMOLOGY_LENGTH, left: "insert", right: "vector" },
];

/** The Features table prints 0-based half-open spans with an en dash. */
export function spanText(span: Span): string {
  return `${String(span.start)}\u2013${String(span.end)}`;
}

/** The UI groups thousands in lengths. */
export function grouped(value: number): string {
  return value.toLocaleString("en-US");
}

/* ------------------------------------------------------------------------- *
 * Fixture self-checks
 * ------------------------------------------------------------------------- */

/** The expected amplicon text the fragment row prints. */
export const AMPLICON_SOURCE_TEXT = `${String(SELECTED_SPAN.start + 1)}..${String(
  SELECTED_SPAN.end,
)}`;

/** Molecule lengths and the replaced/kept range arithmetic. */
function moleculeConflicts(): readonly string[] {
  return [...lengthConflicts(), ...rangeConflicts()];
}

/** The declared molecule lengths must match the generated residues. */
function lengthConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (VECTOR_RESIDUES.length !== VECTOR_LENGTH) {
    conflicts.push(`the vector is ${String(VECTOR_RESIDUES.length)} bp`);
  }
  if (INSERT_RESIDUES.length !== INSERT_LENGTH) {
    conflicts.push(`the insert is ${String(INSERT_RESIDUES.length)} bp`);
  }
  if (retainedBackbone().length !== RETAINED_LENGTH) {
    conflicts.push("the backbone is not 2,400 bp");
  }
  if (removedRegion().length !== REMOVED_LENGTH) {
    conflicts.push("the replaced region is not 600 bp");
  }
  return conflicts;
}

/** The replaced range is interior and the retained/selected arithmetic holds. */
function rangeConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (REMOVED_SPAN.start <= 0 || REMOVED_SPAN.end >= VECTOR_LENGTH) {
    conflicts.push("the removed range touches the origin or the circle's end");
  }
  if (REMOVED_LENGTH !== 600 || RETAINED_LENGTH !== 2400) {
    conflicts.push("the removed/retained arithmetic is not 600/2,400");
  }
  if (SELECTED_LENGTH !== 800 || PRODUCT_LENGTH !== 3200) {
    conflicts.push("the selected region/product arithmetic is not 800/3,200");
  }
  return conflicts;
}

/** Both PCR pairs must reconstruct exactly the independent amplicons. */
function amplificationConflicts(): readonly string[] {
  const conflicts: string[] = [];
  // The inverse-PCR pair reproduces the retained backbone byte for byte at any
  // plausible annealing length.
  for (const bindingLength of [18, 20, 22, 25]) {
    const forward = oracleVectorForward(bindingLength);
    const reverse = oracleVectorReverse(bindingLength);
    const amplicon = amplifyCircular(VECTOR_RESIDUES, forward, reverse);
    if (amplicon !== BACKBONE) {
      conflicts.push(`the vector amplicon at ${String(bindingLength)} bp is not the backbone`);
    }
  }
  // The insert amplicon is the two vector ends around the kept region.
  for (const bindingLength of [18, 20, 22, 25]) {
    if (oracleInsertAmplicon(bindingLength) !== INSERT_AMPLICON) {
      conflicts.push(`the insert amplicon at ${String(bindingLength)} bp is not end+region+start`);
    }
  }
  return conflicts;
}

/** The product must be the backbone followed by the region, with 40 bp arms. */
function productConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (PRODUCT_RESIDUES.length !== PRODUCT_LENGTH) {
    conflicts.push(`the product is ${String(PRODUCT_RESIDUES.length)} bp`);
  }
  if (!PRODUCT_RESIDUES.startsWith(BACKBONE) || !PRODUCT_RESIDUES.endsWith(INSERT_REGION)) {
    conflicts.push("the product is not the backbone followed by the selected region");
  }
  if (PRODUCT_RESIDUES.slice(0, HOMOLOGY_LENGTH) !== vectorStartOverlap()) {
    conflicts.push("the product does not start with the vector's start arm");
  }
  if (
    PRODUCT_RESIDUES.slice(RETAINED_LENGTH - HOMOLOGY_LENGTH, RETAINED_LENGTH) !==
    vectorEndOverlap()
  ) {
    conflicts.push("the product does not carry the vector's end arm before the insert");
  }
  return conflicts;
}

/** Both terminal arms must be unique in the vector and absent from the insert. */
function terminalArmConflicts(): readonly string[] {
  const conflicts: string[] = [];
  for (const [label, arm] of [
    ["start", vectorStartOverlap()],
    ["end", vectorEndOverlap()],
  ] as const) {
    if (occurrences(VECTOR_RESIDUES, arm) !== 1) {
      conflicts.push(`the vector ${label} arm is not unique in the vector`);
    }
    if (occurrences(INSERT_RESIDUES, arm) !== 0) {
      conflicts.push(`the vector ${label} arm occurs in the insert`);
    }
  }
  if (vectorStartOverlap() === vectorEndOverlap()) {
    conflicts.push("the vector's two overlap arms are identical");
  }
  return conflicts;
}

/** Every annotation must land at its clipped, exact or excluded shape. */
function annotationConflicts(): readonly string[] {
  const conflicts: string[] = [];
  if (vectorProductSpans(VEC_DROPPED_SPAN).length !== 0) {
    conflicts.push("VEC_DROPPED was not wholly inside the removed range");
  }
  if (vectorProductSpan(VEC_EDGE_SPAN).start !== 2349) {
    conflicts.push("VEC_EDGE does not survive as 2349..2400");
  }
  if (vectorProductSpan(VEC_TAIL_SPAN).start !== 1600) {
    conflicts.push("VEC_TAIL is not at 1600..1700");
  }
  if (vectorProductSpan(VEC_MID_SPAN).start !== 500) {
    conflicts.push("VEC_MID is not at 500..600");
  }
  if (insertProductSpans(INS_OUTSIDE_SPAN).length !== 0) {
    conflicts.push("INS_OUTSIDE was not wholly outside the kept region");
  }
  if (insertProductSpan(INS_EDGE_SPAN).start !== RETAINED_LENGTH) {
    conflicts.push("INS_EDGE does not survive at the insert junction");
  }
  if (insertProductSpan(INS_SELECTED_SPAN).end !== PRODUCT_LENGTH) {
    conflicts.push("INS_SELECTED does not cover the kept region");
  }
  if (insertProductSpan(INS_INSIDE_SPAN).start !== 2700) {
    conflicts.push("INS_INSIDE is not at 2700..3000");
  }
  return conflicts;
}

/** Plain assertions that the fixture cannot assemble some other way. */
export function fixtureConflicts(): readonly string[] {
  return [
    ...moleculeConflicts(),
    ...amplificationConflicts(),
    ...productConflicts(),
    ...terminalArmConflicts(),
    ...annotationConflicts(),
  ];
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
  const featureLines = features.flatMap((entry) => [
    `     ${entry.type.padEnd(16)}${String(entry.start)}..${String(entry.end)}`,
    `                     /label="${entry.label}"`,
  ]);
  return [
    `LOCUS       ${name.slice(0, 16).padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 21-NOV-2026`,
    "DEFINITION  Synthetic arbitrary-replacement fixture (not a real plasmid).",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

export interface ArbitraryFixtures {
  readonly vector: string;
  readonly insert: string;
}

/** Write the circular vector and the linear insert source. */
export function writeArbitraryFixtures(root: string): ArbitraryFixtures {
  const directory = path.join(root, "fixtures");
  mkdirSync(directory, { recursive: true });
  const write = (
    file: string,
    name: string,
    topology: "linear" | "circular",
    residues: string,
    features: readonly SyntheticFeature[],
  ): string => {
    const target = path.join(directory, file);
    writeFileSync(target, genbank(name, topology, residues, features), "utf8");
    return target;
  };
  return {
    vector: write(
      "gar2-vector-arbitrary.gb",
      VECTOR_NAME,
      "circular",
      VECTOR_RESIDUES,
      VECTOR_FEATURES,
    ),
    insert: write(
      "gar2-insert-arbitrary.gb",
      INSERT_NAME,
      "linear",
      INSERT_RESIDUES,
      INSERT_FEATURES,
    ),
  };
}
