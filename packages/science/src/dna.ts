/**
 * DNA string primitives shared by the science handlers.
 *
 * These are value-only helpers: no document, no I/O, no third-party library.
 * IUPAC ambiguity codes are complemented per the standard table so a caller can
 * pass any DNA input core accepts.
 */

const COMPLEMENTS: Readonly<Record<string, string>> = {
  A: "T",
  C: "G",
  G: "C",
  T: "A",
  U: "A",
  R: "Y",
  Y: "R",
  S: "S",
  W: "W",
  K: "M",
  M: "K",
  B: "V",
  D: "H",
  H: "D",
  V: "B",
  N: "N",
};

/** IUPAC pattern code to the concrete DNA bases it matches. */
const IUPAC_BASES: Readonly<Record<string, string>> = {
  A: "A",
  C: "C",
  G: "G",
  T: "T",
  U: "T",
  R: "AG",
  Y: "CT",
  S: "CG",
  W: "AT",
  K: "GT",
  M: "AC",
  B: "CGT",
  D: "AGT",
  H: "ACT",
  V: "ACG",
  N: "ACGT",
};

/** Patterns containing only concrete DNA bases match exactly like `occurrences`. */
const CONCRETE_DNA_PATTERN = /^[ACGT]+$/u;

/** Reverse complement of a DNA string, preserving IUPAC ambiguity codes. */
export function reverseComplement(residues: string): string {
  const upper = residues.toUpperCase();
  let result = "";
  for (let index = upper.length - 1; index >= 0; index -= 1) {
    const base = upper[index];
    if (base === undefined) {
      continue;
    }
    const complement = COMPLEMENTS[base];
    if (complement === undefined) {
      throw new Error(`cannot reverse-complement residue ${JSON.stringify(base)}`);
    }
    result += complement;
  }
  return result;
}

/**
 * `length` bases starting at `start`, wrapping the origin when the span runs past
 * the end of a circular molecule. A linear molecule must not wrap. A circular
 * start may be negative (a Type IIS cut before the origin) or past the origin;
 * it is normalised into `[0, size)` first.
 */
export function sliceRegion(
  residues: string,
  start: number,
  length: number,
  circular: boolean,
): string {
  const size = residues.length;
  if (length < 0) {
    throw new Error("sliceRegion requires a non-negative length");
  }
  if (!circular) {
    if (start < 0 || start + length > size) {
      throw new Error("sliceRegion would wrap a linear molecule");
    }
    return residues.slice(start, start + length);
  }
  if (size === 0) {
    return "";
  }
  const normalised = ((start % size) + size) % size;
  if (normalised + length <= size) {
    return residues.slice(normalised, normalised + length);
  }
  const doubled = residues + residues;
  return doubled.slice(normalised, normalised + length);
}

/** Every start position of `needle` in `haystack`, including overlaps. */
export function occurrences(haystack: string, needle: string): readonly number[] {
  if (needle.length === 0) {
    return [];
  }
  const positions: number[] = [];
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    positions.push(index);
    index = haystack.indexOf(needle, index + 1);
  }
  return positions;
}

/**
 * Every start position where the IUPAC pattern `pattern` matches `haystack`,
 * including overlaps. The haystack is treated as plain bases, exactly like the
 * legacy `sequence_ops.iupac_find`: an ambiguity code in the sequence does not
 * satisfy a concrete base in the pattern.
 */
/** One IUPAC pattern code against one haystack base: a code literal must match itself. */
function iupacBaseMatches(code: string, base: string): boolean {
  const allowed = IUPAC_BASES[code];
  return allowed === undefined ? base === code : allowed.includes(base);
}

/** Whether the pattern matches the haystack with its first base at `start`. */
function patternMatchesAt(sequence: string, query: string, start: number): boolean {
  for (let offset = 0; offset < query.length; offset += 1) {
    if (!iupacBaseMatches(query[offset] ?? "", sequence[start + offset] ?? "")) {
      return false;
    }
  }
  return true;
}

/**
 * Every start position where the IUPAC pattern `pattern` matches `haystack`,
 * including overlaps. The haystack is treated as plain bases, exactly like the
 * legacy `sequence_ops.iupac_find`: an ambiguity code in the sequence does not
 * satisfy a concrete base in the pattern.
 */
export function iupacOccurrences(haystack: string, pattern: string): readonly number[] {
  if (pattern.length === 0 || pattern.length > haystack.length) {
    return [];
  }
  const sequence = haystack.toUpperCase();
  const query = pattern.toUpperCase();
  if (CONCRETE_DNA_PATTERN.test(query)) {
    return occurrences(sequence, query);
  }
  const positions: number[] = [];
  for (let start = 0; start + query.length <= sequence.length; start += 1) {
    if (patternMatchesAt(sequence, query, start)) {
      positions.push(start);
    }
  }
  return positions;
}
