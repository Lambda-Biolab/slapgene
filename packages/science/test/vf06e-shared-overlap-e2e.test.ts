/**
 * VF06E — end-to-end oracles for v2 shared-overlap primer design.
 *
 * Every expected residue string, tail, prepared product and junction below is
 * built locally from the synthetic input fragments with plain slicing and a
 * local reverse complement. No production allocator, primer-design helper or
 * assembly result is called to derive an expectation; production exists only in
 * the answer being checked.
 */
import type { ScienceSequenceInput } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  ScienceHandlerRejection,
  designRequiredOverlappingPrimerPairs,
  planSharedOverlapArms,
  runGibsonAssembly,
  runOverlappingPrimerDesign,
  runPcrAmplification,
  type OverlappingPrimerDesignOutput,
  type OverlappingPrimerDesignPair,
  type OverlappingPrimerSharedOverlapArm,
} from "../src/index.js";

const BASES = ["A", "C", "G", "T"] as const;

/** Local deterministic residues, independent of every production helper. */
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

function leading(sequence: string, length: number): string {
  return length <= 0 ? "" : sequence.slice(0, length);
}

function trailing(sequence: string, length: number): string {
  return length <= 0 ? "" : sequence.slice(sequence.length - length);
}

/** Longest suffix of `left` equal to a prefix of `right`. */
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

type ArmTuple = readonly [fragmentIndex: number, forwardArm: number, reverseArm: number];

function arms(entries: readonly ArmTuple[]): readonly OverlappingPrimerSharedOverlapArm[] {
  return entries.map(([fragmentIndex, forwardArm, reverseArm]) => ({
    fragmentIndex,
    forwardArm,
    reverseArm,
  }));
}

function allocation(
  fragmentIndex: number,
  forwardArm: number,
  reverseArm: number,
  achievedShared: number,
) {
  return { fragmentIndex, forwardArm, reverseArm, achievedShared };
}

function expectRejection(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error, `expected a ${code} refusal`).toBeInstanceOf(ScienceHandlerRejection);
    if (error instanceof ScienceHandlerRejection) expect(error.code).toBe(code);
    return;
  }
  throw new Error(`expected a ${code} refusal, but the call succeeded`);
}

function pairFor(
  output: OverlappingPrimerDesignOutput,
  index: number,
): OverlappingPrimerDesignPair {
  const pair = output.primers.find((entry) => entry.index === index);
  if (pair === undefined) throw new Error(`missing primer pair for fragment ${String(index)}`);
  return pair;
}

/** Check one designed pair against locally derived tails and source edges. */
function expectPair(
  pair: OverlappingPrimerDesignPair,
  source: string,
  expectedForwardTail: string,
  expectedReverseTail: string,
): void {
  expect(pair.forward.tail).toBe(expectedForwardTail);
  expect(pair.forward.overlapLength).toBe(expectedForwardTail.length);
  expect(pair.forward.sequence).toBe(`${expectedForwardTail}${pair.forward.bindingRegion}`);
  expect(pair.forward.bindingStart).toBe(0);
  expect(pair.forward.bindingEnd).toBe(pair.forward.bindingRegion.length);
  expect(source.startsWith(pair.forward.bindingRegion)).toBe(true);

  expect(pair.reverse.tail).toBe(expectedReverseTail);
  expect(pair.reverse.overlapLength).toBe(expectedReverseTail.length);
  expect(pair.reverse.sequence).toBe(`${expectedReverseTail}${pair.reverse.bindingRegion}`);
  expect(pair.reverse.bindingEnd).toBe(source.length);
  expect(pair.reverse.bindingStart).toBe(source.length - pair.reverse.bindingRegion.length);
  expect(rc(pair.reverse.bindingRegion)).toBe(
    source.slice(source.length - pair.reverse.bindingRegion.length),
  );
}

/** Amplify the designed pair on the synthesized source and return the top strand. */
function amplify(source: string, pair: OverlappingPrimerDesignPair): string {
  return runPcrAmplification(
    {
      forwardPrimer: pair.forward.sequence,
      reversePrimer: pair.reverse.sequence,
      circular: false,
    },
    [dna(source)],
  ).product;
}

