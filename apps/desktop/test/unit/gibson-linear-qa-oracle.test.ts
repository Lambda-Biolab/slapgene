/**
 * Independent oracle checks for the linear Gibson acceptance fixtures.
 *
 * This file imports no production module: the fixtures' slices, concatenation
 * and reverse complements are recomputed here by hand and compared with the
 * values the E2E specs assert. It is the guard that a fixture edit cannot
 * silently change an expected product, junction or primer.
 */
import { describe, expect, it } from "vitest";

import {
  AMBIG_LINEAR_LENGTHS,
  AMBIG_LONG_OVERLAP,
  AMBIG_SHORT_OVERLAP,
  AMBIGUOUS_REFUSAL_INSERT,
  AMBIGUOUS_SPAN,
  CIRCULAR_JUNCTIONS,
  HOMOLOGY_LENGTH,
  INSERT_AMPLICON,
  INSERT_AMPLICON_LENGTH,
  INSERT_KEPT_LENGTH,
  INSERT_REGION,
  INSERT_RESIDUES,
  INSERT_SPAN,
  INS_EDGE_SPAN,
  INS_REGION_SPAN,
  LINEAR_JUNCTIONS,
  MULTI_B_KEPT_LENGTH,
  MULTI_B_REGION,
  MULTI_C_KEPT_LENGTH,
  MULTI_C_REGION,
  MULTI_JUNCTIONS,
  MULTI_PRODUCT_LENGTH,
  MULTI_PRODUCT_RESIDUES,
  MULTI_VECTOR_LENGTH,
  ORIENTATION_INSERT,
  ORIENTATION_VECTOR,
  PRODUCT_LENGTH,
  PRODUCT_RESIDUES,
  SHORT_OVERLAP,
  VECTOR_LENGTH,
  VECTOR_RESIDUES,
  fixtureConflicts,
  insertPrimerProductSpan,
  insertProductSpan,
  occurrences,
  oracleCircularInsertReverse,
  oracleInsertAmplicon,
  oracleInsertForward,
  oracleInsertReverse,
  oracleVectorAmplicon,
  oracleVectorForward,
  oracleVectorReverse,
  multiBAmplicon,
  multiBForward,
  multiBReverse,
  multiCAmplicon,
  multiCForward,
  multiCReverse,
  reverseComplement,
  sourceSpanText,
  vectorEndArm,
  vectorStartArm,
} from "../fixtures/gibson-linear/experiment";

