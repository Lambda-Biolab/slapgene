/**
 * The arbitrary-replacement oracle's own checks, plus the cut-adjacent
 * homology guard that protects the annotation-resilience fixture.
 *
 * These assert the arithmetic the Electron spec depends on, so a broken oracle
 * cannot masquerade as a product defect: the inverse-PCR pair reproduces the
 * retained backbone byte for byte, the insert pair carries the vector's two
 * ends around exactly the kept region, the product closes once, and every
 * annotation lands at its clipped, exact or excluded product shape.
 *
 * The guard cases are behavioural: a vector whose arms adjacent to the cut
 * collide or leak into an insert must be reported, and a vector whose origin
 * and last bases collide (but whose cut arms are clean) must not be.
 */
import { describe, expect, it } from "vitest";

import {
  VECTOR_CUT as GBR_CUT,
  VECTOR_RESIDUES as GBR_RESIDUES,
  circularArm,
  fixtureConflicts as gibsonrFixtureConflicts,
  homologyConflictsFor,
} from "../fixtures/gibsonr/fixtures";
import {
  AMPLICON_SOURCE_TEXT,
  BACKBONE,
  HOMOLOGY_LENGTH,
  INSERT_AMPLICON,
  INSERT_AMPLICON_LENGTH,
  INS_EDGE_SPAN,
  INS_INSIDE_SPAN,
  INS_OUTSIDE_SPAN,
  INSERT_REGION,
  INSERT_RESIDUES,
  INS_SELECTED_SPAN,
  ORACLE_JUNCTIONS,
  PRODUCT_LENGTH,
  PRODUCT_RESIDUES,
  RETAINED_LENGTH,
  REMOVED_LENGTH,
  REMOVED_SPAN,
  SELECTED_LENGTH,
  SELECTED_SPAN,
  VEC_DROPPED_SPAN,
  VEC_EDGE_SPAN,
  VEC_MID_SPAN,
  VEC_TAIL_SPAN,
  VECTOR_LENGTH,
  VECTOR_RESIDUES,
  amplifyCircular,
  fixtureConflicts,
  grouped,
  insertProductSpan,
  insertProductSpans,
  occurrences,
  oracleInsertAmplicon,
  oracleInsertForward,
  oracleInsertReverse,
  oracleVectorForward,
  oracleVectorReverse,
  removedRegion,
  reverseComplement,
  spanText,
  vectorEndOverlap,
  vectorProductSpan,
  vectorProductSpans,
  vectorStartOverlap,
} from "../fixtures/gibsonr2/experiment";

describe("arbitrary-replacement fixture arithmetic", () => {
  it("declares no fixture conflict", () => {
    expect(fixtureConflicts()).toEqual([]);
  });

  it("is a 3,000 bp circle minus an interior 600 bp range", () => {
    expect(VECTOR_RESIDUES).toHaveLength(VECTOR_LENGTH);
    expect(VECTOR_LENGTH).toBe(3000);
    expect(REMOVED_SPAN).toEqual({ start: 900, end: 1500 });
    expect(REMOVED_LENGTH).toBe(600);
    expect(RETAINED_LENGTH).toBe(2400);
    // The range is interior: neither edge is the origin, and it is not the
    // whole molecule.
    expect(REMOVED_SPAN.start).toBeGreaterThan(0);
    expect(REMOVED_SPAN.end).toBeLessThan(VECTOR_LENGTH);
    expect(removedRegion()).toHaveLength(REMOVED_LENGTH);
    expect(BACKBONE).toBe(
      `${VECTOR_RESIDUES.slice(REMOVED_SPAN.end)}${VECTOR_RESIDUES.slice(0, REMOVED_SPAN.start)}`,
    );
    expect(BACKBONE).toHaveLength(RETAINED_LENGTH);
    // The removed bases are absent from the backbone byte for byte.
    expect(BACKBONE.includes(removedRegion())).toBe(false);
  });

  it("keeps an 800 bp interior region of a 2,000 bp linear insert", () => {
    expect(INSERT_RESIDUES).toHaveLength(2000);
    expect(SELECTED_SPAN).toEqual({ start: 600, end: 1400 });
    expect(SELECTED_LENGTH).toBe(800);
    expect(INSERT_REGION).toBe(INSERT_RESIDUES.slice(SELECTED_SPAN.start, SELECTED_SPAN.end));
    expect(INSERT_REGION.slice(0, 20)).toBe(INSERT_RESIDUES.slice(600, 620));
    expect(INSERT_REGION.slice(-20)).toBe(INSERT_RESIDUES.slice(1380, 1400));
    expect(INSERT_REGION).not.toBe(BACKBONE);
  });

  it("prints the amplified source span the fragment row shows", () => {
    expect(AMPLICON_SOURCE_TEXT).toBe("601..1400");
  });
});