function linearProduct(parts: readonly string[], overlaps: readonly number[]): string {
  let product = parts[0] ?? "";
  for (let index = 1; index < parts.length; index += 1) {
    product += (parts[index] ?? "").slice(overlaps[index - 1] ?? 0);
  }
  return product;
}

function circularProduct(parts: readonly string[], overlaps: readonly number[]): string {
  let concatenated = parts[0] ?? "";
  for (let index = 1; index < parts.length; index += 1) {
    concatenated += (parts[index] ?? "").slice(overlaps[index - 1] ?? 0);
  }
  const total =
    parts.reduce((sum, part) => sum + part.length, 0) -
    overlaps.reduce((sum, overlap) => sum + overlap, 0);
  return concatenated.slice(0, total);
}

function isRotation(value: string, circle: string): boolean {
  return value.length === circle.length && `${circle}${circle}`.includes(value);
}

function junctionBetween(
  product: ReturnType<typeof runGibsonAssembly>["products"][number],
  from: number,
  to: number,
) {
  const junction = product.terminalJunctions.find(
    (entry) =>
      entry.left.fragment === from &&
      entry.right.fragment === to &&
      entry.left.orientation === 1 &&
      entry.right.orientation === 1,
  );
  if (junction === undefined) {
    throw new Error(`missing terminal junction ${String(from)} -> ${String(to)}`);
  }
  return junction;
}

function assemble(
  prepared: readonly string[],
  overlap: number,
  circular: boolean,
  fragmentTopology: readonly boolean[] = [],
) {
  const result = runGibsonAssembly(
    {
      fragments: prepared.map((residues, index) => ({
        residues,
        circular: fragmentTopology[index] ?? false,
      })),
      overlap,
      circular,
    },
    [dna(prepared[0] ?? "ACGT")],
  );
  expect(result.products).toHaveLength(1);
  const product = result.products[0];
  if (product === undefined) throw new Error("assembly returned no product");
  return product;
}

describe("VF06E: two PCR parts, linear shared 40 and 41", () => {
  for (const target of [40, 41] as const) {
    it(`splits an odd base upstream and assembles an exact ${String(target)} bp junction`, () => {
      const left = block(120, target === 40 ? 300 : 341);
      const right = block(120, target === 40 ? 10300 : 10341);
      expect(terminalOverlap(left, right)).toBe(0);
      const upstream = Math.ceil(target / 2);
      const downstream = target - upstream;
      expect(upstream).toBe(target === 41 ? 21 : 20);
      expect(downstream).toBe(20);

      const allocations = planSharedOverlapArms({
        fragments: [left, right],
        requiredIndices: [0, 1],
        requestedShared: target,
      });
      expect(allocations).toEqual([
        allocation(0, 0, upstream, target),
        allocation(1, downstream, 0, target),
      ]);

      const output = designRequiredOverlappingPrimerPairs(
        {
          circularAssembly: false,
          sharedOverlapArms: arms([
            [0, 0, upstream],
            [1, downstream, 0],
          ]),
        },
        [dna(left), dna(right)],
        [0, 1],
      );
      expect(output.primers.map((pair) => pair.index)).toEqual([0, 1]);

      const pair0 = pairFor(output, 0);
      const pair1 = pairFor(output, 1);
      expectPair(pair0, left, "", rc(leading(right, upstream)));
      expectPair(pair1, right, trailing(left, downstream), "");

      const expectedPrepared = [
        `${left}${leading(right, upstream)}`,
        `${trailing(left, downstream)}${right}`,
      ];
      expect(amplify(left, pair0)).toBe(expectedPrepared[0]);
      expect(amplify(right, pair1)).toBe(expectedPrepared[1]);

      const product = assemble(expectedPrepared, target, false);
      expect(product.circular).toBe(false);
      expect(product.residues).toBe(`${left}${right}`);
      expect(product.composition).toEqual([
        { fragment: 0, orientation: 1 },
        { fragment: 1, orientation: 1 },
      ]);
      expect(product.terminalJunctions).toHaveLength(1);
      const junction = junctionBetween(product, 0, 1);
      expect(junction.length).toBe(target);
      expect(junction.closure).toBe(false);
      expect(junction.sequence).toBe(`${trailing(left, downstream)}${leading(right, upstream)}`);
    });
  }

  it("matches the local prepared-product arithmetic exactly", () => {
    const left = block(120, 341);
    const right = block(120, 10341);
    expect(terminalOverlap(left, right)).toBe(0);
    const upstream = 21;
    const downstream = 20;
    const parts = [`${left}${leading(right, upstream)}`, `${trailing(left, downstream)}${right}`];
    expect(linearProduct(parts, [41])).toBe(`${left}${right}`);
  });
});

