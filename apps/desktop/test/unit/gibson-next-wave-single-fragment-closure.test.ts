/**
 * GP11 — a single linear fragment closes through its unique direct terminal
 * repeat, and the closing overlap is counted once.
 *
 * Independent derivation
 * ----------------------
 * The fixture fragment is three plain concatenations:
 *
 *   repeat = generatedResidues(24)                     R
 *   middle = generatedResidues(30)                     M
 *   linear = R + M + R                                 78 bp
 *
 * The only admissible closing length at or above the 20-base default is 24:
 * the fragment's last 24 bases equal its first 24 bases, and no longer or
 * shorter suffix/prefix pair (other than the whole fragment, which the closure
 * rule excludes) matches. Closing therefore removes exactly one repeat from the
 * end of the concatenation:
 *
 *   product  = linear.slice(0, 78 - 24) = R + M        54 bp
 *   closing  = R                                       24 bp, counted once
 *
 * The product start carries the repeat the closing join keeps, and the product
 * past it is the middle, so the repeat is not present twice. A fragment with no
 * such repeat refuses as `no-closure`; a fragment that closes through two
 * repeats refuses as `ambiguous-closure` instead of selecting one.
 */
import { describe, expect, it } from "vitest";

import { closeSingleFragment } from "@slapgene/science";

import {
  AMBIGUOUS_LINEAR,
  AMBIGUOUS_REPEAT,
  CLOSURE_LINEAR,
  CLOSURE_MIDDLE,
  CLOSURE_PRODUCT,
  CLOSURE_REPEAT,
  NON_CLOSING_LINEAR,
  terminalHomologyLengths,
} from "../fixtures/gibson-next-wave/experiment";

function expectRefusal(outcome: ReturnType<typeof closeSingleFragment>, reason: string): void {
  expect(outcome.ok).toBe(false);
  if (outcome.ok) throw new Error("expected a refusal");
  expect(outcome.code).toBe(`science.fragment-closure.${reason}`);
  expect(outcome).not.toHaveProperty("product");
}

describe("GP11 single-fragment closure fixture", () => {
  it("has exactly one admissible closing repeat at the 20-base default", () => {
    expect(CLOSURE_REPEAT).toHaveLength(24);
    expect(CLOSURE_MIDDLE).toHaveLength(30);
    expect(CLOSURE_LINEAR).toHaveLength(78);
    expect(CLOSURE_PRODUCT).toHaveLength(54);
    expect(CLOSURE_LINEAR).toBe(`${CLOSURE_REPEAT}${CLOSURE_MIDDLE}${CLOSURE_REPEAT}`);

    // The independent suffix/prefix test lists the whole fragment and the
    // 24-base repeat; the closure rule excludes the whole fragment.
    const homology = terminalHomologyLengths(CLOSURE_LINEAR, CLOSURE_LINEAR, 1);
    expect(homology).toEqual([CLOSURE_LINEAR.length, 24]);
    expect(homology.filter((length) => length < CLOSURE_LINEAR.length)).toEqual([24]);
  });
});

describe("GP11 closeSingleFragment", () => {
  it("closes the unique repeat and counts the overlap once", () => {
    const outcome = closeSingleFragment({ residues: CLOSURE_LINEAR, overlap: 20 });
    expect(outcome.ok, outcome.ok ? "closed" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    const product = outcome.product;

    // Plain slicing of the fixture: the fragment minus its trailing repeat.
    expect(product.residues).toBe(CLOSURE_LINEAR.slice(0, CLOSURE_LINEAR.length - 24));
    expect(product.residues).toBe(CLOSURE_PRODUCT);
    expect(product.residues).toHaveLength(54);
    expect(product.residues.slice(0, 24)).toBe(CLOSURE_REPEAT);
    expect(product.residues.slice(24)).toBe(CLOSURE_MIDDLE);
    expect(product.circular).toBe(true);
    expect(product.composition).toEqual([{ fragment: 0, orientation: 1 }]);

    // The one kept run is the whole product; no residue is written twice.
    expect(product.contributions).toEqual([
      {
        fragment: 0,
        orientation: 1,
        sourceStart: 0,
        sourceEnd: 54,
        productStart: 0,
        productEnd: 54,
      },
    ]);

    // One closing junction: the trailing 24 determine the leading 24.
    expect(product.terminalJunctions).toHaveLength(1);
    const closing = product.terminalJunctions[0];
    expect(closing).toBeDefined();
    if (closing === undefined) return;
    expect(closing.closure).toBe(true);
    expect(closing.length).toBe(24);
    expect(closing.sequence).toBe(CLOSURE_REPEAT);
    expect(closing.left).toEqual({ fragment: 0, orientation: 1, start: 54, end: 78 });
    expect(closing.right).toEqual({ fragment: 0, orientation: 1, start: 0, end: 24 });
    expect(closing.productWindows).toEqual([{ start: 0, end: 24 }]);
  });

  it("refuses a fragment with no terminal repeat by name", () => {
    expect(NON_CLOSING_LINEAR).toHaveLength(48);
    // Independently: no suffix of the fragment matches its prefix at any length
    // at or above the default 20, once the whole-fragment identity is excluded.
    expect(
      terminalHomologyLengths(NON_CLOSING_LINEAR, NON_CLOSING_LINEAR, 20).filter(
        (length) => length < NON_CLOSING_LINEAR.length,
      ),
    ).toEqual([]);
    expectRefusal(closeSingleFragment({ residues: NON_CLOSING_LINEAR }), "no-closure");
  });

  it("refuses an ambiguous closure instead of selecting one repeat", () => {
    // Two 12-base units at each end give a 24-base and a 12-base match.
    expect(AMBIGUOUS_LINEAR.length).toBe(56);
    const matches = terminalHomologyLengths(AMBIGUOUS_LINEAR, AMBIGUOUS_LINEAR, 10);
    expect(matches).toContain(24);
    expect(matches).toContain(AMBIGUOUS_REPEAT.length);

    const outcome = closeSingleFragment({ residues: AMBIGUOUS_LINEAR, overlap: 10 });
    expectRefusal(outcome, "ambiguous-closure");
    if (outcome.ok) return;
    expect(outcome.message).toContain("24, 12");
  });
});
