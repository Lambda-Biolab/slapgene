/**
 * R1 — shared-overlap allocation over real physical adjacencies.
 *
 * Every expected residue string below is built by local ACGT arithmetic and
 * explicit slicing; none is copied from `planSharedOverlapArms`. The local
 * `terminalOverlap` is an independent longest-suffix/prefix oracle, so a test
 * derives the prepared residues the arms imply and checks the actual shared
 * junction length, not just the allocator's reported number.
 */
import { describe, expect, it } from "vitest";

import { ScienceHandlerRejection, planSharedOverlapArms } from "../src/index.js";

const BASES = ["A", "C", "G", "T"] as const;

/** Independent deterministic residues, separate from any production helper. */
function block(length: number, seed: number): string {
  let state = seed >>> 0;
  let residues = "";
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    residues += BASES[(state >>> 16) & 3] ?? "A";
  }
  return residues;
}

/** Independent Watson-Crick reverse complement. */
function rc(residues: string): string {
  const complement: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };
  return [...residues]
    .reverse()
    .map((base) => complement[base] ?? "N")
    .join("");
}

/** Longest suffix of `left` equal to a prefix of `right`. */
function terminalOverlap(left: string, right: string): number {
  for (let length = Math.min(left.length, right.length); length > 0; length -= 1) {
    if (left.slice(left.length - length) === right.slice(0, length)) return length;
  }
  return 0;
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

/** Prepared top strand: forward tail from the previous part, reverse tail from the next. */
function prepared(
  part: string,
  previous: string,
  forwardArm: number,
  next: string,
  reverseArm: number,
): string {
  const forwardTail = previous.slice(previous.length - forwardArm);
  const reverseTail = next.slice(0, reverseArm);
  return `${forwardArm === 0 ? "" : forwardTail}${part}${reverseArm === 0 ? "" : reverseTail}`;
}

describe("R1: PCR/PCR junctions", () => {
  it("splits an even target across two PCR parts with no native homology", () => {
    const left = block(120, 201);
    const right = block(120, 202);
    expect(terminalOverlap(left, right)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: 40,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 0, forwardArm: 0, reverseArm: 20, achievedShared: 40 },
      { fragmentIndex: 1, forwardArm: 20, reverseArm: 0, achievedShared: 40 },
    ]);
    const leftPrepared = left + right.slice(0, 20);
    const rightPrepared = left.slice(left.length - 20) + right;
    expect(terminalOverlap(leftPrepared, rightPrepared)).toBe(40);
  });

  it("allows the odd base on the upstream PCR side", () => {
    const left = block(120, 210);
    const right = block(120, 211);
    expect(terminalOverlap(left, right)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: 41,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 0, forwardArm: 0, reverseArm: 21, achievedShared: 41 },
      { fragmentIndex: 1, forwardArm: 20, reverseArm: 0, achievedShared: 41 },
    ]);
    const leftPrepared = left + right.slice(0, 21);
    const rightPrepared = left.slice(left.length - 20) + right;
    expect(terminalOverlap(leftPrepared, rightPrepared)).toBe(41);
  });

  it("allocates asymmetrically when the downstream donor is short", () => {
    const short = block(10, 205);
    const long = block(120, 206);
    expect(terminalOverlap(short, long)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [short, long],
      requiredIndices: [0, 1],
      requestedShared: 40,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 0, forwardArm: 0, reverseArm: 30, achievedShared: 40 },
      { fragmentIndex: 1, forwardArm: 10, reverseArm: 0, achievedShared: 40 },
    ]);
    const shortPrepared = short + long.slice(0, 30);
    const longPrepared = short.slice(short.length - 10) + long;
    expect(terminalOverlap(shortPrepared, longPrepared)).toBe(40);
  });

  it("keeps native homology longer than the target and adds no arms", () => {
    const homology = block(40, 207);
    const left = `${block(80, 208)}${homology}`;
    const right = `${homology}${block(80, 209)}`;
    expect(terminalOverlap(left, right)).toBe(40);

    const allocations = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: 20,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 0, forwardArm: 0, reverseArm: 0, achievedShared: 40 },
      { fragmentIndex: 1, forwardArm: 0, reverseArm: 0, achievedShared: 40 },
    ]);
    expect(
      terminalOverlap(prepared(left, left, 0, right, 0), prepared(right, left, 0, right, 0)),
    ).toBe(40);
  });

  it("adds the whole target when native homology covers only part of it", () => {
    const homology = block(4, 900);
    const left = `${block(80, 901)}${homology}`;
    const right = `${homology}${block(80, 902)}`;
    expect(terminalOverlap(left, right)).toBe(4);

    const allocations = planSharedOverlapArms({
      fragments: [left, right],
      requiredIndices: [0, 1],
      requestedShared: 40,
    });

    // Native homology is inside the requested shared span, not additional to
    // it: the two arms must total 40, not 40 - 4. The local `prepared` helper
    // then proves the actual terminal overlap, not just the reported number.
    expect(allocations[0]?.reverseArm).toBe(20);
    expect(allocations[1]?.forwardArm).toBe(20);
    expect(
      terminalOverlap(
        prepared(left, left, 0, right, allocations[0]?.reverseArm ?? 0),
        prepared(right, left, allocations[1]?.forwardArm ?? 0, right, 0),
      ),
    ).toBe(40);
  });
});