describe("VF06E: two PCR parts, circular shared 40 and 41", () => {
  for (const target of [40, 41] as const) {
    it(`adds the closing join with an upstream odd base for ${String(target)}`, () => {
      const left = block(120, target === 40 ? 501 : 541);
      const right = block(120, target === 40 ? 10501 : 10541);
      expect(terminalOverlap(left, right)).toBe(0);
      expect(terminalOverlap(right, left)).toBe(0);
      const upstream = Math.ceil(target / 2);
      const downstream = target - upstream;

      const allocations = planSharedOverlapArms({
        fragments: [left, right],
        requiredIndices: [0, 1],
        requestedShared: target,
        circular: true,
      });
      expect(allocations).toEqual([
        allocation(0, downstream, upstream, target),
        allocation(1, downstream, upstream, target),
      ]);

      const output = designRequiredOverlappingPrimerPairs(
        {
          sharedOverlapArms: arms([
            [0, downstream, upstream],
            [1, downstream, upstream],
          ]),
        },
        [dna(left), dna(right)],
        [0, 1],
      );
      const pair0 = pairFor(output, 0);
      const pair1 = pairFor(output, 1);
      expectPair(pair0, left, trailing(right, downstream), rc(leading(right, upstream)));
      expectPair(pair1, right, trailing(left, downstream), rc(leading(left, upstream)));

      const expectedPrepared = [
        `${trailing(right, downstream)}${left}${leading(right, upstream)}`,
        `${trailing(left, downstream)}${right}${leading(left, upstream)}`,
      ];
      expect(amplify(left, pair0)).toBe(expectedPrepared[0]);
      expect(amplify(right, pair1)).toBe(expectedPrepared[1]);

      const product = assemble(expectedPrepared, target, true);
      expect(product.circular).toBe(true);
      expect(product.residues).toBe(circularProduct(expectedPrepared, [target, target]));
      expect(isRotation(product.residues, `${left}${right}`)).toBe(true);
      expect(product.composition).toEqual([
        { fragment: 0, orientation: 1 },
        { fragment: 1, orientation: 1 },
      ]);

      const internal = junctionBetween(product, 0, 1);
      expect(internal.length).toBe(target);
      expect(internal.closure).toBe(false);
      expect(internal.sequence).toBe(`${trailing(left, downstream)}${leading(right, upstream)}`);
      const closure = junctionBetween(product, 1, 0);
      expect(closure.length).toBe(target);
      expect(closure.closure).toBe(true);
      expect(closure.sequence).toBe(`${trailing(right, downstream)}${leading(left, upstream)}`);
    });
  }
});

describe("VF06E: asymmetric allocation when a donor is short", () => {
  it("moves the unsupported half to the long donor and still assembles 130 bp", () => {
    const short = block(60, 700);
    const long = block(120, 1400);
    expect(terminalOverlap(short, long)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [short, long],
      requiredIndices: [0, 1],
      requestedShared: 130,
    });
    expect(allocations).toEqual([allocation(0, 0, 70, 130), allocation(1, 60, 0, 130)]);

    const output = designRequiredOverlappingPrimerPairs(
      {
        circularAssembly: false,
        sharedOverlapArms: arms([
          [0, 0, 70],
          [1, 60, 0],
        ]),
      },
      [dna(short), dna(long)],
      [0, 1],
    );
    const pair0 = pairFor(output, 0);
    const pair1 = pairFor(output, 1);
    expectPair(pair0, short, "", rc(leading(long, 70)));
    expectPair(pair1, long, trailing(short, 60), "");
    expect(pair1.forward.tail).toBe(short);

    const expectedPrepared = [`${short}${leading(long, 70)}`, `${short}${long}`];
    expect(amplify(short, pair0)).toBe(expectedPrepared[0]);
    expect(amplify(long, pair1)).toBe(expectedPrepared[1]);

    const product = assemble(expectedPrepared, 130, false);
    expect(product.residues).toBe(`${short}${long}`);
    const junction = junctionBetween(product, 0, 1);
    expect(junction.sequence).toBe(`${short}${leading(long, 70)}`);
    expect(junction.length).toBe(130);
  });
});

