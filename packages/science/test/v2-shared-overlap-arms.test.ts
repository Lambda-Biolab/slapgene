/**
 * V2 activation — additive `sharedOverlapArms` for overlapping primer design.
 *
 * Every expected residue string in the oracle cases below is built by local
 * slicing and a local reverse complement from the input fragments and the
 * explicitly written arm lengths. Nothing here calls `planSharedOverlapArms`
 * or any production design helper to derive an expectation; the production
 * design is only called to obtain the answer being checked.
 */
import type {
  JsonValue,
  ScienceRequest,
  ScienceSequenceInput,
  ScienceResult,
} from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  createSlapGeneScienceEngine,
  designRequiredOverlappingPrimerPairs,
  overlappingPrimerDesignSpec,
  runOverlappingPrimerDesign,
  ScienceHandlerRejection,
  type OverlappingPrimerDesignOutput,
  type OverlappingPrimerDesignPair,
  type OverlappingPrimerSharedOverlapArm,
} from "../src/index.js";

const ENGINE = createSlapGeneScienceEngine();

const BASES = ["A", "C", "G", "T"] as const;

/** Local deterministic residues, independent of any production helper. */
function block(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    residues += BASES[(state >>> 16) & 3] ?? "A";
  }
  return residues;
}

/** Local Watson-Crick reverse complement. */
function rc(residues: string): string {
  const complement: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  return [...residues]
    .reverse()
    .map((base) => complement[base] ?? "N")
    .join("");
}

/** Local edge slicing, including the zero-length guard. */
function trailing(sequence: string, length: number): string {
  return length <= 0 ? "" : sequence.slice(sequence.length - length);
}

function leading(sequence: string, length: number): string {
  return length <= 0 ? "" : sequence.slice(0, length);
}

/** Longest suffix of `left` equal to a prefix of `right`, to fix the fixtures. */
function terminalOverlap(left: string, right: string): number {
  for (let length = Math.min(left.length, right.length); length > 0; length -= 1) {
    if (left.slice(left.length - length) === right.slice(0, length)) return length;
  }
  return 0;
}

function dna(residues: string): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: "linear",
    strandedness: "double",
    residues,
  };
}

function request(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): ScienceRequest {
  return {
    schemaVersion: 1,
    requestId: "v2-shared-overlap-arms-test",
    operation: "overlapping-primer-design",
    capabilityVersion: "1.0",
    parameters: parameters as unknown as ScienceRequest["parameters"],
    inputs,
  };
}

async function design(
  parameters: Record<string, unknown>,
  inputs: readonly ScienceSequenceInput[],
): Promise<OverlappingPrimerDesignOutput> {
  const result: ScienceResult = await ENGINE.run(request(parameters, inputs));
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
  if (pair === undefined) throw new Error(`missing pair ${String(index)}`);
  return pair;
}

function arms(
  entries: readonly (readonly [number, number, number])[],
): readonly OverlappingPrimerSharedOverlapArm[] {
  return entries.map(([fragmentIndex, forwardArm, reverseArm]) => ({
    fragmentIndex,
    forwardArm,
    reverseArm,
  }));
}

/**
 * Check one pair against locally derived arms. The binding region comes from
 * the published pair because binding-region detection is deliberately
 * unchanged; the tails, their lengths and the full sequences are oracle-built.
 */
function expectPair(
  pair: OverlappingPrimerDesignPair,
  expectedForwardTail: string,
  expectedReverseTail: string,
): void {
  expect(pair.forward.tail).toBe(expectedForwardTail);
  expect(pair.forward.overlapLength).toBe(expectedForwardTail.length);
  expect(pair.forward.sequence).toBe(`${expectedForwardTail}${pair.forward.bindingRegion}`);
  expect(pair.reverse.tail).toBe(expectedReverseTail);
  expect(pair.reverse.overlapLength).toBe(expectedReverseTail.length);
  expect(pair.reverse.sequence).toBe(`${expectedReverseTail}${pair.reverse.bindingRegion}`);
}

