/**
 * Shared 3'-anchored annealing matcher (`primer-annealing.ts`).
 *
 * These tests pin the parts the PCR reduction cannot express: the annealed
 * length is independent per locus, a 3'-terminal mismatch is a failed site (never
 * a tail), circular footprints wrap the origin, IUPAC matching only happens when
 * asked for, and the order is deterministic. The golden Add Primer case is the
 * 30-mer whose 11-base 5' extension ends in a base that also matches the
 * template, so only 19 of 30 bases anneal.
 */
import { describe, expect, it } from "vitest";

import { reverseComplement } from "../src/dna.js";
import { findPrimerAnnealingSites, type PrimerAnnealingSite } from "../src/primer-annealing.js";

/** The matcher's request type, read from the exported entry point. */
type PrimerAnnealingRequest = Parameters<typeof findPrimerAnnealingSites>[0];

function find(
  primer: string,
  template: string,
  overrides: Partial<Omit<PrimerAnnealingRequest, "primer" | "template">> = {},
): readonly PrimerAnnealingSite[] {
  return findPrimerAnnealingSites({
    primer,
    template,
    topology: "linear",
    strands: "both",
    minimumAnnealedBases: 13,
    matchMode: "exact",
    ...overrides,
  });
}

/** The same search with the frozen tolerant policy selected. */
function findTolerant(
  primer: string,
  template: string,
  overrides: Partial<Omit<PrimerAnnealingRequest, "primer" | "template">> = {},
): readonly PrimerAnnealingSite[] {
  return find(primer, template, { mismatchPolicy: "single-isolated", ...overrides });
}

const FORWARD_PRIMER = "AGCTGACCGTAGCTTA";
const FORWARD_TEMPLATE = "TTTAGCTGACCGTAGCTTACCC";

describe("primer-annealing > strand scans", () => {
  it("reports a full-length forward site with top-strand coordinates", () => {
    expect(find(FORWARD_PRIMER, FORWARD_TEMPLATE, { strands: "forward" })).toEqual([
      { strand: 1, start: 3, end: 19, annealedLength: 16, extensionLength: 0 },
    ]);
  });

  it("reports a full-length reverse site as its reverse complement footprint", () => {
    const template = "AAA" + reverseComplement(FORWARD_PRIMER) + "TTTT";
    expect(find(FORWARD_PRIMER, template, { strands: "reverse" })).toEqual([
      { strand: -1, start: 3, end: 19, annealedLength: 16, extensionLength: 0 },
    ]);
  });

  it("keeps a nonannealing 5' tail out of the annealed region", () => {
    const tailed = "GGGG" + FORWARD_PRIMER;
    expect(find(tailed, FORWARD_TEMPLATE, { strands: "forward" })).toEqual([
      { strand: 1, start: 3, end: 19, annealedLength: 16, extensionLength: 4 },
    ]);
  });
});

describe("primer-annealing > per-locus annealing lengths", () => {
  const PRIMER = "ACGTAGCTTAAGGCTTGC";
  const TEMPLATE = "GGGGGGGGGG" + PRIMER + "CCCCCCCCCC" + "G" + PRIMER.slice(4) + "TTTT";

  it("reports two loci with independent annealed lengths", () => {
    expect(find(PRIMER, TEMPLATE, { strands: "forward" })).toEqual([
      { strand: 1, start: 10, end: 28, annealedLength: 18, extensionLength: 0 },
      { strand: 1, start: 39, end: 53, annealedLength: 14, extensionLength: 4 },
    ]);
  });

  it("filters a short locus below the minimum without dropping the long one", () => {
    expect(find(PRIMER, TEMPLATE, { strands: "forward", minimumAnnealedBases: 15 })).toEqual([
      { strand: 1, start: 10, end: 28, annealedLength: 18, extensionLength: 0 },
    ]);
  });
});

describe("primer-annealing > golden Add Primer case", () => {
  // The 60-base top-strand window around the mEGFP start; the 30-base primer
  // carries an EcoRI site whose final C also matches, so 19 of 30 anneal.
  // The scanner matches this DNA fixture as a high-entropy AWS key shape.
  const TEMPLATE = "AAGGGATCCACCGGTCGCCACCATGGTGAGCAAGGGCGAGGAGCTGTTCACCGGGGTGGT"; // pragma: allowlist secret
  const PRIMER = "CAGTCAGAATTCATGGTGAGCAAGGGCGAG";

  it("anneals 19 of 30 bases with an 11-base 5' extension", () => {
    const sites = find(PRIMER, TEMPLATE, { strands: "forward" });
    expect(sites).toEqual([
      { strand: 1, start: 21, end: 40, annealedLength: 19, extensionLength: 11 },
    ]);
  });
});

