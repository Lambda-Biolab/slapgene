/**
 * The annotation-resilience oracle's own checks.
 *
 * These assert the fixture arithmetic the Electron spec depends on, so a
 * broken oracle cannot masquerade as a product defect: the molecules assemble
 * through exactly the declared 40-base arms, the crossing features intersect
 * the retained window partially, and the flank-only features intersect it not
 * at all. Nothing here imports a production planner or remapper.
 */
import { describe, expect, it } from "vitest";

import {
  AMP_SIGNAL_CLIPPED_SPAN,
  AMP_SIGNAL_PRODUCT_SPAN,
  AMP_SIGNAL_SOURCE_SPAN,
  FLANK_PRODUCT_RESIDUES,
  FLANK_WINDOW_RESIDUES,
  HOMOLOGY_LENGTH,
  INSERT_CROSS_FEATURES,
  INSERT_CROSS_RESIDUES,
  INSERT_FLANK_FEATURES,
  INSERT_FLANK_RESIDUES,
  INSERT_WINDOW_RESIDUES,
  KANR_CLIPPED_SPAN,
  KANR_PRODUCT_SPAN,
  KANR_SOURCE_SPAN,
  PRODUCT_LENGTH,
  PRODUCT_RESIDUES,
  ROTATED_VECTOR,
  VECTOR_CUT,
  VECTOR_LENGTH,
  VECTOR_RESIDUES,
  VECTOR_SITE_START,
  WINDOW_END,
  WINDOW_START,
  fixtureConflicts,
  occurrences,
  spanText,
} from "../fixtures/gibsonr/fixtures";

/** 0-based half-open intersection of a source span with the kept window. */
function intersection(span: { readonly start: number; readonly end: number }): {
  readonly start: number;
  readonly end: number;
} | null {
  const start = Math.max(span.start, WINDOW_START);
  const end = Math.min(span.end, WINDOW_END);
  return start < end ? { start, end } : null;
}

describe("crossing annotation fixtures", () => {
  it("declares no fixture conflict", () => {
    expect(fixtureConflicts()).toEqual([]);
  });

  it("is a 2,400 bp circular vector plus a 900 bp window and nothing else", () => {
    expect(VECTOR_RESIDUES).toHaveLength(VECTOR_LENGTH);
    expect(INSERT_CROSS_RESIDUES).toHaveLength(1600);
    expect(INSERT_WINDOW_RESIDUES).toHaveLength(WINDOW_END - WINDOW_START);
    expect(PRODUCT_RESIDUES).toHaveLength(PRODUCT_LENGTH);
    expect(PRODUCT_LENGTH).toBe(2400 + 900);
  });

  it("uses exactly the declared 40-base terminal homology", () => {
    expect(HOMOLOGY_LENGTH).toBe(40);
    const startArm = VECTOR_RESIDUES.slice(0, HOMOLOGY_LENGTH);
    const endArm = VECTOR_RESIDUES.slice(-HOMOLOGY_LENGTH);
    expect(occurrences(INSERT_CROSS_RESIDUES, startArm)).toBe(0);
    expect(occurrences(INSERT_CROSS_RESIDUES, endArm)).toBe(0);
    expect(occurrences(INSERT_FLANK_RESIDUES, startArm)).toBe(0);
    expect(occurrences(INSERT_FLANK_RESIDUES, endArm)).toBe(0);
  });

  it("linearizes at the one SmaI site and rotates the vector there", () => {
    expect(VECTOR_RESIDUES.slice(VECTOR_SITE_START, VECTOR_SITE_START + 6)).toBe("CCCGGG");
    expect(VECTOR_CUT).toBe(VECTOR_SITE_START + 3);
    expect(occurrences(VECTOR_RESIDUES, "CCCGGG") + occurrences(VECTOR_RESIDUES, "GGGCCC")).toBe(1);
    expect(ROTATED_VECTOR).toBe(
      `${VECTOR_RESIDUES.slice(VECTOR_CUT)}${VECTOR_RESIDUES.slice(0, VECTOR_CUT)}`,
    );
    expect(ROTATED_VECTOR).toHaveLength(VECTOR_LENGTH);
  });
});

