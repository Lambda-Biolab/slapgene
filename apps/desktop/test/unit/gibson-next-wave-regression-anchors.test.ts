/**
 * Regression anchors — exact bases for the four documented synthetic assemblies.
 *
 * Independent derivation
 * ----------------------
 * Each anchor is recomputed here by plain slicing and concatenation of the
 * existing synthetic fixtures, which import no production planner. The four
 * documented molecules are:
 *
 *   1. 2,445 bp circular vector minus 89..796 (708 bp) -> 1,737 bp backbone,
 *      plus the 1,353 bp luc2 region -> 3,090 bp circular.
 *   2. 3,000 bp circular vector minus 901..1500 -> 2,400 bp backbone, plus an
 *      800 bp kept insert -> 3,200 bp circular; the insert amplicon is
 *      40 + 800 + 40 = 880 bp.
 *   3. linear 2,600 bp vector + 800 bp kept insert -> 3,400 bp linear.
 *   4. linear 1,800 bp vector + 500 bp + 600 bp kept inserts -> 2,900 bp linear.
 *
 * An existing independent oracle already proves each molecule:
 * `gibson-qa-arithmetic.test.ts` (anchor 1), `gibsonr2-oracle.test.ts`
 * (anchor 2) and `gibson-linear-qa-oracle.test.ts` (anchors 3 and 4). This file
 * re-states the exact strings so a fixture edit cannot drift silently; it does
 * not replace those production-level oracles.
 */
import { describe, expect, it } from "vitest";

import * as linear from "../fixtures/gibson-linear/experiment";
import * as parity from "../fixtures/gibson-parity/experiment";
import * as r2 from "../fixtures/gibsonr2/experiment";

describe("anchor 1: 2,445 - 708 -> 1,737 + 1,353 -> 3,090 circular", () => {
  it("recomputes the backbone, the luc2 region and the product by slicing", () => {
    const removed = parity.VECTOR_RESIDUES.slice(88, 796);
    const backbone = parity.VECTOR_RESIDUES.slice(796) + parity.VECTOR_RESIDUES.slice(0, 88);
    const luc2 = parity.INSERT_RESIDUES.slice(300, 1653);
    const product = `${backbone}${luc2}`;

    expect(removed).toHaveLength(708);
    expect(backbone).toHaveLength(1737);
    expect(luc2).toHaveLength(1353);
    expect(product).toHaveLength(3090);
    expect(parity.retainedBackbone()).toBe(backbone);
    expect(parity.luc2Region()).toBe(luc2);
    expect(parity.oracleProduct()).toBe(product);
    expect(parity.PRODUCT_LENGTH).toBe(3090);
    expect(parity.ORACLE_JUNCTIONS.map((junction) => junction.position)).toEqual([1737, 0]);
    expect(parity.ORACLE_JUNCTIONS.map((junction) => junction.overlap)).toEqual([40, 40]);
  });
});

describe("anchor 2: 2,400 + 800 -> 3,200 circle, 880 bp insert amplicon", () => {
  it("recomputes the 40 + 800 + 40 amplicon and the product by slicing", () => {
    const backbone = r2.VECTOR_RESIDUES.slice(1500) + r2.VECTOR_RESIDUES.slice(0, 900);
    const region = r2.INSERT_RESIDUES.slice(600, 1400);
    const amplicon = `${r2.vectorEndOverlap(backbone)}${region}${r2.vectorStartOverlap(backbone)}`;
    const product = `${backbone}${region}`;

    expect(backbone).toHaveLength(2400);
    expect(region).toHaveLength(800);
    expect(amplicon).toHaveLength(880);
    expect(product).toHaveLength(3200);
    expect(r2.BACKBONE).toBe(backbone);
    expect(r2.INSERT_REGION).toBe(region);
    expect(r2.INSERT_AMPLICON).toBe(amplicon);
    expect(r2.PRODUCT_RESIDUES).toBe(product);
    expect(r2.INSERT_AMPLICON_LENGTH).toBe(880);
    expect(r2.ORACLE_JUNCTIONS.map((junction) => junction.position)).toEqual([2400, 0]);
    expect(r2.ORACLE_JUNCTIONS.map((junction) => junction.overlap)).toEqual([40, 40]);
  });
});

describe("anchor 3: linear 2,600 + 800 -> 3,400", () => {
  it("recomputes the 800 bp kept insert and the linear product", () => {
    const region = linear.INSERT_RESIDUES.slice(600, 1400);
    const product = `${linear.VECTOR_RESIDUES}${region}`;

    expect(linear.VECTOR_RESIDUES).toHaveLength(2600);
    expect(region).toHaveLength(800);
    expect(product).toHaveLength(3400);
    expect(linear.INSERT_REGION).toBe(region);
    expect(linear.PRODUCT_RESIDUES).toBe(product);
    expect(linear.PRODUCT_LENGTH).toBe(3400);
    expect(linear.LINEAR_JUNCTIONS).toEqual([
      { position: 2600, overlap: 40, left: "GLIN_VEC_ann", right: "GLIN_INS_ann" },
    ]);
    expect(linear.CIRCULAR_JUNCTIONS).toHaveLength(2);
    expect(linear.CIRCULAR_JUNCTIONS[1]?.position).toBe(0);
  });
});

describe("anchor 4: linear 1,800 + 500 + 600 -> 2,900", () => {
  it("recomputes both kept inserts and the three-part linear product", () => {
    const keptB = linear.MULTI_B_RESIDUES.slice(200, 700);
    const keptC = linear.MULTI_C_RESIDUES.slice(300, 900);
    const product = `${linear.MULTI_VECTOR_RESIDUES}${keptB}${keptC}`;

    expect(linear.MULTI_VECTOR_RESIDUES).toHaveLength(1800);
    expect(keptB).toHaveLength(500);
    expect(keptC).toHaveLength(600);
    expect(product).toHaveLength(2900);
    expect(linear.MULTI_B_REGION).toBe(keptB);
    expect(linear.MULTI_C_REGION).toBe(keptC);
    expect(linear.MULTI_PRODUCT_RESIDUES).toBe(product);
    expect(linear.MULTI_PRODUCT_LENGTH).toBe(2900);
    // The second join is the actual 80 bp shared run, which ends at 2340; the
    // designed 40 bp tail at 2300 was the mislabel GP5 fixed.
    expect(linear.MULTI_JUNCTIONS.map((junction) => junction.position)).toEqual([1800, 2340]);
    expect(linear.MULTI_JUNCTIONS).toHaveLength(2);
  });
});
