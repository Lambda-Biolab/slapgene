/**
 * Labelled synthetic TOPO fixtures.
 *
 * Each vector and insert has asymmetric flanks and a distinct body so the
 * forward and reverse products are different strings and every junction offset
 * is unambiguous. A right-end 3' overhang is on the protruding top strand, so
 * the TA vector ends in T and the TA insert ends in A; their left terminals do
 * not have to match the overhang letter, which keeps the declared-end check
 * from being mistaken for terminal-letter inference. The directional insert
 * already carries its 5' CACC extension in its residues, and none of the
 * sequences contains an accidental CACC, GGTG or GTGG motif.
 */

/** Independent reverse complement used only to derive expected strings. */
export function revcomp(residues: string): string {
  const complement: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  let result = "";
  for (let index = residues.length - 1; index >= 0; index -= 1) {
    const base = residues[index] ?? "";
    result += complement[base] ?? base;
  }
  return result;
}

export const TA_VECTOR_END = { kind: "3'", sequence: "T" } as const;
export const TA_INSERT_END = { kind: "3'", sequence: "A" } as const;
export const BLUNT_END = { kind: "blunt", sequence: "" } as const;
export const CACC_END = { kind: "5'", sequence: "CACC" } as const;
export const VECTOR_OVERHANG_END = { kind: "5'", sequence: "GGTG" } as const;

export const VECTOR_TA = "GCTAAGCCGTATCGATCGTAGCGTTAACCGGATCCGTAT";
export const INSERT_TA = "GCCTTAGGCAATGCGTACAGTTGCCATGCTAA";
export const TA_FORWARD_PRODUCT = `${VECTOR_TA}${INSERT_TA}`;
export const TA_REVERSE_PRODUCT = `${VECTOR_TA}${revcomp(INSERT_TA.slice(0, -1))}A`;

export const VECTOR_BLUNT = "AACCGGTTACGATCGTGCTAGCTAACGTTCGGA";
export const INSERT_BLUNT = "TTGGCATCCGTAGCTTACGGAACCTGATCGT";
export const BLUNT_FORWARD_PRODUCT = `${VECTOR_BLUNT}${INSERT_BLUNT}`;
export const BLUNT_REVERSE_PRODUCT = `${VECTOR_BLUNT}${revcomp(INSERT_BLUNT)}`;

export const VECTOR_DIRECTIONAL = "TGCAGGTACCTTGACCGTAAGTCCGATACGTTAGCG";
export const DIRECTIONAL_INSERT_PAYLOAD = "ATGCCGTAACGTTCAGGCATCGATGGCATAC";
export const INSERT_DIRECTIONAL = `CACC${DIRECTIONAL_INSERT_PAYLOAD}`;
export const DIRECTIONAL_PRODUCT = `${VECTOR_DIRECTIONAL}${INSERT_DIRECTIONAL}`;
