/**
 * The SnapGene Add Primer golden case, shared by every track's tests.
 *
 * Source: SnapGene, "Create a Primer", final capture of the EcoRI insertion
 * example (`Primer: mEGFP Forward`, template pIB2-SEC13-mEGFP), captured
 * 2026-11-18. The article shows the 30-base primer, a 19-base annealed region at
 * 1652..1670, 53% GC and Tm 60 °C.
 *
 * The template below is the article's 60-base top-strand window around the mEGFP
 * start. Its local binding start is 21; the article's 1-based 1652 corresponds to
 * the same base, so the local span is `21..40` (0-based half-open).
 *
 * The EcoRI recognition site is `GAATTC` at primer positions 7–12 (1-based). Its
 * final `C` also matches the template, which is why the annealed region is 19
 * bases and the nonannealing extension is 11, not 12. This is the "extension
 * partly matches adjacent template bases" case.
 *
 * The Tm below is OpenGene's existing DNA_NN4 model at Na 50 mM and oligo 250 nM
 * for the annealed 19-mer (59.633 °C), not a copied SnapGene constant. The
 * SnapGene display of 60 °C is the rounded oracle; the accepted difference is
 * recorded in `docs/plans/add-primer-snapgene-parity.md`.
 */
import type { PrimerHybridizationOutput } from "@slapgene/science";

/** Top strand of the article's sequence window, 5' to 3'. */
export const PRIMER_GOLDEN_TEMPLATE =
  // The scanner matches this DNA fixture as a high-entropy AWS key shape.
  "AAGGGATCCACCGGTCGCCACCATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGT"; // pragma: allowlist secret

/** The full synthesized primer the article inserts. */
export const PRIMER_GOLDEN_SEQUENCE = "CAGTCAGAATTCATGGTGAGCAAGGGCGAG";

/** What SnapGene displays for the final state. */
export const PRIMER_GOLDEN_SNAPGENE_DISPLAY = {
  fullLength: 30,
  gcPercent: 53,
  bindingLabel: "1652..1670",
  bindingStart1Based: 1652,
  bindingEnd1Based: 1670,
  annealedLength: 19,
  tmCelsius: 60,
} as const;

/**
 * The science result for that primer on the 60-base window, in the frozen
 * `PrimerHybridizationOutput` shape. Useful to tracks B and C before track A's
 * handler exists.
 */
export const PRIMER_GOLDEN_HYBRIDIZATION: PrimerHybridizationOutput = {
  primer: PRIMER_GOLDEN_SEQUENCE,
  length: 30,
  gcPercent: 53.333333333333336,
  sites: [
    {
      start: 21,
      end: 40,
      strand: 1,
      annealedSequence: "CATGGTGAGCAAGGGCGAG",
      annealedLength: 19,
      extensionSequence: "CAGTCAGAATT",
      extensionLength: 11,
      footprint: "CATGGTGAGCAAGGGCGAG",
      tmCelsius: 59.6325767332159,
      tmStatus: "evaluated",
      mismatches: [],
      preferred: true,
    },
  ],
  preferredSiteMatched: true,
};
