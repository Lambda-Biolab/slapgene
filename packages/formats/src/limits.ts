/**
 * Finite resource bounds applied before structural parsing.
 *
 * These are untrusted-input protections, not product maxima. Core still owns
 * the canonical 1,000,000-residue document bound; the codec checks its own
 * file/XML budget first so a hostile buffer cannot make it allocate or recurse
 * without limit.
 */
export const FORMAT_LIMITS = Object.freeze({
  /** Whole-file budget for a single molecule file. */
  maxFileBytes: 64 * 1024 * 1024,
  /** Number of TLV packets accepted in one `.dna` file. */
  maxBlocks: 100_000,
  /** XML packet budget for features/primers. */
  maxXmlBytes: 8 * 1024 * 1024,
  /** Maximum element nesting accepted in a SnapGene XML packet. */
  maxXmlDepth: 64,
  /** Per-packet raw passthrough budget, before base64 expansion. */
  maxRawBlockBytes: 3 * 1024 * 1024,
  /** Residue ceiling mirrors the frozen core v1 policy. */
  maxResidues: 1_000_000,
});

export interface ByteSource {
  readonly byteLength: number;
}
