/**
 * Lane D wave-1 synthetic Gibson fixtures. SYNTHETIC, not a private plasmid.
 *
 * Every literal below was generated once with a private deterministic xorshift
 * generator (no production module) and pasted here. Nothing in this file calls
 * a science or renderer function: the expected molecules are built by slicing
 * and concatenating these literals, by hand arithmetic documented in the
 * companion oracle tests.
 *
 *   A = C15 + 570 bp middle + S15                             600 bp
 *   B = S15 + 150 bp middle + C15                             180 bp
 *   circle = A + B[15..165] = C15 + middleA + S15 + middleB   750 bp
 *
 * C15 and S15 each occur exactly once, at the intended terminal positions; no
 * 16-base accidental terminal match exists at either junction.
 */
export const C15 = "TCGATTTCGTCAATA";
export const S15 = "AATAAGAGTTGTAAC";
export const VECTOR_MIDDLE =
  "CTGCTCGAATTTCCAGCCGTATACGCATAGTTCCAACTTTAGTACCATTTCCTTTGCGAGGGGGAGACGTGGGTAGCCAAACAAGCTTAGGCTTTCTAGCATGTGACACTACTACTAAGACTCAGGGGGAGGACCAGGTACAAGTCAGTGAGGTGCGACGCCTCACTCTATTTCTCCGCCTCTCGCGGAGAGAGCTGACATCGCCACGTGTTGTGGGGAAACATAGACTCCGTCACCAAGCCTCGAGCGACGGAACTCGAATAGAGTTGGAAGGACGCGCTCTACCTTCGACACCCTAGAGTGGTTACTGCGCCCGCTAGTCATCTCACAGTAAGGCCCGCAAAACTCTTAACGCGCTCCCCCATGTATTTACTCGTTGTCTGCACCGCATGGGAGTGCGCTAAGAATACAGCGAATGGCCTATTGCGGGCTTGTGGCGCACTTGTCCTAAAACGGTTTGAACTCCGTTATTTCAAATCATGCAAATGCACACCGGCTCCCACCAAGGTGTCGGGGAAAACAACAAGTATCTAGTCACTCGGCTAGGATATACACGTCACTAGCCGTCCA"; // pragma: allowlist secret
export const INSERT_MIDDLE =
  "AAGCGAACGCTATTATAACAAGTGTGTTCTTGCCTGCTCTTTGTGATGGATGACACTTATTCGGGATTGAGATTTAATATTCGGTAATACCGCTGTGAATAGTTCGGTCCATGATCTGCACCTTGTGGTGCGGCACAATAGAGCAGATAC";

export const VECTOR_RESIDUES = `${C15}${VECTOR_MIDDLE}${S15}`;
export const INSERT_RESIDUES = `${S15}${INSERT_MIDDLE}${C15}`;

/** The one circular product: B contributes only its middle after the two joins. */
export const PRODUCT_RESIDUES = `${VECTOR_RESIDUES}${INSERT_RESIDUES.slice(15, -15)}`;

/** Preparations that share only 15 bp: the same two tails sum to 30 on paper. */
export const SHORT_JUNCTION_VECTOR = `${C15}${VECTOR_MIDDLE}${S15}`;
export const SHORT_JUNCTION_INSERT = `${S15}${INSERT_MIDDLE}${C15}`;

/**
 * Junction fixture: the prepared ends share the 30 bp H = P15 + Q15. The
 * closure join is K20, so a 20 bp assembly minimum is achievable on both
 * joins. A single designed tail is Q15 (15 bp), so a 20 bp per-tail criterion
 * would wrongly call the H join invalid even though 30 bp really exists.
 */
export const JUNCTION_LEFT = "GACCGCCGGCATGTC";
export const JUNCTION_RIGHT = "AGGCACCAGGGTACA";
export const CLOSURE_HOMOLOGY = "CCCGTTGAACCCGGTCCCAG";
export const JUNCTION_HOMOLOGY = `${JUNCTION_LEFT}${JUNCTION_RIGHT}`;
export const LONG_JUNCTION_VECTOR_MIDDLE =
  "GATGAACCGGACGCTTGTAACGAGCGTATCGTCTACGCCTTCGACCGGATTATCATCCCGGACCTCCCAGAGCGGCGGTCGCTGCATAGGTTCAAAGCGTGTGATTATGACTGGCGGAAGTTCCCTAAGCAGTGTTTGTCTCGCTTTTCGAGACAATATTAAAGAACCGG";
export const LONG_JUNCTION_INSERT_MIDDLE =
  "CCTATGTGCGTTCACCTCGGCTGTTTCTAAAGTGGAGTAGCTTACGGACCATCCGTAGCTGTAGATCGGCGAGTTAAGTAATTGGGTCTCTTTAGAAGAAACCGGTCGCTCCTCTGGACG"; // pragma: allowlist secret