describe("VF06E: native homology longer than the requested shared target", () => {
  it("retains the whole native junction and reports the achieved length", () => {
    const homology = block(40, 800);
    const left = `${block(80, 810)}${homology}`;
    const right = `${homology}${block(80, 820)}`;
    expect(terminalOverlap(left, right)).toBe(40);

    const allocations = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: 20,
    });
    expect(allocations).toEqual([allocation(0, 0, 0, 40), allocation(1, 0, 0, 40)]);

    const output = designRequiredOverlappingPrimerPairs(
      {
        circularAssembly: false,
        sharedOverlapArms: arms([
          [0, 0, 0],
          [1, 0, 0],
        ]),
      },
      [dna(left), dna(right)],
      [0, 1],
    );
    const pair0 = pairFor(output, 0);
    const pair1 = pairFor(output, 1);
    expectPair(pair0, left, "", "");
    expectPair(pair1, right, "", "");
    expect(pair0.forward.overlapLength).toBe(0);
    expect(pair0.reverse.overlapLength).toBe(0);
    expect(pair1.forward.overlapLength).toBe(0);
    expect(pair1.reverse.overlapLength).toBe(0);

    expect(amplify(left, pair0)).toBe(left);
    expect(amplify(right, pair1)).toBe(right);

    const product = assemble([left, right], 20, false);
    expect(product.residues).toBe(`${block(80, 810)}${homology}${block(80, 820)}`);
    expect(product.residues).toHaveLength(200);
    const junction = junctionBetween(product, 0, 1);
    expect(junction.length).toBe(40);
    expect(junction.sequence).toBe(homology);
  });
});

describe("VF06E: one PCR part beside direct DNA", () => {
  it("places the whole 40 bp target on the PCR primer and leaves direct DNA without an arm", () => {
    const direct = block(120, 900);
    const pcr = block(120, 10900);
    expect(terminalOverlap(direct, pcr)).toBe(0);
    expect(terminalOverlap(pcr, direct)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [direct, pcr],
      requiredIndices: [1],
      requestedShared: 40,
    });
    expect(allocations).toEqual([allocation(1, 40, 0, 40)]);

    const output = designRequiredOverlappingPrimerPairs(
      {
        circularAssembly: false,
        sharedOverlapArms: arms([[1, 40, 0]]),
      },
      [dna(direct), dna(pcr)],
      [1],
    );
    expect(output.primers).toHaveLength(1);
    const pair = pairFor(output, 1);
    expectPair(pair, pcr, trailing(direct, 40), "");
    expect(amplify(pcr, pair)).toBe(`${trailing(direct, 40)}${pcr}`);

    const product = assemble([direct, `${trailing(direct, 40)}${pcr}`], 40, false);
    expect(product.residues).toBe(`${direct}${pcr}`);
    const junction = junctionBetween(product, 0, 1);
    expect(junction.length).toBe(40);
    expect(junction.sequence).toBe(trailing(direct, 40));
    expect(direct).toBe(block(120, 900));
  });

  it("arms one PCR insert at both sides of a circular direct vector origin", () => {
    const vector = block(240, 915);
    const core = block(70, 10915);
    expect(terminalOverlap(vector, core)).toBe(0);
    expect(terminalOverlap(core, vector)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [vector, core],
      requiredIndices: [1],
      requestedShared: 40,
      circular: true,
    });
    expect(allocations).toEqual([allocation(1, 40, 40, 40)]);

    const output = designRequiredOverlappingPrimerPairs(
      {
        circularAssembly: true,
        sharedOverlapArms: arms([[1, 40, 40]]),
      },
      [dna(vector), dna(core)],
      [1],
    );
    const pair = pairFor(output, 1);
    expectPair(pair, core, trailing(vector, 40), rc(leading(vector, 40)));
    const preparedInsert = `${trailing(vector, 40)}${core}${leading(vector, 40)}`;
    expect(amplify(core, pair)).toBe(preparedInsert);

    const product = assemble([vector, preparedInsert], 40, true, [true, false]);
    expect(product.circular).toBe(true);
    expect(product.residues).toBe(`${vector}${core}`);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
    const openJunction = junctionBetween(product, 0, 1);
    expect(openJunction.length).toBe(40);
    expect(openJunction.sequence).toBe(trailing(vector, 40));
    const closure = junctionBetween(product, 1, 0);
    expect(closure.length).toBe(40);
    expect(closure.closure).toBe(true);
    expect(closure.sequence).toBe(leading(vector, 40));
  });
});