describe("V2: exact shared arms drive primer tails", () => {
  it("copies equal forward/reverse arms from the circular neighbours", async () => {
    const left = block(120, 201);
    const right = block(120, 202);
    expect(terminalOverlap(left, right)).toBe(0);

    const output = await design(
      {
        sharedOverlapArms: arms([
          [0, 20, 20],
          [1, 20, 20],
        ]),
      },
      [dna(left), dna(right)],
    );

    // With two fragments on a circle each part's previous and next neighbour
    // is the other part.
    expectPair(pairAt(output, 0), trailing(right, 20), rc(leading(right, 20)));
    expectPair(pairAt(output, 1), trailing(left, 20), rc(leading(left, 20)));
  });

  it("keeps asymmetric arms independent per side", async () => {
    const left = block(120, 201);
    const right = block(120, 202);
    expect(terminalOverlap(left, right)).toBe(0);

    const output = await design(
      {
        sharedOverlapArms: arms([
          [0, 10, 30],
          [1, 25, 15],
        ]),
      },
      [dna(left), dna(right)],
    );

    expectPair(pairAt(output, 0), trailing(right, 10), rc(leading(right, 30)));
    expectPair(pairAt(output, 1), trailing(left, 25), rc(leading(left, 15)));
  });

  it("arms only the PCR part when its neighbour is direct", async () => {
    const direct = block(120, 301);
    const pcr = block(120, 302);
    expect(terminalOverlap(direct, pcr)).toBe(0);
    const parameters = { circularAssembly: false };

    const legacy = await design(parameters, [dna(direct), dna(pcr)]);
    const output = await design({ ...parameters, sharedOverlapArms: arms([[1, 40, 0]]) }, [
      dna(direct),
      dna(pcr),
    ]);

    // The direct part keeps the legacy window path byte for byte.
    expect(pairAt(output, 0)).toEqual(pairAt(legacy, 0));
    // The PCR part's forward tail is the whole missing overlap; its reverse end
    // is a linear free end, so the supplied zero arm leaves it empty even where
    // the legacy window would have added a tail.
    expect(pairAt(output, 1).forward.tail).toBe(trailing(direct, 40));
    expect(pairAt(output, 1).forward.overlapLength).toBe(40);
    expect(pairAt(output, 1).reverse.tail).toBe("");
    expect(pairAt(output, 1).reverse.overlapLength).toBe(0);
    expect(pairAt(output, 1).forward.sequence).toBe(
      `${trailing(direct, 40)}${pairAt(output, 1).forward.bindingRegion}`,
    );
    expect(pairAt(legacy, 1).forward.tail).not.toBe(trailing(direct, 40));
  });

  it("honours fragment indexes in the required-pairs path too", () => {
    const direct = block(120, 301);
    const pcr = block(120, 302);
    expect(terminalOverlap(direct, pcr)).toBe(0);

    const output = designRequiredOverlappingPrimerPairs(
      {
        circularAssembly: false,
        sharedOverlapArms: arms([[1, 40, 0]]),
      },
      [dna(direct), dna(pcr)],
      [1],
    );

    expect(output.primers).toHaveLength(1);
    const pair = pairAt(output, 0);
    expect(pair.index).toBe(1);
    expect(pair.forward.tail).toBe(trailing(direct, 40));
    expect(pair.forward.overlapLength).toBe(40);
    expect(pair.reverse.tail).toBe("");
  });

  it("publishes zero-length arms when native homology already exceeds the target", async () => {
    const homology = block(40, 207);
    const left = `${block(80, 208)}${homology}`;
    const right = `${homology}${block(80, 209)}`;
    expect(terminalOverlap(left, right)).toBe(40);

    const output = await design(
      {
        sharedOverlapArms: arms([
          [0, 0, 0],
          [1, 0, 0],
        ]),
      },
      [dna(left), dna(right)],
    );

    expectPair(pairAt(output, 0), "", "");
    expectPair(pairAt(output, 1), "", "");
  });

  it("copies the circular closing arm from the last part back to the first", async () => {
    const first = block(100, 600);
    const middle = block(100, 601);
    const last = block(100, 602);
    expect(terminalOverlap(first, middle)).toBe(0);
    expect(terminalOverlap(middle, last)).toBe(0);
    expect(terminalOverlap(last, first)).toBe(0);

    const output = await design(
      {
        sharedOverlapArms: arms([
          [0, 15, 20],
          [2, 25, 10],
        ]),
      },
      [dna(first), dna(middle), dna(last)],
    );

    expectPair(pairAt(output, 0), trailing(last, 15), rc(leading(middle, 20)));
    expectPair(pairAt(output, 2), trailing(middle, 25), rc(leading(first, 10)));
  });
});