describe("crossing feature geometry", () => {
  it("keeps KANR only from the window start to its own end", () => {
    expect(KANR_SOURCE_SPAN.start).toBeLessThan(WINDOW_START);
    expect(KANR_SOURCE_SPAN.end).toBeGreaterThan(WINDOW_START);
    expect(intersection(KANR_SOURCE_SPAN)).toEqual(KANR_CLIPPED_SPAN);
    expect(KANR_CLIPPED_SPAN).toEqual({ start: 300, end: 1100 });
    // The product span is the clipped piece, offset by the vector arc.
    expect(KANR_PRODUCT_SPAN).toEqual({
      start: VECTOR_LENGTH + (KANR_CLIPPED_SPAN.start - WINDOW_START),
      end:
        VECTOR_LENGTH +
        (KANR_CLIPPED_SPAN.start - WINDOW_START) +
        (KANR_CLIPPED_SPAN.end - KANR_CLIPPED_SPAN.start),
    });
    expect(KANR_PRODUCT_SPAN).toEqual({ start: 2400, end: 3200 });
    expect(spanText(KANR_PRODUCT_SPAN)).toBe("2400\u20133200");
  });

  it("keeps AMP_SIGNAL only from its own start to the window end", () => {
    expect(AMP_SIGNAL_SOURCE_SPAN.start).toBeGreaterThan(WINDOW_START);
    expect(AMP_SIGNAL_SOURCE_SPAN.end).toBeGreaterThan(WINDOW_END);
    expect(intersection(AMP_SIGNAL_SOURCE_SPAN)).toEqual(AMP_SIGNAL_CLIPPED_SPAN);
    expect(AMP_SIGNAL_CLIPPED_SPAN).toEqual({ start: 900, end: 1200 });
    expect(AMP_SIGNAL_PRODUCT_SPAN).toEqual({ start: 3000, end: 3300 });
  });

  it("does not carry the clipped pieces as the full source spans", () => {
    for (const clipping of [
      { source: KANR_SOURCE_SPAN, clipped: KANR_CLIPPED_SPAN },
      { source: AMP_SIGNAL_SOURCE_SPAN, clipped: AMP_SIGNAL_CLIPPED_SPAN },
    ]) {
      expect(clipping.clipped.end - clipping.clipped.start).toBeLessThan(
        clipping.source.end - clipping.source.start,
      );
    }
  });

  it("names the crossing features in the source annotation set", () => {
    const labels = INSERT_CROSS_FEATURES.map((feature) => feature.label);
    expect(labels).toContain("KANR");
    expect(labels).toContain("AMP_SIGNAL");
    expect(labels).toContain("INS_CORE");
  });
});

describe("exclusion geometry", () => {
  it("places every non-window feature wholly outside the kept window", () => {
    for (const feature of INSERT_FLANK_FEATURES.filter((feature) => feature.label !== "INS_CORE")) {
      // GenBank is 1-based inclusive; the window is 0-based half-open.
      const span = { start: feature.start - 1, end: feature.end };
      expect(intersection(span), `${feature.label} must be wholly outside`).toBeNull();
    }
  });

  it("keeps the window feature exactly covering the retained window", () => {
    const core = INSERT_FLANK_FEATURES.find((feature) => feature.label === "INS_CORE");
    expect(core?.start).toBe(WINDOW_START + 1);
    expect(core?.end).toBe(WINDOW_END);
  });

  it("produces the same length over a different window sequence", () => {
    expect(FLANK_PRODUCT_RESIDUES).toHaveLength(PRODUCT_LENGTH);
    expect(FLANK_PRODUCT_RESIDUES).toBe(`${ROTATED_VECTOR}${FLANK_WINDOW_RESIDUES}`);
    expect(FLANK_WINDOW_RESIDUES).not.toBe(INSERT_WINDOW_RESIDUES);
  });
});
