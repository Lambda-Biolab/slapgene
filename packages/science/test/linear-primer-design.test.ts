/**
 * Linear Gibson primer design acceptance.
 *
 * `overlapping-primer-design` with `circularAssembly: false` must leave the two
 * free ends untailed while every internal junction still carries the neighbour's
 * 25 bp homology. The expected values are derived from the design parts: a
 * forward tail is the previous part's last 25 bases, a reverse tail is the
 * reverse complement of the next part's first 25 bases, and a binding region is
 * the part's own edge at the published coordinates. Tm is the shared
 * nearest-neighbour model at primer conditions; GC is the literal fraction of
 * the published primer.
 *
 * The PCR preparation cases use the original source molecule: the forward primer
 * carries the junction homology as a 5' tail, the terminal reverse primer has no
 * closing tail, and the amplicon is verified against source coordinates.
 */
import type { ScienceRequest, ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  planInsertPcr,
  reverseComplement,
  runMeltingTemperature,
  runPcrAmplification,
  type OverlappingPrimerDesignOutput,
  type OverlappingPrimerDesignPair,
  type OverlappingPrimerDesignPrimer,
} from "../src/index.js";
import {
  DESIGN_INSERT,
  DESIGN_THIRD,
  DESIGN_VECTOR,
  DIRECT_LEFT,
  INSERT_ARM,
  INSERT_START,
  JUNCTION_A,
  PCR_CORE,
  PCR_REGION,
  PCR_SOURCE,
  THIRD_START,
  VECTOR_ARM,
  VECTOR_START,
} from "./fixtures/gibson-linear/sequences.js";

const ENGINE = createSlapGeneScienceEngine();

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function designRequest(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "linear-primer-design-test",
    operation: "overlapping-primer-design",
    capabilityVersion: "1.0",
    parameters: parameters as never,
    inputs,
  };
}

async function design(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): Promise<OverlappingPrimerDesignOutput> {
  const result = await ENGINE.run(designRequest(parameters, inputs));
  if (result.status !== "ok") {
    throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
  }
  const output = result.outputs[0];
  if (output === undefined) {
    throw new Error("ok result without an output");
  }
  return output.value as OverlappingPrimerDesignOutput;
}

function pairAt(output: OverlappingPrimerDesignOutput, index: number): OverlappingPrimerDesignPair {
  const pair = output.primers[index];
  if (pair === undefined) {
    throw new Error(`missing pair ${String(index)}`);
  }
  return pair;
}

function melting(region: string): number {
  return runMeltingTemperature({ naMillimolar: 50, oligoNanomolar: 250 }, [dna(region)]).celsius;
}

function gcPercent(sequence: string): number {
  let gc = 0;
  for (const base of sequence) {
    if (base === "G" || base === "C") {
      gc += 1;
    }
  }
  return (gc / sequence.length) * 100;
}

/** A published primer with every derived value recomputed independently. */
function expectedPrimer(fields: {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly bindingStart: number;
  readonly bindingEnd: number;
  readonly tail: string;
}): OverlappingPrimerDesignPrimer {
  return {
    ...fields,
    overlapLength: fields.tail.length,
    tmCelsius: melting(fields.bindingRegion),
    overlapTmCelsius: fields.tail.length < 2 ? 0 : melting(fields.tail),
    gcPercent: gcPercent(fields.sequence),
    phosphorylated5Prime: false,
  };
}

/** Every linear terminal primer has no closing tail and a readable annealing region. */
function expectTerminalPrimer(
  primer: OverlappingPrimerDesignPrimer,
  template: string,
  strand: "+" | "-" = "+",
): void {
  expect(primer.tail).toBe("");
  expect(primer.overlapLength).toBe(0);
  expect(primer.overlapTmCelsius).toBe(0);
  expect(primer.sequence).toBe(primer.bindingRegion);
  expect(primer.bindingRegion.length).toBeGreaterThanOrEqual(18);
  expect(primer.bindingRegion.length).toBeLessThanOrEqual(30);
  // A reverse primer's published binding region is written on its own strand.
  expect(template).toContain(
    strand === "+" ? primer.bindingRegion : reverseComplement(primer.bindingRegion),
  );
}