describe("VF06E: circular closure with a direct middle part versus linear free ends", () => {
  const first = block(120, 1003);
  const middle = block(100, 11003);
  const last = block(120, 21003);

  it("keeps every junction at 30 bp and closes last to first only on a circle", () => {
    expect(terminalOverlap(first, middle)).toBe(0);
    expect(terminalOverlap(middle, last)).toBe(0);
    expect(terminalOverlap(last, first)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [first, middle, last],
      requiredIndices: [0, 2],
      requestedShared: 30,
      circular: true,
    });
    expect(allocations).toEqual([allocation(0, 15, 30, 30), allocation(2, 30, 15, 30)]);

    const output = designRequiredOverlappingPrimerPairs(
      {
        sharedOverlapArms: arms([
          [0, 15, 30],
          [2, 30, 15],
        ]),
      },
      [dna(first), dna(middle), dna(last)],
      [0, 2],
    );
    expect(output.primers.map((pair) => pair.index)).toEqual([0, 2]);
    const pair0 = pairFor(output, 0);
    const pair2 = pairFor(output, 2);
    expectPair(pair0, first, trailing(last, 15), rc(leading(middle, 30)));
    expectPair(pair2, last, trailing(middle, 30), rc(leading(first, 15)));

    const preparedFirst = `${trailing(last, 15)}${first}${leading(middle, 30)}`;
    const preparedLast = `${trailing(middle, 30)}${last}${leading(first, 15)}`;
    expect(amplify(first, pair0)).toBe(preparedFirst);
    expect(amplify(last, pair2)).toBe(preparedLast);

    const parts = [preparedFirst, middle, preparedLast];
    const product = assemble(parts, 30, true);
    expect(product.residues).toBe(circularProduct(parts, [30, 30, 30]));
    expect(isRotation(product.residues, `${first}${middle}${last}`)).toBe(true);
    expect(junctionBetween(product, 0, 1).sequence).toBe(leading(middle, 30));
    expect(junctionBetween(product, 1, 2).sequence).toBe(trailing(middle, 30));
    const closure = junctionBetween(product, 2, 0);
    expect(closure.sequence).toBe(`${trailing(last, 15)}${leading(first, 15)}`);
    expect(closure.closure).toBe(true);
    expect(closure.length).toBe(30);
  });

  it("leaves both linear free ends untailed while the internal junction stays 30 bp", () => {
    const allocations = planSharedOverlapArms({
      fragments: [first, middle, last],
      requiredIndices: [0, 2],
      requestedShared: 30,
    });
    expect(allocations).toEqual([allocation(0, 0, 30, 30), allocation(2, 30, 0, 30)]);

    const output = designRequiredOverlappingPrimerPairs(
      {
        circularAssembly: false,
        sharedOverlapArms: arms([
          [0, 0, 30],
          [2, 30, 0],
        ]),
      },
      [dna(first), dna(middle), dna(last)],
      [0, 2],
    );
    const pair0 = pairFor(output, 0);
    const pair2 = pairFor(output, 2);
    expectPair(pair0, first, "", rc(leading(middle, 30)));
    expectPair(pair2, last, trailing(middle, 30), "");
    expect(pair0.forward.tail).toBe("");
    expect(pair2.reverse.tail).toBe("");

    const preparedFirst = `${first}${leading(middle, 30)}`;
    const preparedLast = `${trailing(middle, 30)}${last}`;
    expect(amplify(first, pair0)).toBe(preparedFirst);
    expect(amplify(last, pair2)).toBe(preparedLast);

    const parts = [preparedFirst, middle, preparedLast];
    const product = assemble(parts, 30, false);
    expect(product.circular).toBe(false);
    expect(product.residues).toBe(linearProduct(parts, [30, 30]));
    expect(product.residues).toBe(`${first}${middle}${last}`);
    expect(product.terminalJunctions).toHaveLength(2);
    expect(junctionBetween(product, 0, 1).length).toBe(30);
    expect(junctionBetween(product, 1, 2).length).toBe(30);
  });
});

