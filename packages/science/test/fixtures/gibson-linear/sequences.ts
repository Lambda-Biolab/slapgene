/**
 * Fixtures for the linear Gibson acceptance tests.
 *
 * Every positive case is a molecule whose junction is a literal 20 bp homology
 * block shared by a suffix and the next fragment's prefix, so the expected
 * product can be derived with plain concatenation and slicing. The palindromic
 * pair is the one fixture that admits both topologies: its terminal regions are
 * the same period-4 string, so it closes a circle at the 20 bp overlap and also
 * forms a whole-fragment linear path at the 24 bp overlap.
 *
 * The design fixtures are three ordered, non-overlapping parts. The designer
 * copies each junction's 25 bp arm from the neighbour, so the expected tails are
 * the previous part's last 25 bases and the reverse complement of the next
 * part's first 25 bases. Binding regions are pinned in the test from the parts
 * themselves.
 */
import { syntheticDna } from "../gibson-prep/synthetic.js";

/** 20 bp homology shared by `DIRECT_LEFT`'s suffix and `DIRECT_RIGHT`'s prefix. */
export const JUNCTION_A = "TTGGCCAATTGGCCGTAACC";
/** A second 20 bp homology for the multi-junction chain. */
export const JUNCTION_B = "AACCGGTTAACCAAGGCCTT";
/** A third 20 bp homology that closes the ring fixture. */
export const JUNCTION_C = "GCTTAGCGATCCGTAAGGCA";

/** Two direct linear fragments with one internal junction. */
export const DIRECT_LEFT = `AAAACCCC${JUNCTION_A}`;
export const DIRECT_RIGHT = `${JUNCTION_A}GGGGTTTT`;
export const DIRECT_PRODUCT = `AAAACCCC${JUNCTION_A}GGGGTTTT`;

/** Three ordered direct linear fragments with two internal junctions. */
export const CHAIN_LEFT = `CCCCGGGG${JUNCTION_A}`;
export const CHAIN_MIDDLE = `${JUNCTION_A}AAAATTTT${JUNCTION_B}`;
export const CHAIN_RIGHT = `${JUNCTION_B}TTTTCCCC`;
export const CHAIN_PRODUCT = `CCCCGGGG${JUNCTION_A}AAAATTTT${JUNCTION_B}TTTTCCCC`;

/** A three-fragment ring: every linear order is a rotation of the circle. */
export const RING_LEFT = `${JUNCTION_A}AAAA${JUNCTION_B}`;
export const RING_MIDDLE = `${JUNCTION_B}TTTT${JUNCTION_C}`;
export const RING_RIGHT = `${JUNCTION_C}GGGG${JUNCTION_A}`;
export const RING_PRODUCT = `${JUNCTION_A}AAAA${JUNCTION_B}TTTT${JUNCTION_C}GGGG`;

/** 24 bp, self reverse-complementary: a circle at 20 bp and a linear path at 24 bp. */
export const PALINDROMIC = "GATC".repeat(6);

/** The two fragments whose only homology is at their 5' ends: no head-to-tail join. */
export const SAME_END_LEFT = `${JUNCTION_A}AAAACCCC`;
export const SAME_END_RIGHT = `${JUNCTION_A}GGGGTTTT`;

/** A 19 bp version of `JUNCTION_A`, one base below the legacy default overlap. */
export const SHORT_JUNCTION = JUNCTION_A.slice(1);
export const SHORT_LEFT = `AAAACCCC${SHORT_JUNCTION}`;
export const SHORT_RIGHT = `${SHORT_JUNCTION}GGGGTTTT`;

/** Three ordered design parts; the designer copies 25 bp arms between them. */
export const DESIGN_VECTOR =
  "ATGCAACCGTTAGGCACTAGCATCGGAACCTTGAGCTACGGTACCAATTGCCGAGTCATTCAGGAACGTTACCGATACTTGCAAGGTCATTGACC" + // pragma: allowlist secret (DNA fixture, entropy heuristic)
  "GATTGCAGTCACCGGTTAGCACGATCCGTTA"; // pragma: allowlist secret (DNA fixture, entropy heuristic)
export const DESIGN_INSERT =
  "GCTAGCATGGATCCAGTAACGGTACCGATTGCAGCTGTACCGGTACTTAGGCACATCGGATCCGTTACAGGTCAC";
export const DESIGN_THIRD =
  "TGACCTAGGCTTACCGATTCGAGGTCAACCTTGGCATACGTTAGCCGATCGTTAACGGCTAGGCATTACCGTACGATCGTTACCAGGTCA";

/** The 25 bp arms the linear designer copies between the three design parts. */
export const VECTOR_ARM = DESIGN_VECTOR.slice(-25);
export const INSERT_ARM = DESIGN_INSERT.slice(-25);
/** The 5' starts whose reverse complements become the upstream reverse tails. */
export const INSERT_START = DESIGN_INSERT.slice(0, 25);
export const THIRD_START = DESIGN_THIRD.slice(0, 25);
export const VECTOR_START = DESIGN_VECTOR.slice(0, 25);

/** A deterministic 300 bp linear insert source and the [120, 240) core it prepares. */
export const PCR_SOURCE = syntheticDna(300, 0x0abc_1234);
export const PCR_REGION = { start: 120, end: 240 } as const;
export const PCR_CORE = PCR_SOURCE.slice(PCR_REGION.start, PCR_REGION.end);