describe("overlapping-primer-design linear terminal primers", () => {
  it("leaves the first forward primer untailed and keeps its valid annealing region", async () => {
    const output = await design({ circularAssembly: false }, [
      dna(DESIGN_VECTOR),
      dna(DESIGN_INSERT),
    ]);
    const first = pairAt(output, 0);

    expect(first.forward).toEqual(
      expectedPrimer({
        name: "fragment_1_forward",
        sequence: "ATGCAACCGTTAGGCACTAGC",
        bindingRegion: "ATGCAACCGTTAGGCACTAGC",
        bindingStart: 0,
        bindingEnd: 21,
        tail: "",
      }),
    );
    expectTerminalPrimer(first.forward, DESIGN_VECTOR);
  });

  it("leaves the last reverse primer without a closing homology tail", async () => {
    const output = await design({ circularAssembly: false }, [
      dna(DESIGN_VECTOR),
      dna(DESIGN_INSERT),
    ]);
    const last = pairAt(output, 1);

    expect(last.reverse).toEqual(
      expectedPrimer({
        name: "fragment_2_reverse",
        sequence: "GTGACCTGTAACGGATCCGATG",
        bindingRegion: "GTGACCTGTAACGGATCCGATG",
        bindingStart: 53,
        bindingEnd: 75,
        tail: "",
      }),
    );
    expectTerminalPrimer(last.reverse, DESIGN_INSERT, "-");
    // The physical annealing region is the reverse complement of the part's 3'
    // end, not a homology arm.
    expect(last.reverse.bindingRegion).toBe(reverseComplement(DESIGN_INSERT.slice(53, 75)));
  });

  it("carries the neighbour's homology on the internal junction primers", async () => {
    const output = await design({ circularAssembly: false }, [
      dna(DESIGN_VECTOR),
      dna(DESIGN_INSERT),
    ]);
    const first = pairAt(output, 0);
    const last = pairAt(output, 1);

    expect(first.reverse).toEqual(
      expectedPrimer({
        name: "fragment_1_reverse",
        sequence: "GTACCGTTACTGGATCCATGCTAGCTAACGGATCGTGCTAACCGG",
        bindingRegion: "TAACGGATCGTGCTAACCGG",
        bindingStart: 106,
        bindingEnd: 126,
        tail: "GTACCGTTACTGGATCCATGCTAGC",
      }),
    );
    expect(first.reverse.tail).toBe(reverseComplement(INSERT_START));

    expect(last.forward).toEqual(
      expectedPrimer({
        name: "fragment_2_forward",
        sequence: "AGTCACCGGTTAGCACGATCCGTTAGCTAGCATGGATCCAGTAACGG",
        bindingRegion: "GCTAGCATGGATCCAGTAACGG",
        bindingStart: 0,
        bindingEnd: 22,
        tail: "AGTCACCGGTTAGCACGATCCGTTA",
      }),
    );
    expect(last.forward.tail).toBe(VECTOR_ARM);
  });

  it("gives the middle of a three-part linear assembly both junction tails", async () => {
    const output = await design({ circularAssembly: false }, [
      dna(DESIGN_VECTOR),
      dna(DESIGN_INSERT),
      dna(DESIGN_THIRD),
    ]);
    expect(output.primers.map((pair) => pair.index)).toEqual([0, 1, 2]);

    const first = pairAt(output, 0);
    const middle = pairAt(output, 1);
    const last = pairAt(output, 2);

    expect(first.forward).toEqual(
      expectedPrimer({
        name: "fragment_1_forward",
        sequence: "ATGCAACCGTTAGGCACTAGC",
        bindingRegion: "ATGCAACCGTTAGGCACTAGC",
        bindingStart: 0,
        bindingEnd: 21,
        tail: "",
      }),
    );
    expect(first.reverse).toEqual(
      expectedPrimer({
        name: "fragment_1_reverse",
        sequence: "GTACCGTTACTGGATCCATGCTAGCTAACGGATCGTGCTAACCGG",
        bindingRegion: "TAACGGATCGTGCTAACCGG",
        bindingStart: 106,
        bindingEnd: 126,
        tail: "GTACCGTTACTGGATCCATGCTAGC",
      }),
    );

    // The middle part's forward arm is the vector's 3' end; its reverse arm is
    // the reverse complement of the third part's 5' start.
    expect(middle.forward).toEqual(
      expectedPrimer({
        name: "fragment_2_forward",
        sequence: "AGTCACCGGTTAGCACGATCCGTTAGCTAGCATGGATCCAGTAACGG",
        bindingRegion: "GCTAGCATGGATCCAGTAACGG",
        bindingStart: 0,
        bindingEnd: 22,
        tail: "AGTCACCGGTTAGCACGATCCGTTA",
      }),
    );
    expect(middle.forward.tail).toBe(VECTOR_ARM);
    expect(middle.reverse).toEqual(
      expectedPrimer({
        name: "fragment_2_reverse",
        sequence: "ACCTCGAATCGGTAAGCCTAGGTCAGTGACCTGTAACGGATCCGATG",
        bindingRegion: "GTGACCTGTAACGGATCCGATG",
        bindingStart: 53,
        bindingEnd: 75,
        tail: "ACCTCGAATCGGTAAGCCTAGGTCA",
      }),
    );
    expect(middle.reverse.tail).toBe(reverseComplement(THIRD_START));

    expect(last.forward).toEqual(
      expectedPrimer({
        name: "fragment_3_forward",
        sequence: "GCACATCGGATCCGTTACAGGTCACTGACCTAGGCTTACCGATTCGA",
        bindingRegion: "TGACCTAGGCTTACCGATTCGA",
        bindingStart: 0,
        bindingEnd: 22,
        tail: "GCACATCGGATCCGTTACAGGTCAC",
      }),
    );
    expect(last.forward.tail).toBe(INSERT_ARM);
    expect(last.reverse).toEqual(
      expectedPrimer({
        name: "fragment_3_reverse",
        sequence: "TGACCTGGTAACGATCGTACGG",
        bindingRegion: "TGACCTGGTAACGATCGTACGG",
        bindingStart: 68,
        bindingEnd: 90,
        tail: "",
      }),
    );

    expectTerminalPrimer(first.forward, DESIGN_VECTOR);
    expectTerminalPrimer(last.reverse, DESIGN_THIRD, "-");
  });

  it("adds the closing wrap tails only when the assembly is circular", async () => {
    const inputs = [dna(DESIGN_VECTOR), dna(DESIGN_INSERT), dna(DESIGN_THIRD)];
    const linear = await design({ circularAssembly: false }, inputs);
    const circular = await design({}, inputs);

    expect(pairAt(circular, 0).forward.tail).toBe(DESIGN_THIRD.slice(-25));
    expect(pairAt(circular, 0).forward.tail).toBe("TTACCGTACGATCGTTACCAGGTCA");
    expect(pairAt(circular, 2).reverse.tail).toBe(reverseComplement(VECTOR_START));
    expect(pairAt(circular, 2).reverse.tail).toBe("CGATGCTAGTGCCTAACGGTTGCAT");

    // Linear differs only in the two free-end tails; every internal tail, binding
    // region, span and binding Tm is unchanged.
    for (const index of [0, 1, 2]) {
      const linearPair = pairAt(linear, index);
      const circularPair = pairAt(circular, index);
      expect(linearPair.forward.bindingRegion).toBe(circularPair.forward.bindingRegion);
      expect(linearPair.forward.bindingStart).toBe(circularPair.forward.bindingStart);
      expect(linearPair.forward.bindingEnd).toBe(circularPair.forward.bindingEnd);
      expect(linearPair.forward.tmCelsius).toBe(circularPair.forward.tmCelsius);
      expect(linearPair.reverse.bindingRegion).toBe(circularPair.reverse.bindingRegion);
      expect(linearPair.reverse.bindingStart).toBe(circularPair.reverse.bindingStart);
      expect(linearPair.reverse.bindingEnd).toBe(circularPair.reverse.bindingEnd);
      expect(linearPair.reverse.tmCelsius).toBe(circularPair.reverse.tmCelsius);
    }
    expect(pairAt(linear, 0).reverse.tail).toBe(pairAt(circular, 0).reverse.tail);
    expect(pairAt(linear, 1).forward.tail).toBe(pairAt(circular, 1).forward.tail);
    expect(pairAt(linear, 1).reverse.tail).toBe(pairAt(circular, 1).reverse.tail);
    expect(pairAt(linear, 2).forward.tail).toBe(pairAt(circular, 2).forward.tail);
  });
});