describe("VF06E: orientation and reverse-complement fragments", () => {
  it("designs and assembles an input supplied on the reverse-complement strand", () => {
    const left = block(120, 1100);
    const rightSource = block(120, 11100);
    const rightReverse = rc(rightSource);
    expect(terminalOverlap(left, rightReverse)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [left, rightReverse],
      requiredIndices: [0, 1],
      requestedShared: 40,
    });
    expect(allocations).toEqual([allocation(0, 0, 20, 40), allocation(1, 20, 0, 40)]);

    const output = designRequiredOverlappingPrimerPairs(
      {
        circularAssembly: false,
        sharedOverlapArms: arms([
          [0, 0, 20],
          [1, 20, 0],
        ]),
      },
      [dna(left), dna(rightReverse)],
      [0, 1],
    );
    const pair0 = pairFor(output, 0);
    const pair1 = pairFor(output, 1);
    expectPair(pair0, left, "", rc(leading(rightReverse, 20)));
    expectPair(pair1, rightReverse, trailing(left, 20), "");
    // The reverse-complement part binds from its own 5' prefix, not the source.
    expect(rightReverse.startsWith(pair1.forward.bindingRegion)).toBe(true);
    expect(rightSource.startsWith(pair1.forward.bindingRegion)).toBe(false);

    const expectedPrepared = [
      `${left}${leading(rightReverse, 20)}`,
      `${trailing(left, 20)}${rightReverse}`,
    ];
    expect(amplify(left, pair0)).toBe(expectedPrepared[0]);
    expect(amplify(rightReverse, pair1)).toBe(expectedPrepared[1]);

    const product = assemble(expectedPrepared, 40, false);
    expect(product.residues).toBe(`${left}${rightReverse}`);
    expect(rc(product.residues)).toBe(`${rightSource}${rc(left)}`);
    expect(product.composition).toEqual([
      { fragment: 0, orientation: 1 },
      { fragment: 1, orientation: 1 },
    ]);
    expect(junctionBetween(product, 0, 1).sequence).toBe(
      `${trailing(left, 20)}${leading(rightReverse, 20)}`,
    );
  });
});

describe("VF06E: v1 per-primer arms stay separate from v2 shared targets", () => {
  it("reports an 80 bp junction when each primer carries a 40 bp arm", () => {
    const left = block(120, 1200);
    const right = block(120, 11200);
    expect(terminalOverlap(left, right)).toBe(0);

    const legacy = runOverlappingPrimerDesign(
      {
        circularAssembly: false,
        overlapLengthMin: 40,
        overlapLengthMax: 40,
        overlapLengthTarget: 40,
      },
      [dna(left), dna(right)],
    );
    const pair0 = pairFor(legacy, 0);
    const pair1 = pairFor(legacy, 1);
    expectPair(pair0, left, "", rc(leading(right, 40)));
    expectPair(pair1, right, trailing(left, 40), "");
    expect(pair0.forward.overlapLength).toBe(0);
    expect(pair0.reverse.overlapLength).toBe(40);
    expect(pair1.forward.overlapLength).toBe(40);
    expect(pair1.reverse.overlapLength).toBe(0);

    const expectedPrepared = [`${left}${leading(right, 40)}`, `${trailing(left, 40)}${right}`];
    expect(amplify(left, pair0)).toBe(expectedPrepared[0]);
    expect(amplify(right, pair1)).toBe(expectedPrepared[1]);

    const legacyProduct = assemble(expectedPrepared, 80, false);
    expect(legacyProduct.residues).toBe(`${left}${right}`);
    const legacyJunction = junctionBetween(legacyProduct, 0, 1);
    expect(legacyJunction.length).toBe(80);
    expect(legacyJunction.sequence).toBe(`${trailing(left, 40)}${leading(right, 40)}`);

    const shared = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: 40,
    });
    expect(shared).toEqual([allocation(0, 0, 20, 40), allocation(1, 20, 0, 40)]);
    const sharedPrepared = [`${left}${leading(right, 20)}`, `${trailing(left, 20)}${right}`];
    const sharedProduct = assemble(sharedPrepared, 40, false);
    const sharedJunction = junctionBetween(sharedProduct, 0, 1);
    expect(sharedJunction.length).toBe(40);
    expect(sharedJunction.sequence).toBe(`${trailing(left, 20)}${leading(right, 20)}`);
  });
});