describe("both PCR pairs on the original sources", () => {
  it("reproduces the retained backbone from the original circle at any annealing length", () => {
    for (const bindingLength of [18, 20, 22, 25, 30]) {
      const forward = oracleVectorForward(bindingLength);
      const reverse = oracleVectorReverse(bindingLength);
      // The vector pair has no synthetic tail and binds the two edges of the
      // replaced range on the top strand.
      expect(forward.tail).toBe("");
      expect(reverse.tail).toBe("");
      expect(forward.bindingStart).toBe(REMOVED_SPAN.end);
      expect(reverse.bindingStart).toBe(REMOVED_SPAN.start - bindingLength);
      expect(amplifyCircular(VECTOR_RESIDUES, forward, reverse)).toBe(BACKBONE);
    }
  });

  it("derives the insert tails from the retained backbone's own ends", () => {
    const endArm = vectorEndOverlap();
    const startArm = vectorStartOverlap();
    expect(endArm).toBe(BACKBONE.slice(-HOMOLOGY_LENGTH));
    expect(startArm).toBe(BACKBONE.slice(0, HOMOLOGY_LENGTH));
    expect(endArm).toHaveLength(HOMOLOGY_LENGTH);
    expect(startArm).toHaveLength(HOMOLOGY_LENGTH);
    expect(endArm).not.toBe(startArm);
    // Neither arm occurs inside the insert source, so the amplification cannot
    // anneal anywhere but the selected region's edges.
    expect(occurrences(INSERT_RESIDUES, endArm)).toBe(0);
    expect(occurrences(INSERT_RESIDUES, startArm)).toBe(0);

    for (const bindingLength of [18, 20, 22, 25]) {
      const forward = oracleInsertForward(bindingLength);
      const reverse = oracleInsertReverse(bindingLength);
      expect(forward.tail).toBe(endArm);
      expect(reverse.tail).toBe(reverseComplement(startArm));
      expect(forward.bindingStart).toBe(SELECTED_SPAN.start);
      expect(reverse.bindingStart).toBe(SELECTED_SPAN.end - bindingLength);
      expect(oracleInsertAmplicon(bindingLength)).toBe(INSERT_AMPLICON);
    }
  });

  it("amplifies the insert to 40 + 800 + 40 bases", () => {
    expect(INSERT_AMPLICON_LENGTH).toBe(880);
    expect(INSERT_AMPLICON).toHaveLength(INSERT_AMPLICON_LENGTH);
    expect(INSERT_AMPLICON).toBe(`${vectorEndOverlap()}${INSERT_REGION}${vectorStartOverlap()}`);
    expect(INSERT_AMPLICON.startsWith(vectorEndOverlap())).toBe(true);
    expect(INSERT_AMPLICON.endsWith(vectorStartOverlap())).toBe(true);
  });
});