describe("R1: a single PCR part beside direct DNA", () => {
  it("puts the whole missing overlap on the PCR forward primer", () => {
    const direct = block(120, 301);
    const pcr = block(120, 302);
    expect(terminalOverlap(direct, pcr)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [direct, pcr],
      requiredIndices: [1],
      requestedShared: 40,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 1, forwardArm: 40, reverseArm: 0, achievedShared: 40 },
    ]);
    const pcrPrepared = direct.slice(direct.length - 40) + pcr;
    expect(terminalOverlap(direct, pcrPrepared)).toBe(40);
    expect(direct).toBe(block(120, 301));
  });

  it("puts the whole missing overlap on the PCR reverse primer", () => {
    const pcr = block(120, 303);
    const direct = block(120, 304);
    expect(terminalOverlap(pcr, direct)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [pcr, direct],
      requiredIndices: [0],
      requestedShared: 40,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 0, forwardArm: 0, reverseArm: 40, achievedShared: 40 },
    ]);
    const pcrPrepared = pcr + direct.slice(0, 40);
    expect(terminalOverlap(pcrPrepared, direct)).toBe(40);
  });

  it("works when the PCR part is supplied on the opposite strand", () => {
    const homology = block(40, 305);
    const direct = `${block(60, 306)}${homology}`;
    const pcrMinus = rc(`${homology}${block(80, 307)}`);
    expect(terminalOverlap(direct, pcrMinus)).toBe(0);

    const allocations = planSharedOverlapArms({
      fragments: [direct, pcrMinus],
      requiredIndices: [1],
      requestedShared: 40,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 1, forwardArm: 40, reverseArm: 0, achievedShared: 40 },
    ]);
    // The minus-strand primer carries rc(homology); the prepared top strand carries homology.
    expect(rc(direct.slice(direct.length - 40))).toBe(rc(homology));
    expect(terminalOverlap(direct, `${homology}${pcrMinus}`)).toBe(40);
  });

  it("refuses by name when the direct neighbour cannot supply the missing bases", () => {
    const shortDirect = block(10, 308);
    const pcr = block(80, 309);
    expect(terminalOverlap(shortDirect, pcr)).toBe(1);

    expectRejection(
      () =>
        planSharedOverlapArms({
          fragments: [shortDirect, pcr],
          requiredIndices: [1],
          requestedShared: 20,
        }),
      "science.overlapping-primer-design.shared-overlap-infeasible",
    );
  });
});

describe("R1: linear free ends and circular closure", () => {
  const first = block(100, 600);
  const middle = block(100, 601);
  const last = block(100, 602);

  it("leaves both linear ends free", () => {
    expect(terminalOverlap(first, middle)).toBe(0);
    expect(terminalOverlap(middle, last)).toBe(0);
    expect(terminalOverlap(last, first)).toBe(0);
    const allocations = planSharedOverlapArms({
      fragments: [first, middle, last],
      requiredIndices: [0, 2],
      requestedShared: 30,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 0, forwardArm: 0, reverseArm: 30, achievedShared: 30 },
      { fragmentIndex: 2, forwardArm: 30, reverseArm: 0, achievedShared: 30 },
    ]);
    expect(terminalOverlap(first + middle.slice(0, 30), middle)).toBe(30);
    expect(terminalOverlap(middle, middle.slice(middle.length - 30) + last)).toBe(30);
  });

  it("adds the closing join only for a circular request", () => {
    const allocations = planSharedOverlapArms({
      fragments: [first, middle, last],
      requiredIndices: [0, 2],
      requestedShared: 30,
      circular: true,
    });

    expect(allocations).toEqual([
      { fragmentIndex: 0, forwardArm: 15, reverseArm: 30, achievedShared: 30 },
      { fragmentIndex: 2, forwardArm: 30, reverseArm: 15, achievedShared: 30 },
    ]);
    const lastPrepared = middle.slice(middle.length - 30) + last + first.slice(0, 15);
    const firstPrepared = last.slice(last.length - 15) + first + middle.slice(0, 30);
    expect(terminalOverlap(lastPrepared, firstPrepared)).toBe(30);
  });

  it("accepts a topology alias for the circular request", () => {
    const allocations = planSharedOverlapArms({
      fragments: [first, middle, last],
      requiredIndices: [0, 2],
      requestedShared: 30,
      topology: "circular",
    });
    expect(allocations[0]?.forwardArm).toBe(15);
    expect(allocations[1]?.reverseArm).toBe(15);
  });
});

describe("R1: direct/direct retained constraint and request validation", () => {
  const shared17 = block(17, 501);
  const directLeft = `${block(60, 502)}${shared17}`;
  const directRight = `${shared17}${block(60, 503)}`;
  const pcr = block(80, 504);

  it("refuses 20 bp over a 17 bp direct/direct join even with a remote PCR part", () => {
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

  it("accepts 17 bp at the native direct/direct limit and arms the PCR part", () => {
    const allocations = planSharedOverlapArms({
      fragments: [directLeft, directRight, pcr],
      requiredIndices: [2],
      requestedShared: 17,
    });
    expect(allocations).toEqual([
      { fragmentIndex: 2, forwardArm: 17, reverseArm: 0, achievedShared: 17 },
    ]);
    expect(terminalOverlap(directRight, directRight.slice(directRight.length - 17) + pcr)).toBe(17);
  });

  it("refuses an empty or malformed target list, as before", () => {
    const parts = [block(80, 601), block(80, 602)];
    expectRejection(
      () => planSharedOverlapArms({ fragments: parts, requiredIndices: [], requestedShared: 20 }),
      "science.overlapping-primer-design.invalid-shared-target",
    );
    expectRejection(
      () =>
        planSharedOverlapArms({ fragments: parts, requiredIndices: [0, 0], requestedShared: 20 }),
      "science.overlapping-primer-design.invalid-shared-target",
    );
    expectRejection(
      () => planSharedOverlapArms({ fragments: parts, requiredIndices: [0], requestedShared: 0 }),
      "science.overlapping-primer-design.invalid-shared-target",
    );
  });
});