describe("primer-annealing > matching rules", () => {
  it("drops a site whose 3'-terminal base does not match", () => {
    const mismatched = FORWARD_PRIMER.slice(0, -1) + "C";
    expect(find(mismatched, FORWARD_TEMPLATE, { strands: "forward" })).toEqual([]);
  });

  it("applies IUPAC matching only when the caller asks for it", () => {
    const template = "TTTTACGTACGTACGTACGTGGGG";
    const pattern = "ACGTACGTRCGTACGT";
    expect(find(pattern, template, { strands: "forward", minimumAnnealedBases: 16 })).toEqual([]);
    expect(
      find(pattern, template, {
        strands: "forward",
        minimumAnnealedBases: 16,
        matchMode: "iupac",
      }),
    ).toEqual([{ strand: 1, start: 4, end: 20, annealedLength: 16, extensionLength: 0 }]);
  });
});

describe("primer-annealing > topology and order", () => {
  const TEMPLATE = "AAAACCCCGGGGTTTTACGTTGCAAGTCCTA";
  const START = TEMPLATE.length - 8;
  const PRIMER = TEMPLATE.slice(START) + TEMPLATE.slice(0, 8);

  it("reports a circular footprint that crosses the origin", () => {
    expect(
      find(PRIMER, TEMPLATE, {
        topology: "circular",
        strands: "forward",
        minimumAnnealedBases: 16,
      }),
    ).toEqual([
      {
        strand: 1,
        start: START,
        end: START + PRIMER.length - TEMPLATE.length,
        annealedLength: 16,
        extensionLength: 0,
      },
    ]);
    expect(find(PRIMER, TEMPLATE, { strands: "forward", minimumAnnealedBases: 16 })).toEqual([]);
  });

  it("orders equal starts top before bottom", () => {
    const palindrome = "ACGTACGT";
    expect(find(palindrome, "TTTTACGTACGTGGGG", { minimumAnnealedBases: 8 })).toEqual([
      { strand: 1, start: 4, end: 12, annealedLength: 8, extensionLength: 0 },
      { strand: -1, start: 4, end: 12, annealedLength: 8, extensionLength: 0 },
    ]);
  });
});

describe("primer-annealing > 5'-anchored mode", () => {
  const TAILED_FORWARD = `${FORWARD_PRIMER}GGGG`;

  it("anchors the 5' region and reports the 3' suffix as the extension", () => {
    expect(
      find(TAILED_FORWARD, FORWARD_TEMPLATE, { strands: "forward", anchoring: "5-prime" }),
    ).toEqual([
      {
        strand: 1,
        start: 3,
        end: 19,
        annealedLength: 16,
        extensionLength: 4,
        anchoring: "5-prime",
      },
    ]);
  });

  it("anchors the 5' region on the bottom strand through its reverse complement", () => {
    const template = `AAA${reverseComplement(FORWARD_PRIMER)}TTTT`;
    expect(find(TAILED_FORWARD, template, { strands: "reverse", anchoring: "5-prime" })).toEqual([
      {
        strand: -1,
        start: 3,
        end: 19,
        annealedLength: 16,
        extensionLength: 4,
        anchoring: "5-prime",
      },
    ]);
  });

  it("wraps a 5'-anchored footprint across a circular origin", () => {
    const template = "AAAACCCCGGGGTTTTACGTTGCAAGTCCTA";
    const start = template.length - 8;
    const primer = `${template.slice(start)}${template.slice(0, 8)}TTTT`;
    expect(
      find(primer, template, {
        topology: "circular",
        strands: "forward",
        minimumAnnealedBases: 16,
        anchoring: "5-prime",
      }),
    ).toEqual([
      {
        strand: 1,
        start,
        end: 8,
        annealedLength: 16,
        extensionLength: 4,
        anchoring: "5-prime",
      },
    ]);
  });

  it("reports one internal mismatch read from the 5' anchor", () => {
    const template = "TTTAGCTGACGGTAGCTTACCC";
    expect(
      findTolerant(FORWARD_PRIMER, template, {
        strands: "forward",
        anchoring: "5-prime",
      }),
    ).toEqual([
      {
        strand: 1,
        start: 3,
        end: 19,
        annealedLength: 16,
        extensionLength: 0,
        anchoring: "5-prime",
        mismatches: [{ primerIndex: 7, templateIndex: 10, primerBase: "C", templateBase: "G" }],
      },
    ]);
  });

  it("folds a lone unpaired base at the 3' edge into the extension", () => {
    // The base paired with primer index 15 is the region's far edge for a
    // 5'-anchored site, so a mismatch there is a 1-base 3' extension, not an
    // internal mismatch.
    const template = "TTTAGCTGACCGTAGCTTCCCC";
    expect(
      findTolerant(FORWARD_PRIMER, template, {
        strands: "forward",
        anchoring: "5-prime",
      }),
    ).toEqual([
      {
        strand: 1,
        start: 3,
        end: 18,
        annealedLength: 15,
        extensionLength: 1,
        anchoring: "5-prime",
        mismatches: [],
      },
    ]);
  });

  it("never starts a tolerant 5'-anchored site at a mismatched 5' base", () => {
    const template = "TTTGGCTGACCGTAGCTTACCC";
    expect(
      findTolerant(FORWARD_PRIMER, template, {
        strands: "forward",
        anchoring: "5-prime",
      }),
    ).toEqual([]);
  });
});