describe("the exact circular product", () => {
  it("is the retained backbone followed by the kept insert region", () => {
    expect(PRODUCT_LENGTH).toBe(3200);
    expect(PRODUCT_RESIDUES).toHaveLength(PRODUCT_LENGTH);
    expect(PRODUCT_RESIDUES).toBe(`${BACKBONE}${INSERT_REGION}`);
    expect(PRODUCT_RESIDUES.slice(0, RETAINED_LENGTH)).toBe(BACKBONE);
    expect(PRODUCT_RESIDUES.slice(RETAINED_LENGTH)).toBe(INSERT_REGION);
  });

  it("counts each 40 bp junction once, at +2,400 and at +0", () => {
    expect(ORACLE_JUNCTIONS).toEqual([
      { position: 2400, overlap: 40, left: "vector", right: "insert" },
      { position: 0, overlap: 40, left: "insert", right: "vector" },
    ]);
    // Junction 1's shared bases are the backbone's suffix = the insert
    // amplicon's prefix.
    expect(PRODUCT_RESIDUES.slice(RETAINED_LENGTH - HOMOLOGY_LENGTH, RETAINED_LENGTH)).toBe(
      INSERT_AMPLICON.slice(0, HOMOLOGY_LENGTH),
    );
    // Junction 2's shared bases are the insert amplicon's suffix = the
    // backbone's prefix.
    expect(PRODUCT_RESIDUES.slice(0, HOMOLOGY_LENGTH)).toBe(
      INSERT_AMPLICON.slice(-HOMOLOGY_LENGTH),
    );
  });
});

describe("annotation geometry on the product", () => {
  it("excludes the vector feature wholly inside the replaced range", () => {
    expect(vectorProductSpans(VEC_DROPPED_SPAN)).toEqual([]);
    expect(VEC_DROPPED_SPAN).toEqual(REMOVED_SPAN);
  });

  it("clips the vector feature that crosses the kept boundary at 900", () => {
    // VEC_EDGE is [849, 1000): the kept piece is [849, 900), 51 bases at the
    // end of the backbone, immediately before the insert junction.
    expect(vectorProductSpan(VEC_EDGE_SPAN)).toEqual({ start: 2349, end: 2400 });
    expect(spanText(vectorProductSpan(VEC_EDGE_SPAN))).toBe("2349\u20132400");
    expect(2400 - 2349).toBeLessThan(VEC_EDGE_SPAN.end - VEC_EDGE_SPAN.start);
  });

  it("keeps the exact vector features in both kept arcs", () => {
    expect(vectorProductSpan(VEC_MID_SPAN)).toEqual({ start: 500, end: 600 });
    expect(vectorProductSpan(VEC_TAIL_SPAN)).toEqual({ start: 1600, end: 1700 });
    // Both ends of a kept feature move by the same rotation, so the length is
    // preserved.
    for (const span of [VEC_MID_SPAN, VEC_TAIL_SPAN]) {
      const product = vectorProductSpan(span);
      expect(product.end - product.start).toBe(span.end - span.start);
    }
  });

  it("excludes the insert feature wholly outside the kept region", () => {
    expect(insertProductSpans(INS_OUTSIDE_SPAN)).toEqual([]);
  });

  it("clips the insert feature that crosses the kept region's left edge", () => {
    // INS_EDGE is [500, 700): the kept piece is [600, 700), 100 bases at the
    // insert junction.
    expect(INS_EDGE_SPAN).toEqual({ start: 500, end: 700 });
    expect(insertProductSpan(INS_EDGE_SPAN)).toEqual({ start: 2400, end: 2500 });
    expect(INS_SELECTED_SPAN).toEqual(SELECTED_SPAN);
    expect(insertProductSpan(INS_SELECTED_SPAN)).toEqual({ start: 2400, end: 3200 });
    expect(insertProductSpan(INS_INSIDE_SPAN)).toEqual({ start: 2700, end: 3000 });
    expect(3000 - 2700).toBe(INS_INSIDE_SPAN.end - INS_INSIDE_SPAN.start);
  });

  it("carries four exact features, two clipped partials and two exclusions", () => {
    const exact = [
      vectorProductSpan(VEC_MID_SPAN),
      vectorProductSpan(VEC_TAIL_SPAN),
      insertProductSpan(INS_SELECTED_SPAN),
      insertProductSpan(INS_INSIDE_SPAN),
    ];
    const partial = [vectorProductSpan(VEC_EDGE_SPAN), insertProductSpan(INS_EDGE_SPAN)];
    const excluded = [vectorProductSpans(VEC_DROPPED_SPAN), insertProductSpans(INS_OUTSIDE_SPAN)];
    expect(exact).toHaveLength(4);
    expect(partial).toHaveLength(2);
    expect(excluded.every((spans) => spans.length === 0)).toBe(true);
    for (const span of [...exact, ...partial]) {
      expect(span.start).toBeGreaterThanOrEqual(0);
      expect(span.end).toBeLessThanOrEqual(PRODUCT_LENGTH);
      expect(span.start).toBeLessThan(span.end);
    }
  });
});