describe("VF06E: named refusals and contract guards", () => {
  it("keeps direct/direct refusal named", () => {
    const shared17 = block(17, 1300);
    const directLeft = `${block(60, 11300)}${shared17}`;
    const directRight = `${shared17}${block(60, 21300)}`;
    const pcr = block(80, 21304);
    expect(terminalOverlap(directLeft, directRight)).toBe(17);
    expectRejection(
      () =>
        planSharedOverlapArms({
          fragments: [directLeft, directRight, pcr],
          requiredIndices: [2],
          requestedShared: 20,
        }),
      "science.overlapping-primer-design.shared-overlap-infeasible",
    );
  });

  it("keeps mutable-side capacity refusal named", () => {
    const left = block(19, 1312);
    const right = block(19, 11312);
    expect(terminalOverlap(left, right)).toBe(0);
    expectRejection(
      () =>
        planSharedOverlapArms({
          fragments: [left, right],
          requiredIndices: [0, 1],
          requestedShared: 40,
        }),
      "science.overlapping-primer-design.shared-overlap-infeasible",
    );
  });

  it("refuses conflicting circular and topology aliases", () => {
    const left = block(120, 1320);
    const right = block(120, 11320);
    for (const request of [
      { circular: false, topology: "circular" as const },
      { circular: true, topology: "linear" as const },
    ]) {
      expectRejection(
        () =>
          planSharedOverlapArms({
            fragments: [left, right],
            requiredIndices: [0, 1],
            requestedShared: 20,
            ...request,
          }),
        "science.overlapping-primer-design.invalid-shared-target",
      );
    }
  });

  it("refuses negative, repeated and out-of-range shared arm entries by name", () => {
    const left = block(120, 1331);
    const right = block(120, 11331);
    const inputs = [dna(left), dna(right)];
    const code = "science.overlapping-primer-design.invalid-parameters";
    for (const parameters of [
      { sharedOverlapArms: arms([[0, -1, 0]]) },
      { sharedOverlapArms: arms([[0, 0, -2]]) },
      {
        sharedOverlapArms: arms([
          [0, 0, 10],
          [0, 0, 10],
        ]),
      },
      { sharedOverlapArms: arms([[2, 0, 0]]) },
      { sharedOverlapArms: arms([[-1, 0, 0]]) },
    ]) {
      expectRejection(() => runOverlappingPrimerDesign(parameters, inputs), code);
      expectRejection(() => designRequiredOverlappingPrimerPairs(parameters, inputs, [0]), code);
    }
  });

  it("refuses a nonzero arm on a linear free end instead of silently dropping it", () => {
    const left = block(120, 1340);
    const right = block(120, 11340);
    const inputs = [dna(left), dna(right)];
    const code = "science.overlapping-primer-design.invalid-parameters";
    expectRejection(
      () =>
        runOverlappingPrimerDesign(
          { circularAssembly: false, sharedOverlapArms: arms([[0, 5, 0]]) },
          inputs,
        ),
      code,
    );
    expectRejection(
      () =>
        runOverlappingPrimerDesign(
          { circularAssembly: false, sharedOverlapArms: arms([[1, 0, 5]]) },
          inputs,
        ),
      code,
    );
  });
});