describe("overlapping-primer-design linear amplicons", () => {
  const fragments = [DESIGN_VECTOR, DESIGN_INSERT, DESIGN_THIRD];

  it("amplifies each part to its own residues plus the two junction arms", async () => {
    const output = await design(
      { circularAssembly: false },
      fragments.map((residues) => dna(residues)),
    );

    const expected = [
      `${DESIGN_VECTOR}${DESIGN_INSERT.slice(0, 25)}`,
      `${VECTOR_ARM}${DESIGN_INSERT}${THIRD_START}`,
      `${INSERT_ARM}${DESIGN_THIRD}`,
    ];
    expect(expected[0]).toHaveLength(126 + 25);
    expect(expected[1]).toHaveLength(25 + 75 + 25);
    expect(expected[2]).toHaveLength(25 + 90);

    fragments.forEach((fragment, index) => {
      const pair = pairAt(output, index);
      const amplicon = runPcrAmplification(
        {
          forwardPrimer: pair.forward.sequence,
          reversePrimer: pair.reverse.sequence,
          circular: false,
        },
        [dna(fragment)],
      );
      expect(amplicon.product).toBe(expected[index]);
      // The product is the part plus the arms carried by each primer, which is
      // exactly the next part's start and the previous part's end.
      expect(amplicon.product).toBe(
        `${pair.forward.tail}${fragment}${reverseComplement(pair.reverse.tail)}`,
      );
    });
  });
});

