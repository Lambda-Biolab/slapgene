/**
 * VR04 realistic annotated Golden Gate fixture.
 *
 * Synthetic, deterministic sequences built around the hand-computed BsaI
 * geometry the Golden Gate science contract uses, scaled to a sequencing-sized
 * vector and insert with stable annotations. The filler contains no BsaI site,
 * so the only two recognition sites in each molecule are the explicit ones
 * placed below.
 */
import type { Feature } from "@slapgene/core";

const FILL_MOTIF = "ACGTTGCACGTAGCTAGCTGATCGATCGATCGATCG";

function fill(length: number): string {
  let sequence = "";
  while (sequence.length < length) sequence += FILL_MOTIF;
  return sequence.slice(0, length);
}

/** A feature with one contiguous segment, in the core document shape. */
function feature(id: string, name: string, start: number, end: number, type = "CDS"): Feature {
  return {
    id,
    name,
    type,
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

/**
 * 2,400 bp circular vector. Its reverse BsaI site starts at 20 (top-strand
 * cut 15, overhang AAGC) and its forward site starts at 820 (cut 827, overhang
 * TTGC). The guide's replacement interval is therefore 20..820 (800 bp); the
 * cut-delimited retained backbone is 827..15 (1,588 bp) and the excluded arc is
 * 15..827 (812 bp).
 */
export const VR04_GG_VECTOR_NAME = "pVR04_GG_vector";
// Prefix 20 bp; positions 15..18 are AAGC, so the reverse cut's 5' overhang is AAGC.
const VECTOR_PREFIX = `${fill(15)}AAGCT`;
const VECTOR_REVERSE_SITE = "GAGACC"; // reverse-complement BsaI site at 20..25
const VECTOR_STUFFER = fill(794); // fills 26..819
const VECTOR_FORWARD_SITE = "GGTCTC"; // forward BsaI site at 820..825
// Spacer at 826, cut-827 overhang TTGC at 827..830, then 1,569 bp suffix.
const VECTOR_SUFFIX = `TTTGC${fill(1569)}`;

export const VR04_GG_VECTOR = `${VECTOR_PREFIX}${VECTOR_REVERSE_SITE}${VECTOR_STUFFER}${VECTOR_FORWARD_SITE}${VECTOR_SUFFIX}`;

export const VR04_GG_VECTOR_FEATURES: readonly Feature[] = [
  feature("vr04-stuffer", "Stuffer cassette", 40, 760, "misc_feature"),
  feature("vr04-backbone", "Backbone marker", 1100, 1450, "CDS"),
];

/**
 * 464 bp linear insert. Forward BsaI site at 12 (cut 19, overhang AAGC) and
 * reverse site at 444 (cut 439, top-strand slice TTGC). The kept piece is
 * 19..439 (420 bp); the discarded flanks are 0..19 and 439..464.
 */
export const VR04_GG_INSERT_NAME = "pVR04_GG_insert";
const INSERT_PREFIX = fill(12);
const INSERT_FORWARD_SITE = "GGTCTC"; // 12..17
const INSERT_SPACER = "T"; // 18
const INSERT_LEFT_OVERHANG = "AAGC"; // 19..22
const INSERT_PIECE_BODY = fill(416); // 23..438
const INSERT_RIGHT_SLICE = "TTGC"; // 439..442
const INSERT_RIGHT_SPACER = "A"; // 443
const INSERT_REVERSE_SITE = "GAGACC"; // 444..449
const INSERT_SUFFIX = fill(14); // 450..463

export const VR04_GG_INSERT = `${INSERT_PREFIX}${INSERT_FORWARD_SITE}${INSERT_SPACER}${INSERT_LEFT_OVERHANG}${INSERT_PIECE_BODY}${INSERT_RIGHT_SLICE}${INSERT_RIGHT_SPACER}${INSERT_REVERSE_SITE}${INSERT_SUFFIX}`;

export const VR04_GG_INSERT_FEATURES: readonly Feature[] = [
  feature("vr04-reporter", "Reporter CDS", 60, 360, "CDS"),
  feature("vr04-tag", "C-terminal tag", 360, 420, "misc_feature"),
];

/** The independently written expected facts for the fixture above. */
export const VR04_GG_EXPECTED = Object.freeze({
  vectorLength: 2400,
  insertLength: 464,
  vectorSites: [
    { position: 20, strand: -1 as const, cut: 15 },
    { position: 820, strand: 1 as const, cut: 827 },
  ],
  vectorRegion: { start: 20, end: 820, length: 800 },
  vectorRetained: { start: 827, end: 2415, length: 1588 },
  vectorExcluded: { start: 15, end: 827, length: 812 },
  vectorRegionText: "Region to replace BsaI (21)—BsaI (821) · 800 bp",
  insertPiece: { pieceStart: 19, pieceEnd: 439, pieceLength: 420 },
  insertOverhangs: { left: "AAGC", right: "TTGC" },
  insertExcluded: [
    { start: 0, end: 19 },
    { start: 439, end: 464 },
  ],
  productLength: 2008,
  productJunctions: [
    { position: 0, overhang: "TTGC" },
    { position: 1588, overhang: "AAGC" },
  ],
  creationLabel:
    "GOLDEN GATE ASSEMBLY: Replace BsaI (21)—BsaI (821), Insert BsaI (20)—BsaI (439) · 2008 bp",
} as const);

/** Independent product construction: vector arc 827→15 then insert piece 19→439. */
export const VR04_GG_EXPECTED_PRODUCT = `${VR04_GG_VECTOR.slice(827)}${VR04_GG_VECTOR.slice(
  0,
  15,
)}${VR04_GG_INSERT.slice(19, 439)}`;
