/**
 * Gibson PCR planning: inverse PCR on the original circle and insert PCR on the
 * source molecule.
 *
 * Every expectation is derived here with plain slicing and reverse complements.
 * The planner is called once per case; it is never used to compute the value it
 * is then asserted against. The fixtures are labelled synthetic molecules of
 * the user's vector (2,445 bp circular) and insert (2,151 bp linear) lengths
 * because the real `.dna` files are not in this checkout.
 */
import type { ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  expectedInsertPcrProduct,
  planGibsonVectorPcr,
  planInsertPcr,
  reverseComplement,
  runGibsonAssembly,
  runPcrAmplification,
  verifyGibsonPcrProduct,
} from "../src/index.js";

type GibsonVectorPcrOutcome = ReturnType<typeof planGibsonVectorPcr>;
type GibsonInsertPcrOutcome = ReturnType<typeof planInsertPcr>;
import {
  SYNTHETIC_FORWARD_TAIL,
  SYNTHETIC_INSERT,
  SYNTHETIC_INSERT_REGION,
  SYNTHETIC_REVERSE_TAIL,
  SYNTHETIC_VECTOR,
  SYNTHETIC_VECTOR_REMOVED,
  mutateBase,
  syntheticDna,
} from "./fixtures/gibson-prep/synthetic.js";

function circular(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "circular",
    strandedness: "double",
    residues,
  };
}

