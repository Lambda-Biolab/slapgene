/**
 * Labelled synthetic fixtures for the Gibson PCR planning tests.
 *
 * The user's real experiment is the vector `pIDMv5K-J23100-aeBlue-B1006.dna`
 * (circular, 2,445 bp, replace 89-796, retain 1,737 bp) and the insert
 * `CAGA12-Luc2 reporter construct.dna` (linear, 2,151 bp, select `luc2`).
 * Those files are not in this checkout, so the tests use molecules of exactly
 * those lengths and topology built from a documented linear congruential
 * generator. The generator is deterministic: the same seed always yields the
 * same sequence, and the tests derive every expectation with plain slicing and
 * reverse complements instead of calling the planner under test.
 */

/** One deterministic A/C/G/T sequence of `length` bases (LCG, Numerical Recipes). */
export function syntheticDna(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    residues += "ACGT".charAt((state >>> 16) & 3);
  }
  return residues;
}

/** 2,445 bp circular vector, the user's vector's shape. */
export const SYNTHETIC_VECTOR = syntheticDna(2445, 0x5eed_0001);

/** 1-based 89-796 in the user's experiment, as the 0-based half-open [88, 796). */
export const SYNTHETIC_VECTOR_REMOVED = { start: 88, end: 796 } as const;

/** 2,151 bp linear insert, the user's insert's shape. */
export const SYNTHETIC_INSERT = syntheticDna(2151, 0xbeef_0002);

/** A `luc2`-sized region inside the insert, in source coordinates. */
export const SYNTHETIC_INSERT_REGION = { start: 300, end: 1950 } as const;

/** The upstream homology the insert's forward primer carries (20 bp). */
export const SYNTHETIC_FORWARD_TAIL = "ACGTTGCAAGTCCTAGGCTA";

/** The downstream homology the insert's reverse primer carries (20 bp). */
export const SYNTHETIC_REVERSE_TAIL = "TAGCCTAGGACTTGCAACGT";

/** Replace one base without changing the length, for equal-length-differs cases. */
export function mutateBase(residues: string, index: number): string {
  const base = residues.charAt(index);
  const replacement = base === "A" ? "C" : "A";
  return `${residues.slice(0, index)}${replacement}${residues.slice(index + 1)}`;
}