describe("overlapping-primer-design linear orientation", () => {
  it("designs a reverse-complemented part exactly as supplied and keeps the free end untailed", async () => {
    const reversedInsert = reverseComplement(DESIGN_INSERT);
    const output = await design({ circularAssembly: false }, [
      dna(DESIGN_VECTOR),
      dna(reversedInsert),
    ]);
    const first = pairAt(output, 0);
    const last = pairAt(output, 1);

    // The vector's internal reverse arm follows the supplied orientation.
    expect(first.reverse.tail).toBe(DESIGN_INSERT.slice(-25));
    expect(first.reverse.sequence).toBe("GCACATCGGATCCGTTACAGGTCACTAACGGATCGTGCTAACCGG");
    // The reversed part's forward binding is its own 5' prefix, not a prefix of
    // the original insert.
    expect(last.forward.bindingRegion).toBe("GTGACCTGTAACGGATCCGATG");
    expect(last.forward.bindingRegion).not.toBe(DESIGN_INSERT.slice(0, 22));
    expect(last.forward.sequence).toBe("AGTCACCGGTTAGCACGATCCGTTAGTGACCTGTAACGGATCCGATG");
    expect(last.forward.tail).toBe(VECTOR_ARM);

    expect(last.reverse).toEqual(
      expectedPrimer({
        name: "fragment_2_reverse",
        sequence: "GCTAGCATGGATCCAGTAACGG",
        bindingRegion: "GCTAGCATGGATCCAGTAACGG",
        bindingStart: 53,
        bindingEnd: 75,
        tail: "",
      }),
    );
    expectTerminalPrimer(last.reverse, reversedInsert, "-");
  });
});

