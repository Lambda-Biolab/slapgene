/**
 * R2: exact source-to-amplicon maps for forward PCR and reversed inserts.
 *
 * Every expected value below is derived by hand from the fixture, not from the
 * mapper under test. The source is a deterministic ACGT ladder, so each tail,
 * footprint and annotation window can be read off the string itself:
 *
 *   source S[0..40), region S[10..30), forward tail F, reverse tail R
 *   forward amplicon = F + S[10..30) + rc(R)
 *   reversed amplicon = F + rc(S[10..30)) + rc(R)
 */
import type { Feature } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  mapPcrIntermediate,
  type PcrMappingDesign,
  type PcrMappingSource,
} from "../../src/renderer/src/pcr-intermediate-mapping";

const LADDER = "ACGT";

function seq(length: number, offset = 0): string {
  let out = "";
  for (let index = 0; index < length; index += 1) {
    out += LADDER[(index + offset) % LADDER.length];
  }
  return out;
}

const COMPLEMENT: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };

function rc(bases: string): string {
  return [...bases]
    .reverse()
    .map((base) => COMPLEMENT[base] ?? base)
    .join("");
}

const SOURCE = seq(40);
const F = "AACCGG";
const R = "TTGGCC";
const FORWARD_BIND = SOURCE.slice(10, 18);
const REVERSE_BIND = rc(SOURCE.slice(22, 30));

function feature(
  id: string,
  name: string,
  start: number,
  end: number,
  options: { readonly strand?: "forward" | "reverse"; readonly codonStart?: string } = {},
): Feature {
  return {
    id,
    name,
    type: "CDS",
    strand: options.strand ?? "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers:
      options.codonStart === undefined ? [] : [{ key: "codon_start", value: options.codonStart }],
    originNodeId: null,
    metadata: {},
  };
}

function source(features: readonly Feature[], topology: "linear" | "circular" = "linear") {
  return {
    documentId: "doc-src",
    name: "S",
    residues: SOURCE,
    topology,
    features,
  } satisfies PcrMappingSource;
}

/**
 * The wizard's assembly-frame pair: `tail` is the assembly-frame homology tail,
 * while `sequence` keeps the physical primer (whose tail swaps sides on a `-`
 * row). Source footprints stay in source coordinates either way.
 */
function design(orientation: "+" | "-"): PcrMappingDesign {
  const physicalForwardTail = orientation === "+" ? F : R;
  const physicalReverseTail = orientation === "+" ? R : F;
  return {
    kind: "insert-pcr",
    orientation,
    pair: {
      forward: {
        name: "insert_forward",
        sequence: physicalForwardTail + FORWARD_BIND,
        bindingRegion: FORWARD_BIND,
        tail: F,
        siteExtension: "",
        bindingStart: 10,
        bindingEnd: 18,
        strand: "+",
      },
      reverse: {
        name: "insert_reverse",
        sequence: physicalReverseTail + REVERSE_BIND,
        bindingRegion: REVERSE_BIND,
        tail: R,
        siteExtension: "",
        bindingStart: 22,
        bindingEnd: 30,
        strand: "-",
      },
    },
    amplicon: {
      residues:
        orientation === "+"
          ? `${F}${SOURCE.slice(10, 30)}${rc(R)}`
          : `${F}${rc(SOURCE.slice(10, 30))}${rc(R)}`,
      length: 32,
      start: 10,
      end: 30,
      sourceLength: 20,
    },
  };
}