export const LONG_JUNCTION_VECTOR = `${CLOSURE_HOMOLOGY}${LONG_JUNCTION_VECTOR_MIDDLE}${JUNCTION_HOMOLOGY}`;
export const LONG_JUNCTION_INSERT = `${JUNCTION_HOMOLOGY}${LONG_JUNCTION_INSERT_MIDDLE}${CLOSURE_HOMOLOGY}`;
export const LONG_JUNCTION_PRODUCT = `${LONG_JUNCTION_VECTOR}${LONG_JUNCTION_INSERT.slice(30, -20)}`;

/** Two 15 bp tails on paper, but the prepared ends share only the right 15 bp. */
export const SHORT_MATCH_VECTOR = `${CLOSURE_HOMOLOGY}${LONG_JUNCTION_VECTOR_MIDDLE}${JUNCTION_RIGHT}`;
export const SHORT_MATCH_INSERT = `${JUNCTION_RIGHT}${LONG_JUNCTION_INSERT_MIDDLE}${CLOSURE_HOMOLOGY}`;

/**
 * Fixed-length shortfall fixture: the upstream neighbour has only 25 bp, so a
 * requested 40 bp arm cannot be copied in full. LONG1/LONG2 are long templates
 * for the linear free-end case, where neither terminal primer requests a tail.
 */
export const SHORT_NEIGHBOUR = "TTACTGGCACTTAGAACGTCCTTGA";
export const LONG_TEMPLATE_1 =
  "AGTTAGAAAGGGTTTTAAGCACCCGAGACATGAACTCGAGAACATGTACAGAATGCTGTTTAGGGCACCAAGCCCACTCCAGTGACCTACGCTCCGCGGTAGAAAAGCCAAGGTAGAACTCTGATCCTGTGGATAAGCACCCTGGACGTAAATGCCCCGGGTGTTACTTTATAAGCCGAGACACATAAAAGGGTTGGCTA"; // pragma: allowlist secret
export const LONG_TEMPLATE_2 =
  "AGGCAGATGTGCTCGAACTGTGAGACACACATATCATTAAGGGAGTTGACCTAGCAGCACTGTCGGGCACACAAACATAAGATCCAGAACCGATCGCATCGGTATGACCTTTATGTCGAGTTTAAAAACCACATTGCCTGGACTAGGGCCAACGCTGACATTTTCCTAAAGGGCGTATACGAGTTACCTGGGCTAGCCAT"; // pragma: allowlist secret

function occurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    if (haystack.slice(i, i + needle.length) === needle) count += 1;
  }
  return count;
}

/** Independent geometry guard: re-slice the literals and name any conflict. */
export function fixtureConflicts(): readonly string[] {
  const conflicts: string[] = [];
  const check = (condition: boolean, message: string): void => {
    if (!condition) conflicts.push(message);
  };
  check(C15.length === 15 && S15.length === 15, "homology length");
  check(VECTOR_RESIDUES.length === 600, "vector length");
  check(INSERT_RESIDUES.length === 180, "insert length");
  check(PRODUCT_RESIDUES.length === 750, "product length");
  check(VECTOR_RESIDUES.slice(-15) === INSERT_RESIDUES.slice(0, 15), "S15 junction");
  check(INSERT_RESIDUES.slice(-15) === VECTOR_RESIDUES.slice(0, 15), "C15 closure");
  check(PRODUCT_RESIDUES.startsWith(C15), "product start");
  check(PRODUCT_RESIDUES.endsWith(INSERT_MIDDLE), "product end");
  check(occurrences(VECTOR_MIDDLE + INSERT_MIDDLE, C15) === 0, "C15 unique");
  check(occurrences(VECTOR_MIDDLE + INSERT_MIDDLE, S15) === 0, "S15 unique");
  check(JUNCTION_HOMOLOGY.length === 30, "junction length");
  check(CLOSURE_HOMOLOGY.length === 20, "closure length");
  check(LONG_JUNCTION_VECTOR.slice(-30) === LONG_JUNCTION_INSERT.slice(0, 30), "long junction");
  check(LONG_JUNCTION_VECTOR.slice(-21) !== LONG_JUNCTION_INSERT.slice(0, 21), "junction is 30");
  check(LONG_JUNCTION_VECTOR.slice(0, 20) === LONG_JUNCTION_INSERT.slice(-20), "long closure");
  check(LONG_JUNCTION_VECTOR.slice(0, 21) !== LONG_JUNCTION_INSERT.slice(-21), "closure is 20");
  check(
    occurrences(LONG_JUNCTION_VECTOR_MIDDLE + LONG_JUNCTION_INSERT_MIDDLE, CLOSURE_HOMOLOGY) === 0,
    "closure unique",
  );
  check(LONG_JUNCTION_PRODUCT.length === 340, "long product length");
  check(SHORT_MATCH_VECTOR.slice(-15) === SHORT_MATCH_INSERT.slice(0, 15), "short junction");
  check(SHORT_MATCH_VECTOR.slice(-16) !== SHORT_MATCH_INSERT.slice(0, 16), "short junction is 15");
  check(SHORT_NEIGHBOUR.length === 25, "short neighbour length");
  return conflicts;
}