describe("linear Gibson fixtures", () => {
  it("has no internally contradictory geometry", () => {
    expect(fixtureConflicts()).toEqual([]);
  });

  it("builds the two-part linear product from plain slices", () => {
    expect(VECTOR_RESIDUES).toHaveLength(VECTOR_LENGTH);
    expect(INSERT_RESIDUES).toHaveLength(2000);
    expect(INSERT_SPAN).toEqual({ start: 600, end: 1400 });
    expect(INSERT_REGION).toBe(`${INSERT_RESIDUES.slice(600, 1400)}`);
    expect(INSERT_REGION).toHaveLength(INSERT_KEPT_LENGTH);
    expect(PRODUCT_RESIDUES).toBe(`${VECTOR_RESIDUES}${INSERT_REGION}`);
    expect(PRODUCT_RESIDUES).toHaveLength(PRODUCT_LENGTH);
    expect(PRODUCT_LENGTH).toBe(3400);
    expect(LINEAR_JUNCTIONS).toEqual([
      { position: 2600, overlap: 40, left: "GLIN_VEC_ann", right: "GLIN_INS_ann" },
    ]);
    expect(CIRCULAR_JUNCTIONS).toHaveLength(2);
    expect(CIRCULAR_JUNCTIONS[1]).toEqual({
      position: 0,
      overlap: 40,
      left: "GLIN_INS_ann",
      right: "GLIN_VEC_ann",
    });
  });

  it("keeps each 40 bp junction arm unique and on one side only", () => {
    const arm = vectorEndArm();
    expect(arm).toHaveLength(HOMOLOGY_LENGTH);
    expect(occurrences(VECTOR_RESIDUES, arm)).toBe(1);
    expect(occurrences(INSERT_RESIDUES, arm)).toBe(0);
    // The insert's own end cannot close a circle by accident under the linear
    // design: it does not equal the vector's start arm.
    expect(INSERT_REGION.slice(-HOMOLOGY_LENGTH)).not.toBe(vectorStartArm());
  });

  it("derives every linear primer from the original source", () => {
    const length = 22;
    const vectorForward = oracleVectorForward(length);
    const vectorReverse = oracleVectorReverse(length);
    expect(vectorForward.sequence).toBe(VECTOR_RESIDUES.slice(0, length));
    expect(vectorForward.tail).toBe("");
    expect(vectorReverse.sequence).toBe(reverseComplement(VECTOR_RESIDUES.slice(-length)));
    expect(vectorReverse.tail).toBe("");
    expect(oracleVectorAmplicon(length)).toBe(VECTOR_RESIDUES);

    const insertForward = oracleInsertForward(length);
    const insertReverse = oracleInsertReverse(length);
    expect(insertForward.tail).toBe(vectorEndArm());
    expect(insertForward.sequence).toBe(`${vectorEndArm()}${INSERT_REGION.slice(0, length)}`);
    expect(insertForward.bindingStart).toBe(600);
    expect(insertReverse.tail).toBe("");
    // The terminal reverse primer is a pure template annealer: every base is
    // the insert's own.
    expect(insertReverse.sequence).toBe(reverseComplement(INSERT_REGION.slice(-length)));
    expect(insertReverse.sequence).toBe(
      reverseComplement(INSERT_RESIDUES.slice(1400 - length, 1400)),
    );
    expect(insertReverse.bindingStart).toBe(1400 - length);
    expect(oracleInsertAmplicon(length, "linear")).toBe(INSERT_AMPLICON);
    expect(INSERT_AMPLICON).toBe(`${vectorEndArm()}${INSERT_REGION}`);
    expect(INSERT_AMPLICON).toHaveLength(INSERT_AMPLICON_LENGTH);
    expect(INSERT_AMPLICON_LENGTH).toBe(840);
  });

  it("adds the closing tail only for the circular design", () => {
    const length = 22;
    const circularReverse = oracleCircularInsertReverse(length);
    expect(circularReverse.tail).toBe(reverseComplement(vectorStartArm()));
    expect(circularReverse.tail).toHaveLength(40);
    expect(circularReverse.sequence).toBe(
      `${reverseComplement(vectorStartArm())}${oracleInsertReverse(length).sequence}`,
    );
    expect(oracleInsertAmplicon(length, "circular")).toBe(
      `${vectorEndArm()}${INSERT_REGION}${vectorStartArm()}`,
    );
    // The amplicon differs from the linear one only by the closing tail; the
    // product's residues are the same because the closing homology is trimmed.
    expect(oracleInsertAmplicon(length, "circular")).not.toBe(
      oracleInsertAmplicon(length, "linear"),
    );
  });

  it("maps insert features and primer footprints onto the product", () => {
    expect(insertProductSpan(INS_REGION_SPAN)).toEqual({ start: 2600, end: 3400 });
    expect(insertProductSpan(INS_EDGE_SPAN)).toEqual({ start: 2600, end: 2700 });
    expect(sourceSpanText(INS_EDGE_SPAN)).toBe("551\u2013700");
    const primerSpan = insertPrimerProductSpan(oracleInsertForward(22));
    expect(primerSpan).toEqual({ start: 2600, end: 2622 });
  });

  it("derives every internal middle tail and leaves the terminal reverse untailed", () => {
    const length = 22;
    expect(MULTI_B_KEPT_LENGTH).toBe(500);
    expect(MULTI_C_KEPT_LENGTH).toBe(600);
    const middleForward = multiBForward(length);
    const middleReverse = multiBReverse(length);
    const lastForward = multiCForward(length);
    const lastReverse = multiCReverse(length);
    expect(middleForward.tail).toBe(
      MULTI_PRODUCT_RESIDUES.slice(MULTI_VECTOR_LENGTH - 40, MULTI_VECTOR_LENGTH),
    );
    // The science's linear contract: a middle fragment carries both junction
    // arms (previous 3' end forward, next 5' start reverse); only the two free
    // ends are untailed.
    expect(middleReverse.tail).toBe(reverseComplement(MULTI_C_REGION.slice(0, 40)));
    expect(middleReverse.tail).toHaveLength(40);
    expect(lastForward.tail).toBe(MULTI_B_REGION.slice(-40));
    expect(lastReverse.tail, "the terminal reverse primer has no closing tail").toBe("");
    expect(multiBAmplicon(length)).toHaveLength(40 + MULTI_B_KEPT_LENGTH + 40);
    expect(multiCAmplicon(length)).toHaveLength(40 + MULTI_C_KEPT_LENGTH);
  });

  it("builds the three-part linear product with two internal junctions", () => {
    expect(MULTI_PRODUCT_RESIDUES).toBe(
      `${MULTI_PRODUCT_RESIDUES.slice(0, MULTI_VECTOR_LENGTH)}${MULTI_B_REGION}${MULTI_C_REGION}`,
    );
    expect(MULTI_PRODUCT_LENGTH).toBe(2900);
    expect(MULTI_JUNCTIONS.map((junction) => junction.position)).toEqual([1800, 2340]);
    // The second join is the two 40-base blocks: the middle's 5' arm carried on
    // its reverse primer and the last fragment's homologous 5' arm. The first
    // join shares only the vector's 40-base suffix.
    expect(MULTI_JUNCTIONS.map((junction) => junction.overlap)).toEqual([40, 80]);
    expect(MULTI_JUNCTIONS).toHaveLength(2);
    // No closing junction: the last part's end is not followed by the vector.
    expect(MULTI_JUNCTIONS.some((junction) => junction.position === 0)).toBe(false);
  });

  it("keeps the refusal molecules from accidentally assembling", () => {
    // Reverse complementing the orientation insert is what makes it fit.
    const arm = ORIENTATION_VECTOR.slice(-HOMOLOGY_LENGTH);
    expect(ORIENTATION_INSERT.startsWith(arm)).toBe(false);
    expect(reverseComplement(ORIENTATION_INSERT).startsWith(arm)).toBe(true);
    // The ambiguous molecule repeats the kept region's first 60 bases.
    const repeated = AMBIGUOUS_REFUSAL_INSERT.slice(
      AMBIGUOUS_SPAN.start,
      AMBIGUOUS_SPAN.start + 60,
    );
    expect(occurrences(AMBIGUOUS_REFUSAL_INSERT, repeated)).toBe(2);
    // The short fixture shares exactly 25 bases, one short of the minimum.
    expect(SHORT_OVERLAP).toBe(25);
    expect(HOMOLOGY_LENGTH).toBe(40);
    // The ambiguous junction admits exactly two overlap lengths.
    expect(AMBIG_LONG_OVERLAP).toBe(60);
    expect(AMBIG_SHORT_OVERLAP).toBe(40);
    expect(AMBIG_LINEAR_LENGTHS).toEqual([1300, 1320]);
  });
});
