/**
 * CU06 existing-ends follow-up: `runCloningLigationWithJunctions` reports the
 * prepared-end metadata of the joins its own compatibility check validated,
 * collected inside the same success loop, while `runCloningLigation` keeps its
 * exact serialized result.
 *
 * Every expectation here is a literal prepared end or a measured offset read
 * back from the operation's own answer; nothing recomputes chemistry, infers
 * compatibility or attributes an enzyme. The fixtures are the same generic
 * literal fragments the handler conformance suite uses; no new sequence data.
 */
import { describe, expect, it } from "vitest";

import {
  runCloningLigation,
  runCloningLigationWithJunctions,
  ScienceHandlerRejection,
  type DnaEnd,
  type LigationFragment,
  type LigationParameters,
} from "../src/index.js";

const BLUNT: DnaEnd = { kind: "blunt", sequence: "" };
const AATT: DnaEnd = { kind: "5'", sequence: "AATT" };

function fragment(residues: string, leftEnd: DnaEnd, rightEnd: DnaEnd): LigationFragment {
  return { residues, leftEnd, rightEnd };
}

function rejectionCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) return error.code;
    throw error;
  }
  throw new Error("expected a rejection");
}

describe("runCloningLigation output contract", () => {
  it("keeps the serialized result for a linear pair", () => {
    const parameters: LigationParameters = {
      fragments: [fragment("AAAA", BLUNT, AATT), fragment("TTTT", AATT, BLUNT)],
      circular: false,
    };
    expect(runCloningLigation(parameters)).toEqual({
      product: "AAAATTTT",
      length: 8,
      topology: "linear",
      junctions: [4],
    });
  });

  it("keeps the serialized result for the single-fragment circular closure", () => {
    const parameters: LigationParameters = {
      fragments: [fragment("AATTCCCC", AATT, AATT)],
      circular: true,
    };
    expect(runCloningLigation(parameters)).toEqual({
      product: "AATTCCCC",
      length: 8,
      topology: "circular",
      junctions: [],
    });
  });
});

describe("runCloningLigationWithJunctions", () => {
  it("returns byte-identical output to runCloningLigation", () => {
    const linear: LigationParameters = {
      fragments: [fragment("AAAA", BLUNT, AATT), fragment("TTTT", AATT, BLUNT)],
      circular: false,
    };
    const circular: LigationParameters = {
      fragments: [fragment("AAAA", AATT, AATT), fragment("TTTT", AATT, AATT)],
      circular: true,
    };
    const closure: LigationParameters = {
      fragments: [fragment("AATTCCCC", AATT, AATT)],
      circular: true,
    };
    for (const parameters of [linear, circular, closure]) {
      expect(runCloningLigationWithJunctions(parameters).output).toEqual(
        runCloningLigation(parameters),
      );
    }
  });

  it("reports the internal join of a linear pair with its measured offset", () => {
    const parameters: LigationParameters = {
      fragments: [fragment("AAAA", BLUNT, AATT), fragment("TTTT", AATT, BLUNT)],
      circular: false,
    };
    const result = runCloningLigationWithJunctions(parameters);
    expect(result.junctionEnds).toEqual([
      {
        // The right end of the left fragment and the left end of the right fragment.
        leftEnd: AATT,
        rightEnd: AATT,
        closing: false,
        // The measured offset is exactly the offset the operation published.
        offset: result.output.junctions[0],
      },
    ]);
    expect(result.junctionEnds[0]?.offset).toBe(4);
  });

  it("reports the internal join and the explicit circular closing join", () => {
    const parameters: LigationParameters = {
      fragments: [fragment("AAAA", AATT, AATT), fragment("TTTT", AATT, AATT)],
      circular: true,
    };
    const result = runCloningLigationWithJunctions(parameters);
    expect(result.junctionEnds).toEqual([
      { leftEnd: AATT, rightEnd: AATT, closing: false, offset: 4 },
      // The closing join (last fragment back to first) is explicit, no offset.
      { leftEnd: AATT, rightEnd: AATT, closing: true, offset: null },
    ]);
    // The operation still publishes only the internal offset; the invariant holds.
    expect(result.output.junctions).toEqual([4]);
  });

  it("reports the single-fragment circular closure with no offset", () => {
    const parameters: LigationParameters = {
      fragments: [fragment("AATTCCCC", AATT, AATT)],
      circular: true,
    };
    const result = runCloningLigationWithJunctions(parameters);
    expect(result.junctionEnds).toEqual([
      { leftEnd: AATT, rightEnd: AATT, closing: true, offset: null },
    ]);
    expect(result.output.junctions).toEqual([]);
  });

  it("carries each prepared end by identity without inventing chemistry", () => {
    // Distinct, compatible overhangs so an identity leak would be visible.
    const leftRight: DnaEnd = { kind: "5'", sequence: "AGGT" };
    const rightLeft: DnaEnd = { kind: "5'", sequence: "ACCT" };
    const parameters: LigationParameters = {
      fragments: [fragment("AA", BLUNT, leftRight), fragment("CC", rightLeft, BLUNT)],
      circular: false,
    };
    const [join] = runCloningLigationWithJunctions(parameters).junctionEnds;
    expect(join?.leftEnd).toBe(leftRight);
    expect(join?.rightEnd).toBe(rightLeft);
    // No compatibility verdict and no enzyme attribution is carried.
    expect(Object.keys(join ?? {}).sort()).toEqual(["closing", "leftEnd", "offset", "rightEnd"]);
  });

  it("refuses an incompatible join with the same code as the public handler", () => {
    const parameters: LigationParameters = {
      fragments: [fragment("AAAA", BLUNT, AATT), fragment("CCCC", BLUNT, BLUNT)],
      circular: false,
    };
    const withJunctions = rejectionCode(() => runCloningLigationWithJunctions(parameters));
    const publicHandler = rejectionCode(() => runCloningLigation(parameters));
    expect(withJunctions).toBe("science.ligation.incompatible-ends");
    expect(publicHandler).toBe(withJunctions);
  });
});