function linear(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function vectorPlan(
  outcome: GibsonVectorPcrOutcome,
): Extract<GibsonVectorPcrOutcome, { ok: true }> {
  if (!outcome.ok)
    throw new Error(`Expected a vector PCR plan, got ${outcome.code}: ${outcome.message}`);
  return outcome;
}

function insertPlan(
  outcome: GibsonInsertPcrOutcome,
): Extract<GibsonInsertPcrOutcome, { ok: true }> {
  if (!outcome.ok)
    throw new Error(`Expected an insert PCR plan, got ${outcome.code}: ${outcome.message}`);
  return outcome;
}

/** The user's vector's kept arc, independently: [796, 2445) then [0, 88). */
const VECTOR_BACKBONE = `${SYNTHETIC_VECTOR.slice(796)}${SYNTHETIC_VECTOR.slice(0, 88)}`;
const INSERT_REGION = SYNTHETIC_INSERT.slice(
  SYNTHETIC_INSERT_REGION.start,
  SYNTHETIC_INSERT_REGION.end,
);

describe("planGibsonVectorPcr: inverse PCR on the original circle", () => {
  const plan = vectorPlan(
    planGibsonVectorPcr({
      template: { residues: SYNTHETIC_VECTOR, topology: "circular" },
      removed: SYNTHETIC_VECTOR_REMOVED,
      retained: VECTOR_BACKBONE,
    }),
  ).plan;

  it("keeps exactly the complement of the removed arc", () => {
    expect(plan.kind).toBe("inverse-pcr");
    expect(plan.templateLength).toBe(2445);
    expect(plan.removed).toEqual({ start: 88, end: 796 });
    expect(plan.retainedLength).toBe(1737);
    expect(plan.junction).toBe(796);
    expect(plan.amplicon.length).toBe(1737);
    expect(plan.amplicon.residues).toBe(VECTOR_BACKBONE);
  });

  it("binds both primers in source coordinates on the original template", () => {
    expect(plan.forward.strand).toBe("+");
    expect(plan.reverse.strand).toBe("-");
    expect(plan.forward.bindingStart).toBe(796);
    expect(plan.reverse.bindingEnd).toBe(88);
    const forwardLength = plan.forward.annealedLength;
    const reverseLength = plan.reverse.annealedLength;
    expect(plan.forward.templateBinding).toBe(SYNTHETIC_VECTOR.slice(796, 796 + forwardLength));
    expect(plan.reverse.templateBinding).toBe(SYNTHETIC_VECTOR.slice(88 - reverseLength, 88));
    // The reverse primer as written is the reverse complement of its top-strand footprint.
    expect(plan.reverse.bindingRegion).toBe(reverseComplement(plan.reverse.templateBinding));
    expect(plan.reverse.bindingStart).toBe(88 - reverseLength);
  });

  it("amplifies the planned backbone from the original molecule", () => {
    const product = runPcrAmplification(
      {
        forwardPrimer: plan.forward.sequence,
        reversePrimer: plan.reverse.sequence,
        circular: true,
      },
      [circular(SYNTHETIC_VECTOR)],
    );
    expect(product.product).toBe(VECTOR_BACKBONE);
    expect(product.length).toBe(1737);
    expect(plan.amplicon.sourceStart).toBe(796);
    expect(plan.amplicon.sourceEnd).toBe(88);
    expect(plan.amplicon.wraps).toBe(true);
  });

  it("labels the same product reversed when the vector row is reversed", () => {
    const reversed = vectorPlan(
      planGibsonVectorPcr({
        template: { residues: SYNTHETIC_VECTOR, topology: "circular" },
        removed: SYNTHETIC_VECTOR_REMOVED,
        retained: reverseComplement(VECTOR_BACKBONE),
        orientation: "-",
      }),
    ).plan;
    expect(reversed.product).toBe(VECTOR_BACKBONE);
    expect(reversed.amplicon.residues).toBe(reverseComplement(VECTOR_BACKBONE));
    expect(reversed.forward.bindingStart).toBe(796);
    expect(reversed.reverse.bindingEnd).toBe(88);
  });

  it("refuses an equal-length backbone that is not the source's kept arc", () => {
    const sameLength = mutateBase(VECTOR_BACKBONE, 42);
    const outcome = planGibsonVectorPcr({
      template: { residues: SYNTHETIC_VECTOR, topology: "circular" },
      removed: SYNTHETIC_VECTOR_REMOVED,
      retained: sameLength,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.backbone-mismatch");
    expect(outcome.message).toContain("both sequences are 1737 bp");
  });

  it("refuses a primer whose binding site is repeated in the source", () => {
    const duplicated = `${SYNTHETIC_VECTOR.slice(0, 1200)}${SYNTHETIC_VECTOR.slice(
      796,
      826,
    )}${SYNTHETIC_VECTOR.slice(1200)}`;
    const retained = `${duplicated.slice(796)}${duplicated.slice(0, 88)}`;
    const outcome = planGibsonVectorPcr({
      template: { residues: duplicated, topology: "circular" },
      removed: SYNTHETIC_VECTOR_REMOVED,
      retained,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.primer-not-unique");
  });

  it("refuses a circle too small for the two primers to face each other", () => {
    const tiny = syntheticDna(24, 0x1234_5678);
    const outcome = planGibsonVectorPcr({
      template: { residues: tiny, topology: "circular" },
      removed: { start: 6, end: 7 },
      retained: `${tiny.slice(7)}${tiny.slice(0, 6)}`,
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.amplification-failed");
  });

  it("refuses a linear source and an invalid removed span by name", () => {
    const linearSource = planGibsonVectorPcr({
      template: { residues: SYNTHETIC_VECTOR, topology: "linear" },
      removed: SYNTHETIC_VECTOR_REMOVED,
      retained: VECTOR_BACKBONE,
    });
    expect(linearSource.ok).toBe(false);
    if (!linearSource.ok)
      expect(linearSource.code).toBe("science.gibson-pcr.template-not-circular");

    const wholeCircle = planGibsonVectorPcr({
      template: { residues: SYNTHETIC_VECTOR, topology: "circular" },
      removed: { start: 100, end: 100 },
      retained: "",
    });
    expect(wholeCircle.ok).toBe(false);
    if (!wholeCircle.ok) expect(wholeCircle.code).toBe("science.gibson-pcr.invalid-region");
  });
});

describe("planGibsonVectorPcr: whole-vector PCR", () => {
  it("amplifies the rotation from the named junction", () => {
    const junction = 500;
    const rotated = `${SYNTHETIC_VECTOR.slice(junction)}${SYNTHETIC_VECTOR.slice(0, junction)}`;
    const plan = vectorPlan(
      planGibsonVectorPcr({
        template: { residues: SYNTHETIC_VECTOR, topology: "circular" },
        removed: null,
        junction,
        retained: rotated,
      }),
    ).plan;
    expect(plan.kind).toBe("whole-vector-pcr");
    expect(plan.amplicon.residues).toBe(rotated);
    expect(plan.amplicon.length).toBe(2445);
    expect(plan.forward.bindingStart).toBe(junction);
    expect(plan.reverse.bindingEnd).toBe(junction);
  });
});

describe("verifyGibsonPcrProduct", () => {
  it("refuses an equal-length product that differs in one base", () => {
    const product = mutateBase(VECTOR_BACKBONE, 17);
    const outcome = verifyGibsonPcrProduct(VECTOR_BACKBONE, product);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.amplicon-identity");
    expect(outcome.message).toContain("both sequences are 1737 bp");
    expect(outcome.message).toContain("differ at position 18");
  });

  it("accepts an identical product regardless of case", () => {
    expect(verifyGibsonPcrProduct("acgt", "ACGT").ok).toBe(true);
  });
});

describe("the two PCR products close one circular assembly", () => {
  it("counts each 20 bp junction once and keeps both junctions and the insert", () => {
    const vectorDesign = vectorPlan(
      planGibsonVectorPcr({
        template: { residues: SYNTHETIC_VECTOR, topology: "circular" },
        removed: SYNTHETIC_VECTOR_REMOVED,
        retained: VECTOR_BACKBONE,
      }),
    ).plan;
    const forwardTail = VECTOR_BACKBONE.slice(-20);
    const reverseTail = reverseComplement(VECTOR_BACKBONE.slice(0, 20));
    const insertInput = expectedInsertPcrProduct(INSERT_REGION, "+", forwardTail, reverseTail);
    const insertDesign = insertPlan(
      planInsertPcr({
        template: { residues: SYNTHETIC_INSERT, topology: "linear" },
        region: SYNTHETIC_INSERT_REGION,
        orientation: "+",
        forwardTail,
        reverseTail,
        expected: insertInput,
      }),
    ).plan;
    const assembly = runGibsonAssembly(
      {
        fragments: [
          { residues: vectorDesign.amplicon.residues },
          { residues: insertDesign.amplicon.residues },
        ],
        overlap: 20,
        circular: true,
      },
      [linear(vectorDesign.amplicon.residues)],
    );
    const circular = assembly.products.filter((product) => product.circular);
    expect(circular).toHaveLength(1);
    const product = circular[0];
    if (product === undefined) throw new Error("no circular product");
    // The backbone is 1,737 bp and the insert region 1,650 bp; each 20 bp
    // junction appears once, so the product is exactly that concatenation.
    expect(product.residues).toBe(`${VECTOR_BACKBONE}${INSERT_REGION}`);
    expect(product.residues.length).toBe(1737 + 1650);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
  });
});

describe("planInsertPcr: the source molecule, not a pre-sliced fragment", () => {
  const forwardExpected = expectedInsertPcrProduct(
    INSERT_REGION,
    "+",
    SYNTHETIC_FORWARD_TAIL,
    SYNTHETIC_REVERSE_TAIL,
  );

  it("binds the region at its source coordinates and carries both tails", () => {
    const plan = insertPlan(
      planInsertPcr({
        template: { residues: SYNTHETIC_INSERT, topology: "linear" },
        region: SYNTHETIC_INSERT_REGION,
        orientation: "+",
        forwardTail: SYNTHETIC_FORWARD_TAIL,
        reverseTail: SYNTHETIC_REVERSE_TAIL,
        expected: forwardExpected,
      }),
    ).plan;
    expect(plan.amplicon.residues).toBe(forwardExpected);
    expect(plan.product).toBe(forwardExpected);
    expect(plan.amplicon.sourceStart).toBe(300);
    expect(plan.amplicon.sourceEnd).toBe(1950);
    expect(plan.amplicon.wraps).toBe(false);
    expect(plan.forward.tail).toBe(SYNTHETIC_FORWARD_TAIL);
    expect(plan.reverse.tail).toBe(SYNTHETIC_REVERSE_TAIL);
    expect(plan.forward.sequence.startsWith(SYNTHETIC_FORWARD_TAIL)).toBe(true);
    expect(plan.forward.templateBinding).toBe(
      SYNTHETIC_INSERT.slice(300, 300 + plan.forward.annealedLength),
    );
    expect(plan.reverse.templateBinding).toBe(
      SYNTHETIC_INSERT.slice(1950 - plan.reverse.annealedLength, 1950),
    );
    const product = runPcrAmplification(
      {
        forwardPrimer: plan.forward.sequence,
        reversePrimer: plan.reverse.sequence,
        circular: false,
      },
      [linear(SYNTHETIC_INSERT)],
    );
    expect(product.product).toBe(forwardExpected);
  });

  it("keeps the same physical pair and publishes the oriented input for a reversed row", () => {
    const reversedExpected = expectedInsertPcrProduct(
      INSERT_REGION,
      "-",
      SYNTHETIC_FORWARD_TAIL,
      SYNTHETIC_REVERSE_TAIL,
    );
    const plan = insertPlan(
      planInsertPcr({
        template: { residues: SYNTHETIC_INSERT, topology: "linear" },
        region: SYNTHETIC_INSERT_REGION,
        orientation: "-",
        forwardTail: SYNTHETIC_FORWARD_TAIL,
        reverseTail: SYNTHETIC_REVERSE_TAIL,
        expected: reversedExpected,
      }),
    ).plan;
    expect(plan.amplicon.residues).toBe(reversedExpected);
    expect(plan.product).toBe(reverseComplement(reversedExpected));
    // The physical pair still reads the source region's own edges.
    expect(plan.forward.bindingStart).toBe(300);
    expect(plan.reverse.bindingEnd).toBe(1950);
    // A reversed row swaps which homology each physical primer carries.
    expect(plan.forward.tail).toBe(SYNTHETIC_REVERSE_TAIL);
    expect(plan.reverse.tail).toBe(SYNTHETIC_FORWARD_TAIL);
    const product = runPcrAmplification(
      {
        forwardPrimer: plan.forward.sequence,
        reversePrimer: plan.reverse.sequence,
        circular: false,
      },
      [linear(SYNTHETIC_INSERT)],
    );
    expect(reverseComplement(product.product)).toBe(reversedExpected);
  });

  it("refuses an equal-length assembly input that is not the region plus its tails", () => {
    const outcome = planInsertPcr({
      template: { residues: SYNTHETIC_INSERT, topology: "linear" },
      region: SYNTHETIC_INSERT_REGION,
      orientation: "+",
      forwardTail: SYNTHETIC_FORWARD_TAIL,
      reverseTail: SYNTHETIC_REVERSE_TAIL,
      expected: mutateBase(forwardExpected, 100),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.input-mismatch");
  });

  it("refuses a wrapping region on a linear source by name", () => {
    const outcome = planInsertPcr({
      template: { residues: SYNTHETIC_INSERT, topology: "linear" },
      region: { start: 2000, end: 100 },
      orientation: "+",
      forwardTail: SYNTHETIC_FORWARD_TAIL,
      reverseTail: SYNTHETIC_REVERSE_TAIL,
      expected: "",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.region-wraps-linear-source");
  });

  it("refuses an ambiguous template and a non-DNA tail by name", () => {
    const ambiguous = planInsertPcr({
      template: { residues: "ACGTNACGT", topology: "linear" },
      region: { start: 0, end: 5 },
      orientation: "+",
      forwardTail: "",
      reverseTail: "",
      expected: "ACGTA",
    });
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) expect(ambiguous.code).toBe("science.gibson-pcr.template-not-acgt");

    const badTail = planInsertPcr({
      template: { residues: SYNTHETIC_INSERT, topology: "linear" },
      region: SYNTHETIC_INSERT_REGION,
      orientation: "+",
      forwardTail: "NNNN",
      reverseTail: SYNTHETIC_REVERSE_TAIL,
      expected: forwardExpected,
    });
    expect(badTail.ok).toBe(false);
    if (!badTail.ok) expect(badTail.code).toBe("science.gibson-pcr.invalid-tail");
  });
});

describe("planInsertPcr: circular whole-molecule region with tailed primers", () => {
  // Both tails end in the template's final bases, so a naive 3' search on the
  // circle would extend each physical forward primer into its 5' tail.
  const circularTemplate = syntheticDna(1200, 0x0dd5_1010);
  const wholeRegion = { start: 0, end: circularTemplate.length } as const;
  const matchingEnd = circularTemplate.slice(-4);
  const forwardTail = `${syntheticDna(21, 0x0dd5_2020)}${matchingEnd}`;
  const reverseTail = `${syntheticDna(16, 0x0dd5_3030)}${matchingEnd}`;

  it("amplifies the whole molecule with the tails applied verbatim", () => {
    const expected = expectedInsertPcrProduct(circularTemplate, "+", forwardTail, reverseTail);
    expect(forwardTail.length).toBe(25);
    expect(forwardTail.endsWith(circularTemplate.slice(-1))).toBe(true);
    const plan = insertPlan(
      planInsertPcr({
        template: { residues: circularTemplate, topology: "circular" },
        region: wholeRegion,
        orientation: "+",
        forwardTail,
        reverseTail,
        expected,
      }),
    ).plan;
    expect(plan.product).toBe(expected);
    expect(plan.amplicon.residues).toBe(expected);
    expect(plan.amplicon.length).toBe(
      circularTemplate.length + forwardTail.length + reverseTail.length,
    );
    expect(plan.amplicon.sourceStart).toBe(0);
    expect(plan.amplicon.sourceEnd).toBe(circularTemplate.length);
    expect(plan.forward.tail).toBe(forwardTail);
    expect(plan.reverse.tail).toBe(reverseTail);
    expect(plan.forward.sequence.startsWith(forwardTail)).toBe(true);
    expect(plan.reverse.sequence.startsWith(reverseTail)).toBe(true);
  });

  it("labels the reversed row with the same physical product and tails swapped", () => {
    const expected = expectedInsertPcrProduct(circularTemplate, "-", forwardTail, reverseTail);
    const plan = insertPlan(
      planInsertPcr({
        template: { residues: circularTemplate, topology: "circular" },
        region: wholeRegion,
        orientation: "-",
        forwardTail,
        reverseTail,
        expected,
      }),
    ).plan;
    expect(plan.product).toBe(reverseComplement(expected));
    expect(plan.amplicon.residues).toBe(expected);
    expect(plan.forward.tail).toBe(reverseTail);
    expect(plan.reverse.tail).toBe(forwardTail);
  });

  it("still refuses a one-base difference in the assembly input", () => {
    const expected = expectedInsertPcrProduct(circularTemplate, "+", forwardTail, reverseTail);
    const outcome = planInsertPcr({
      template: { residues: circularTemplate, topology: "circular" },
      region: wholeRegion,
      orientation: "+",
      forwardTail,
      reverseTail,
      expected: mutateBase(expected, 30),
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("science.gibson-pcr.input-mismatch");
  });
});
