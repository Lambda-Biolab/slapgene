/**
 * Deterministic 7,235 bp Gibson fixture for the remediation QA lane.
 *
 * The molecule is built in memory by this module and written to the test's own
 * temp directory as GenBank; no DNA literal is committed and no app helper is
 * imported, so every expectation below is derived from the same raw residues
 * the renderer receives, independently of the planning code under test.
 *
 * Coordinates:
 * - residues are 0-based indices internally, and 1-based inclusive in the UI;
 * - `RANGE_START_ONE_BASED`..`RANGE_END_ONE_BASED` is the reported 589 bp region;
 * - `ECORI_CUT` is the top-strand nick the UI labels `EcoRI (2846)`;
 * - the sequence is motif-free for the shipped open enzyme catalogue except the
 *   two intended sites, so a site match cannot be an accidental 4-cutter.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const PLASMID_NAME = "GIBSON_PLASMID_7235";
export const PLASMID_LENGTH = 7235;

/** 1-based inclusive selection the mission names. */
export const RANGE_START_ONE_BASED = 2759;
export const RANGE_END_ONE_BASED = 3347;
export const RANGE_LENGTH = 589;
/** 0-based half-open core span for the same region. */
export const RANGE_START = RANGE_START_ONE_BASED - 1;
export const RANGE_END = RANGE_END_ONE_BASED;
export const RETAINED_LENGTH = PLASMID_LENGTH - RANGE_LENGTH;
/** The kept arcs of a `replace-region` plan, 0-based half-open, in source order. */
export const KEPT_ARCS = [
  { start: RANGE_END, end: PLASMID_LENGTH },
  { start: 0, end: RANGE_START },
] as const;

/** 0-based top-strand nick; the UI says 2,846. */
export const JUNCTION_A = 2845;
/** A caret inside the first feature-crossing boundary (2,759). */
export const RANGE_START_CARET = RANGE_START;
/** 0-based recognition starts of the two intended sites. */
export const ECORI_RECOGNITION = 2844;
export const BAMHI_RECOGNITION = 700;
export const BAMHI_CUT = 701;
/** A second junction context for the vector-PCR journey. */
export const JUNCTION_B = 5010;

/** The status-quo label a range gets when it is collapsed to its first cut. */
export const ECORI_CUT_LABEL = "EcoRI (2846)";

/** Feature labels and 1-based inclusive locations, all built with the file. */
export const FEATURES = [
  {
    label: "REGION_2759_3347",
    start: RANGE_START_ONE_BASED,
    end: RANGE_END_ONE_BASED,
  },
  { label: "CROSSES_2759", start: 2700, end: 2800 },
  { label: "CROSSES_3347", start: 3300, end: 3400 },
] as const;

const BASES = "ACGT";
const COMPLEMENTS: Record<string, string> = { A: "T", C: "G", G: "C", T: "A" };

/**
 * The shipped open catalogue's recognition sequences. The fixture is scrubbed of
 * all of them (both orientations, EcoRII expanded) before the two intended sites
 * are spliced in, so no accidental site can win the first-match rule.
 */
const CATALOGUE_SITES = [
  "GAATTC",
  "GGATCC",
  "AAGCTT",
  "GCGGCCGC",
  "CTCGAG",
  "GTCGAC",
  "TCTAGA",
  "CCATGG",
  "CATATG",
  "CTGCAG",
  "GGTACC",
  "GAGCTC",
  "CCCGGG",
  "GATATC",
  "GATC",
  "CCAGG",
  "CCTGG",
];

export function reverseComplement(sequence: string): string {
  return [...sequence]
    .reverse()
    .map((base) => COMPLEMENTS[base] ?? base)
    .join("");
}

const FORBIDDEN = [
  ...new Set(CATALOGUE_SITES.flatMap((site) => [site, reverseComplement(site)])),
].sort((left, right) => right.length - left.length);

/**
 * One seeded LCG with the high bits used, because the low two bits of an LCG
 * cycle with period four and would produce a `CATG` repeat. Rejection keeps the
 * sequence clear of every catalogue motif: a base that would close one of the
 * forbidden words is skipped, and at least one of the four always fits.
 */