describe("cut-adjacent terminal-homology guard", () => {
  /** A clean circular molecule: length 400, cut at 100, unique arms. */
  const vector = (() => {
    const bases = "ACGT";
    let state = 0x00c0_ffee;
    let residues = "";
    while (residues.length < 400) {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      residues += bases.charAt((state >>> 16) & 3);
    }
    return residues;
  })();
  const cut = 100;
  const guard = (
    overrides: { vector?: string; inserts?: readonly string[] } = {},
  ): readonly string[] =>
    homologyConflictsFor({
      vector: overrides.vector ?? vector,
      cut,
      inserts: overrides.inserts ?? [],
    });

  it("accepts a molecule whose cut-adjacent arms are unique and unused elsewhere", () => {
    expect(guard()).toEqual([]);
    expect(new Set([circularArm(vector, cut, 40), circularArm(vector, cut - 40, 40)]).size).toBe(2);
  });

  it("reports a cut-adjacent start arm that occurs twice in the vector", () => {
    const startArm = circularArm(vector, cut, HOMOLOGY_LENGTH);
    const conflicts = guard({ vector: `${vector}${startArm}` });
    expect(conflicts).toContain("the vector start arm is not unique in the vector");
  });

  it("reports a cut-adjacent end arm that occurs in an insert", () => {
    const endArm = circularArm(vector, cut - HOMOLOGY_LENGTH, HOMOLOGY_LENGTH);
    const conflicts = guard({ inserts: [endArm] });
    expect(conflicts).toContain("the vector end arm occurs in an insert");
  });

  it("ignores a collision at the molecule's origin and last base", () => {
    // The old guard checked V[0..40) and V[-40..); this molecule repeats the
    // origin arm and leaks it into the insert, while both arms adjacent to the
    // cut stay clean.
    const originArm = vector.slice(0, HOMOLOGY_LENGTH);
    const dirty = `${vector}${originArm}`;
    expect(occurrences(dirty, originArm)).toBeGreaterThan(1);
    expect(guard({ vector: dirty, inserts: [originArm] })).toEqual([]);
  });

  it("keeps the accepted annotation-resilience fixture free of guard conflicts", () => {
    // The fixture's own cut is a single SmaI linearization, and its guard must
    // still accept the molecules the Electron spec assembles.
    expect(gibsonrFixtureConflicts()).toEqual([]);
    expect(circularArm(GBR_RESIDUES, GBR_CUT, 40)).not.toBe(
      circularArm(GBR_RESIDUES, GBR_CUT - 40, 40),
    );
  });
});

describe("UI number formatting helpers", () => {
  it("groups thousands the way the tables do", () => {
    expect(grouped(3200)).toBe("3,200");
    expect(grouped(PRODUCT_LENGTH)).toBe("3,200");
  });
});