describe("primer-annealing > single-isolated policy", () => {
  // One internal C→G change at template index 10, i.e. primer index 7, inside
  // the 16-base forward anneal at [3, 19).
  const TOP_MISMATCH_TEMPLATE = "TTTAGCTGACGGTAGCTTACCC";
  // The bottom-strand fixture: the reverse-complement footprint carries one A
  // at top-strand index 11, paired with primer index 7.
  const BOTTOM_MISMATCH_TEMPLATE = "AAATAAGCTACAGTCAGCTTTTT";

  it("reports one internal top-strand mismatch with top-strand coordinates", () => {
    expect(findTolerant(FORWARD_PRIMER, TOP_MISMATCH_TEMPLATE, { strands: "forward" })).toEqual([
      {
        strand: 1,
        start: 3,
        end: 19,
        annealedLength: 16,
        extensionLength: 0,
        mismatches: [{ primerIndex: 7, templateIndex: 10, primerBase: "C", templateBase: "G" }],
      },
    ]);
  });

  it("reports one internal bottom-strand mismatch without complementing the published bases", () => {
    expect(findTolerant(FORWARD_PRIMER, BOTTOM_MISMATCH_TEMPLATE, { strands: "reverse" })).toEqual([
      {
        strand: -1,
        start: 3,
        end: 19,
        annealedLength: 16,
        extensionLength: 0,
        mismatches: [{ primerIndex: 7, templateIndex: 11, primerBase: "C", templateBase: "A" }],
      },
    ]);
  });

  it("never pairs the primer's 3'-terminal base across a mismatch, where exact mode keeps the shorter suffix", () => {
    // The primer's body AGATTACA ends at a C where its 3' G would have to pair,
    // so the full-length placement is unpaired at the 3' terminus. A separate
    // exact occurrence of the 8-base suffix GATTACAG exists later in the
    // template, which is what exact mode reports.
    const primer = "AGATTACAG";
    const template = "TTTAGATTACCCCCCGATTACAGTTT";

    expect(find(primer, template, { strands: "forward", minimumAnnealedBases: 8 })).toEqual([
      { strand: 1, start: 15, end: 23, annealedLength: 8, extensionLength: 1 },
    ]);
    const tolerant = findTolerant(primer, template, {
      strands: "forward",
      minimumAnnealedBases: 8,
    });
    expect(tolerant.map((site) => [site.start, site.annealedLength, site.mismatches])).toEqual([
      [15, 8, []],
    ]);
    // No tolerant site may start at the mismatched 3'-terminus placement.
    expect(tolerant.every((site) => site.start >= 15)).toBe(true);
  });

  it("drops a placement with two unpaired bases in the annealed region", () => {
    const template = "TTTAGCTGACGGTAGATTACCC";

    expect(findTolerant(FORWARD_PRIMER, template, { strands: "forward" })).toEqual([]);
  });

  it("does not count a mismatching 5' extension base as an internal mismatch", () => {
    expect(findTolerant(`GGGG${FORWARD_PRIMER}`, FORWARD_TEMPLATE, { strands: "forward" })).toEqual(
      [
        {
          strand: 1,
          start: 3,
          end: 19,
          annealedLength: 16,
          extensionLength: 4,
          mismatches: [],
        },
      ],
    );
  });

  it("keeps one site per 3' anchor on a repetitive template, matching the exact-mode count", () => {
    const primer = "AAAA";
    const template = "AAAAAAAA";
    const tolerant = findTolerant(primer, template, {
      strands: "forward",
      minimumAnnealedBases: 4,
    });
    const exact = find(primer, template, { strands: "forward", minimumAnnealedBases: 4 });

    const anchors = tolerant.map((site) => site.start + site.annealedLength - 1);
    expect(new Set(anchors).size).toBe(tolerant.length);
    expect(exact).toHaveLength(5);
    expect(tolerant.map((site) => [site.start, site.annealedLength])).toEqual(
      exact.map((site) => [site.start, site.annealedLength]),
    );
  });
});