function motifFreeResidues(length: number, seed = 0x1f123bb5): string {
  const residues: string[] = [];
  let state = seed;
  const next = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  while (residues.length < length) {
    const first = (next() >>> 16) % 4;
    let placed = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const base = BASES[(first + attempt) % 4]!;
      residues.push(base);
      const tail = residues.slice(Math.max(0, residues.length - 8)).join("");
      if (FORBIDDEN.some((motif) => tail.endsWith(motif))) {
        residues.pop();
      } else {
        placed = true;
        break;
      }
    }
    if (!placed) {
      throw new Error(`the fixture generator could not place base ${String(residues.length)}`);
    }
  }
  return residues.join("");
}

function overwrite(residues: string, at: number, motif: string): string {
  return `${residues.slice(0, at)}${motif}${residues.slice(at + motif.length)}`;
}

/**
 * The fixture molecule: 7,235 motif-free residues with EcoRI at 2,844 (cut
 * 2,845) and BamHI at 700 (cut 701; its `GATC` core is the catalogue's MboI
 * site, so both enzymes share the same nick and the fixture names both).
 */
export function plasmidResidues(): string {
  const base = motifFreeResidues(PLASMID_LENGTH);
  return overwrite(overwrite(base, BAMHI_RECOGNITION, "GGATCC"), ECORI_RECOGNITION, "GAATTC");
}

/** The rotated linear form the PCR path amplifies from one junction. */
export function rotated(residues: string, at: number): string {
  return `${residues.slice(at)}${residues.slice(0, at)}`;
}

/** The expected forward primer binds the junction-side start of the rotation. */
export function expectedForwardEdge(sequence: string, at: number): string {
  return rotated(sequence, at);
}

/** The expected reverse primer anneals to the other edge, bottom strand. */
export function expectedReverseEdge(sequence: string, at: number): string {
  const rotation = rotated(sequence, at);
  return reverseComplement(rotation);
}

/** A GenBank file whose features name the region and both crossing markers. */
export function plasmidGenbank(residues: string): string {
  const featureLines: string[] = [];
  for (const feature of FEATURES) {
    featureLines.push(
      `     misc_feature    ${String(feature.start)}..${String(feature.end)}`,
      `                     /label="${feature.label}"`,
    );
  }
  const sequenceLines: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    sequenceLines.push(`${String(index + 1).padStart(9, " ")} ${chunk.join(" ")}`);
  }
  return [
    `LOCUS       ${PLASMID_NAME}          ${String(residues.length)} bp    DNA     circular SYN 01-JAN-1980`,
    `DEFINITION  ${PLASMID_NAME}.`,
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...sequenceLines,
    "//",
    "",
  ].join("\n");
}

/** Write the fixture into `directory` and return the file path. */
export function writePlasmid(directory: string): string {
  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, `${PLASMID_NAME}.gb`);
  writeFileSync(target, plasmidGenbank(plasmidResidues()), "utf8");
  return target;
}

/**
 * Write a plain circular GenBank file under `name`. The source-port journeys
 * need a second file the picker can open, distinct from the plasmid in both
 * name and length so a swap cannot be mistaken for the original document.
 */
export function writeGenbank(directory: string, name: string, residues: string): string {
  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, `${name}.gb`);
  const sequenceLines: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    sequenceLines.push(`${String(index + 1).padStart(9, " ")} ${chunk.join(" ")}`);
  }
  const text = [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     circular SYN 01-JAN-1980`,
    `DEFINITION  ${name}.`,
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...sequenceLines,
    "//",
    "",
  ].join("\n");
  writeFileSync(target, text, "utf8");
  return target;
}

/** A 2,000 bp circular molecule no catalogue enzyme cuts. */
export const NO_SITE_VECTOR_NAME = "NO_SITE_VECTOR";
export function noSiteVectorResidues(): string {
  return motifFreeResidues(2000, 0x51ed270b);
}

/** A 600 bp circular vector with one EcoRI site (cut 301). */
export const RELAY_VECTOR_NAME = "RELAY_VECTOR";
export function relayVectorResidues(): string {
  return overwrite(motifFreeResidues(600, 0x2545f491), 300, "GAATTC");
}

/** One 180 bp linear insert for the multi-fragment relay. */
export function relayInsertResidues(index: number): string {
  return motifFreeResidues(180, 0x9e3779b9 ^ (index * 0x01000193 + 0x7f4a7c15));
}

/** A 40,000 bp circular molecule no catalogue enzyme cuts: a real workload for
 *  the in-flight design window, not a stubbed delay. */
export const BIG_VECTOR_NAME = "BIG_VECTOR_40K";
export function bigVectorResidues(): string {
  return motifFreeResidues(40000, 0x6a09e667);
}