describe("linear PCR preparation from the original source", () => {
  it("carries the junction on the forward primer and no closing tail on the terminal reverse", async () => {
    const plan = planInsertPcr({
      template: { residues: PCR_SOURCE, topology: "linear" },
      region: PCR_REGION,
      orientation: "+",
      forwardTail: JUNCTION_A,
      reverseTail: "",
      expected: `${JUNCTION_A}${PCR_CORE}`,
    });
    if (!plan.ok) {
      throw new Error(`unexpected refusal: ${plan.code}`);
    }
    const { forward, reverse, amplicon } = plan.plan;

    expect(forward.tail).toBe(JUNCTION_A);
    expect(forward.bindingRegion).toBe(PCR_SOURCE.slice(120, 142));
    expect(forward.sequence).toBe(`${JUNCTION_A}${PCR_SOURCE.slice(120, 142)}`);
    expect(forward.bindingStart).toBe(PCR_REGION.start);
    expect(forward.bindingEnd).toBe(142);
    expect(forward.tmCelsius).toBe(melting(forward.bindingRegion));

    expect(reverse.tail).toBe("");
    expect(reverse.bindingRegion).toBe(reverseComplement(PCR_SOURCE.slice(216, 240)));
    expect(reverse.sequence).toBe(reverse.bindingRegion);
    expect(reverse.bindingStart).toBe(216);
    expect(reverse.bindingEnd).toBe(PCR_REGION.end);
    expect(reverse.overlapTmCelsius).toBeNull();
    // The terminal reverse primer still has a valid annealing region at the
    // source's own coordinates.
    expect(reverse.bindingRegion.length).toBeGreaterThanOrEqual(18);
    expect(reverse.bindingRegion.length).toBeLessThanOrEqual(30);

    expect(amplicon.residues).toBe(`${JUNCTION_A}${PCR_CORE}`);
    expect(amplicon.length).toBe(20 + PCR_CORE.length);
    expect(amplicon.sourceStart).toBe(PCR_REGION.start);
    expect(amplicon.sourceEnd).toBe(PCR_REGION.end);
    expect(amplicon.wraps).toBe(false);

    const product = runPcrAmplification(
      {
        forwardPrimer: forward.sequence,
        reversePrimer: reverse.sequence,
        circular: false,
      },
      [dna(PCR_SOURCE)],
    );
    expect(product.product).toBe(`${JUNCTION_A}${PCR_CORE}`);
  });

  it("assembles a direct fragment with the PCR-prepared linear insert", async () => {
    const plan = planInsertPcr({
      template: { residues: PCR_SOURCE, topology: "linear" },
      region: PCR_REGION,
      orientation: "+",
      forwardTail: JUNCTION_A,
      reverseTail: "",
      expected: `${JUNCTION_A}${PCR_CORE}`,
    });
    if (!plan.ok) {
      throw new Error(`unexpected refusal: ${plan.code}`);
    }

    const request: ScienceRequest = {
      schemaVersion: 1,
      requestId: "linear-prepared-assembly",
      operation: "gibson-assembly",
      capabilityVersion: "1.0",
      parameters: {
        fragments: [{ residues: DIRECT_LEFT }, { residues: plan.plan.amplicon.residues }],
        circular: false,
      },
      inputs: [dna(DIRECT_LEFT)],
    };
    const result = await ENGINE.run(request);
    if (result.status !== "ok") {
      throw new Error(`unexpected failure: ${JSON.stringify(result.diagnostics)}`);
    }
    const output = result.outputs[0]?.value as
      | {
          readonly products: readonly {
            readonly residues: string;
            readonly circular: boolean;
            readonly composition: readonly {
              readonly fragment: number;
              readonly orientation: 1 | -1;
            }[];
            readonly contributions: readonly {
              readonly fragment: number;
              readonly orientation: 1 | -1;
              readonly sourceStart: number;
              readonly sourceEnd: number;
              readonly productStart: number;
              readonly productEnd: number;
            }[];
          }[];
        }
      | undefined;
    expect(output?.products).toHaveLength(1);
    const product = output?.products[0];
    expect(product?.residues).toBe(`AAAACCCC${JUNCTION_A}${PCR_CORE}`);
    expect(product?.circular).toBe(false);
    expect(product?.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
    expect(product?.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 28,
        productStart: 0,
        productEnd: 28,
      },
      {
        fragment: 1,
        orientation: 1,
        sourceStart: 20,
        sourceEnd: 20 + PCR_CORE.length,
        productStart: 28,
        productEnd: 28 + PCR_CORE.length,
      },
    ]);
  });

  it("refuses a repeated binding site by name (invalid PCR binding)", async () => {
    const duplicated = `${PCR_SOURCE.slice(0, 250)}${PCR_SOURCE.slice(
      PCR_REGION.start,
      PCR_REGION.start + 40,
    )}${PCR_SOURCE.slice(250)}`;
    const outcome = planInsertPcr({
      template: { residues: duplicated, topology: "linear" },
      region: PCR_REGION,
      orientation: "+",
      forwardTail: JUNCTION_A,
      reverseTail: "",
      expected: `${JUNCTION_A}${duplicated.slice(PCR_REGION.start, PCR_REGION.end)}`,
    });

    expect(outcome.ok).toBe(false);
    if (outcome.ok) {
      return;
    }
    expect(outcome.code).toBe("science.gibson-pcr.primer-not-unique");
    expect(outcome.message).toContain("2 sites");
  });

  it("names a region that wraps a linear source", async () => {
    const outcome = planInsertPcr({
      template: { residues: PCR_SOURCE, topology: "linear" },
      region: { start: 250, end: 100 },
      orientation: "+",
      forwardTail: JUNCTION_A,
      reverseTail: "",
      expected: "",
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("science.gibson-pcr.region-wraps-linear-source");
    }
  });
});