describe("R2 forward insert mapping", () => {
  it("maps exact residues, footprint, primer tails/footprints and feature windows", () => {
    const outcome = mapPcrIntermediate({
      source: source([feature("inside", "INSIDE", 12, 16), feature("outside", "OUTSIDE", 0, 5)]),
      design: design("+"),
      occurrenceId: "row-1",
      name: "Insert PCR product",
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const mapping = outcome.mapping;

    expect(mapping.residues).toBe(`${F}${SOURCE.slice(10, 30)}${rc(R)}`);
    expect(mapping.length).toBe(32);
    expect(mapping.footprint).toEqual({
      start: 10,
      end: 30,
      sourceLength: 40,
      wraps: false,
      length: 20,
      templateOffset: 6,
      arcs: [{ sourceStart: 10, sourceEnd: 30, productStart: 6, reversed: false }],
    });
    expect(mapping.primers).toHaveLength(2);
    expect(mapping.primers[0]).toMatchObject({
      side: "forward",
      position: "leading",
      strand: "+",
      tail: F,
      tailSpan: { start: 0, end: 6 },
      footprintSpan: { start: 6, end: 14 },
      sourceBinding: { start: 10, end: 18, wraps: false, strand: "+" },
    });
    expect(mapping.primers[1]).toMatchObject({
      side: "reverse",
      position: "trailing",
      strand: "-",
      tail: R,
      tailSpan: { start: 26, end: 32 },
      footprintSpan: { start: 18, end: 26 },
      sourceBinding: { start: 22, end: 30, wraps: false, strand: "-" },
    });

    const inside = mapping.annotations.features.find(
      (entry) => entry.id === "pcr:insert:row-1:inside",
    );
    expect(inside).toBeDefined();
    expect(inside?.location).toEqual({ kind: "single", segments: [{ start: 8, end: 12 }] });
    expect(inside?.strand).toBe("forward");
    expect(mapping.annotations.excluded.map((entry) => entry.id)).toEqual(["outside"]);
    expect(mapping.annotations.identities.map((entry) => entry.occurrenceId)).toEqual(["row-1"]);
  });

  it("clips a CDS at the region edge and rewrites its surviving codon phase", () => {
    const outcome = mapPcrIntermediate({
      source: source([feature("cds", "CDS", 4, 14, { codonStart: "1" })]),
      design: design("+"),
      occurrenceId: "row-1",
      name: "Insert PCR product",
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // Region starts at 10: source bases 10..14 survive at amplicon 6..10,
    // so six 5' bases were lost and codon_start 1 still aligns ((6 % 3) + 1).
    expect(outcome.mapping.annotations.cdsFlags).toMatchObject([
      {
        featureId: "cds",
        codonStart: 1,
        lostLeadingBases: 6,
        survivingCodonStart: 1,
        phaseAligned: true,
        fullTranslationValid: false,
      },
    ]);
    expect(outcome.mapping.annotations.clipped[0]?.windows).toEqual([{ start: 6, end: 10 }]);
  });
});

describe("R2 reversed insert mapping", () => {
  it("orients residues, mirrors footprints and flips feature strand and CDS phase", () => {
    const outcome = mapPcrIntermediate({
      source: source([
        feature("inside", "INSIDE", 12, 16),
        feature("cds", "CDS", 12, 32, { codonStart: "1" }),
      ]),
      design: design("-"),
      occurrenceId: "row-1",
      name: "Insert PCR product",
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const mapping = outcome.mapping;
    expect(mapping.residues).toBe(`${F}${rc(SOURCE.slice(10, 30))}${rc(R)}`);

    // The physical reverse primer reads the strand that leads the reversed
    // product; its footprint is the first 8 bases of the oriented template.
    expect(mapping.primers[0]).toMatchObject({
      side: "reverse",
      position: "leading",
      strand: "+",
      tail: F,
      tailSpan: { start: 0, end: 6 },
      footprintSpan: { start: 6, end: 14 },
      sourceBinding: { start: 22, end: 30, wraps: false, strand: "-" },
    });
    expect(mapping.primers[1]).toMatchObject({
      side: "forward",
      position: "trailing",
      strand: "-",
      tail: R,
      tailSpan: { start: 26, end: 32 },
      footprintSpan: { start: 18, end: 26 },
      sourceBinding: { start: 10, end: 18, wraps: false, strand: "+" },
    });

    // S[12..16) lands 30-16=14 .. 30-12=18 after the 6-base leading tail.
    const inside = mapping.annotations.features.find(
      (entry) => entry.id === "pcr:insert:row-1:inside",
    );
    expect(inside?.location).toEqual({ kind: "single", segments: [{ start: 20, end: 24 }] });
    expect(inside?.strand).toBe("reverse");
    expect(mapping.footprint.arcs).toEqual([
      { sourceStart: 10, sourceEnd: 30, productStart: 6, reversed: true },
    ]);

    // A source-forward CDS loses its high-coordinate 5' end (S[28..30)) when
    // the region is reversed, so two leading bases are gone and codon_start
    // becomes 3, not the low-coordinate value 1.
    expect(mapping.annotations.cdsFlags).toMatchObject([
      {
        featureId: "cds",
        lostLeadingBases: 2,
        survivingCodonStart: 3,
        phaseAligned: false,
        fullTranslationValid: false,
      },
    ]);
  });
});