describe("V2: additive boundary", () => {
  const VECTOR =
    // pragma: allowlist secret — a DNA fixture whose base substring matches the AWS key regex.
    "ATGCAACCGTTAGGCACTAGCATCGGAACCTTGAGCTACGGTACCAATTGCCGAGTCATTCAGGAACGTTACCGATACTTGCAAGGTCATTGACC" +
    "GATTGCAGTCACCGGTTAGCACGATCCGTTA";
  const INSERT = "GCTAGCATGGATCCAGTAACGGTACCGATTGCAGCTGTACCGGTACTTAGGCACATCGGATCCGTTACAGGTCAC";

  it("leaves the legacy output byte-identical when the parameter is absent", async () => {
    const inputs = [dna(VECTOR), dna(INSERT)];
    const legacy = await design({}, inputs);
    const emptyList = await design({ sharedOverlapArms: [] }, inputs);

    expect(emptyList).toEqual(legacy);
    expect(pairAt(legacy, 0).forward).toEqual({
      name: "fragment_1_forward",
      sequence: "GCACATCGGATCCGTTACAGGTCACATGCAACCGTTAGGCACTAGC",
      bindingRegion: "ATGCAACCGTTAGGCACTAGC",
      bindingStart: 0,
      bindingEnd: 21,
      tail: "GCACATCGGATCCGTTACAGGTCAC",
      overlapLength: 25,
      tmCelsius: 59.069488628344175,
      overlapTmCelsius: 62.93979809810679,
      gcPercent: 54.347826086956516,
      phosphorylated5Prime: false,
    });
    expect(pairAt(legacy, 0).reverse).toEqual({
      name: "fragment_1_reverse",
      sequence: "GTACCGTTACTGGATCCATGCTAGCTAACGGATCGTGCTAACCGG",
      bindingRegion: "TAACGGATCGTGCTAACCGG",
      bindingStart: 106,
      bindingEnd: 126,
      tail: "GTACCGTTACTGGATCCATGCTAGC",
      overlapLength: 25,
      tmCelsius: 58.188346039518365,
      overlapTmCelsius: 60.373266876645346,
      gcPercent: 53.333333333333336,
      phosphorylated5Prime: false,
    });
  });

  it("refuses a named shortfall when a neighbour cannot supply an arm", () => {
    const left = block(120, 201);
    const right = block(120, 202);
    const reject = (run: () => unknown, code: string): void => {
      try {
        run();
      } catch (error) {
        expect(error, `expected a ${code} refusal`).toBeInstanceOf(ScienceHandlerRejection);
        if (error instanceof ScienceHandlerRejection) expect(error.code).toBe(code);
        return;
      }
      throw new Error(`expected a ${code} refusal, but the call succeeded`);
    };

    reject(
      () =>
        runOverlappingPrimerDesign({ sharedOverlapArms: arms([[0, 121, 0]]) }, [
          dna(left),
          dna(right),
        ]),
      "science.overlapping-primer-design.overlap-length-shortfall",
    );
    reject(
      () =>
        runOverlappingPrimerDesign({ sharedOverlapArms: arms([[1, 0, 121]]) }, [
          dna(left),
          dna(right),
        ]),
      "science.overlapping-primer-design.overlap-length-shortfall",
    );
  });

  it("accepts exact three-field arm objects and rejects malformed ones", () => {
    const check = (value: Record<string, unknown>, expected: boolean): void => {
      expect(
        overlappingPrimerDesignSpec.validateParameters(value as JsonValue),
        JSON.stringify(value),
      ).toBe(expected);
    };

    check({ sharedOverlapArms: [{ fragmentIndex: 0, forwardArm: 10, reverseArm: 20 }] }, true);
    check({ sharedOverlapArms: [] }, true);
    check({ sharedOverlapArms: {} }, false);
    check({ sharedOverlapArms: [{ fragmentIndex: 0, forwardArm: 10 }] }, false);
    check(
      {
        // The R1 allocation also carries `achievedShared`; integrators must
        // strip it before calling the science operation.
        sharedOverlapArms: [
          { fragmentIndex: 0, forwardArm: 10, reverseArm: 20, achievedShared: 40 },
        ],
      },
      false,
    );
    check({ sharedOverlapArms: [{ fragmentIndex: 0, forwardArm: 10.5, reverseArm: 20 }] }, false);
    check({ sharedOverlapArms: [{ fragmentIndex: "0", forwardArm: 10, reverseArm: 20 }] }, false);
  });
});
