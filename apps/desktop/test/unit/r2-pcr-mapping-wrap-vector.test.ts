/**
 * R2: origin-spanning inserts, vector PCR and named refusals.
 *
 * Expected values are hand-derived from a 60-base ACGT ladder. For a wrap at
 * S[50..10) the prepared template is `S[50..60) + S[0..10)`; for inverse PCR
 * removing S[20..30) the retained template is `S[30..60) + S[0..20)`.
 */
import type { Feature } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  mapPcrIntermediate,
  type PcrMappingDesign,
  type PcrMappingSource,
} from "../../src/renderer/src/pcr-intermediate-mapping";

const LADDER = "ACGT";
const COMPLEMENT: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };

function seq(length: number): string {
  let out = "";
  for (let index = 0; index < length; index += 1) out += LADDER[index % 4];
  return out;
}

function rc(bases: string): string {
  return [...bases]
    .reverse()
    .map((base) => COMPLEMENT[base] ?? base)
    .join("");
}

const S60 = seq(60);
const F = "AACCGG";
const R = "TTGGCC";

function feature(id: string, name: string, start: number, end: number): Feature {
  return {
    id,
    name,
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function source(features: readonly Feature[], topology: "linear" | "circular" = "circular") {
  return {
    documentId: "doc-wrap",
    name: "W",
    residues: S60,
    topology,
    features,
  } satisfies PcrMappingSource;
}

function request(design: PcrMappingDesign, features: readonly Feature[] = []) {
  return {
    source: source(features, design.kind === "insert-pcr" ? "circular" : "circular"),
    design,
    occurrenceId: "row-w",
    name: "PCR product",
  };
}

/** An origin-spanning insert designed from source footprints at 50..58 and 2..10. */
function wrappedInsert(
  options: {
    readonly orientation?: "+" | "-";
    readonly editedEnd?: boolean;
  } = {},
): PcrMappingDesign {
  const orientation = options.orientation ?? "+";
  const forwardBind = S60.slice(50, 58);
  const reverseBind = rc(S60.slice(2, 10));
  const physicalForwardTail = orientation === "+" ? F : R;
  const physicalReverseTail = orientation === "+" ? R : F;
  const template = S60.slice(50, 60) + S60.slice(0, 10);
  return {
    kind: "insert-pcr",
    orientation,
    pair: {
      forward: {
        name: "insert_forward",
        sequence: physicalForwardTail + forwardBind,
        bindingRegion: forwardBind,
        tail: F,
        siteExtension: "",
        bindingStart: 50,
        bindingEnd: 58,
        strand: "+",
      },
      reverse: {
        name: "insert_reverse",
        sequence: physicalReverseTail + reverseBind,
        bindingRegion: reverseBind,
        tail: R,
        siteExtension: "",
        bindingStart: 2,
        bindingEnd: 10,
        strand: "-",
      },
    },
    amplicon: {
      residues: `${F}${orientation === "+" ? template : rc(template)}${rc(R)}`,
      length: 32,
      start: 50,
      end: options.editedEnd === true ? 70 : 10,
      sourceLength: 20,
      wraps: true,
    },
  };
}

describe("R2 origin-spanning inserts", () => {
  it("maps both arms of a forward wrap without dropping either annotation", () => {
    const outcome = mapPcrIntermediate(
      request(wrappedInsert(), [
        feature("arm-a", "ARM-A", 52, 56),
        feature("arm-b", "ARM-B", 3, 7),
      ]),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const mapping = outcome.mapping;

    expect(mapping.residues).toBe(`${F}${S60.slice(50, 60)}${S60.slice(0, 10)}${rc(R)}`);
    expect(mapping.footprint).toMatchObject({
      start: 50,
      end: 10,
      wraps: true,
      length: 20,
      templateOffset: 6,
    });
    expect(mapping.footprint.arcs).toEqual([
      { sourceStart: 50, sourceEnd: 60, productStart: 6, reversed: false },
      { sourceStart: 0, sourceEnd: 10, productStart: 16, reversed: false },
    ]);
    const placed = new Map(mapping.annotations.features.map((entry) => [entry.id, entry.location]));
    expect(placed.get("pcr:insert:row-w:arm-a")).toEqual({
      kind: "single",
      segments: [{ start: 8, end: 12 }],
    });
    expect(placed.get("pcr:insert:row-w:arm-b")).toEqual({
      kind: "single",
      segments: [{ start: 19, end: 23 }],
    });
    expect(mapping.annotations.excluded).toEqual([]);
    expect(mapping.primers[1]?.sourceBinding).toEqual({
      start: 2,
      end: 10,
      wraps: false,
      strand: "-",
    });
  });

  it("accepts the edited end = sourceLength + wrap encoding", () => {
    const outcome = mapPcrIntermediate(request(wrappedInsert({ editedEnd: true })));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.mapping.footprint).toMatchObject({
      start: 50,
      end: 10,
      wraps: true,
      length: 20,
    });
  });

  it("reverses arc order and feature strand for a reversed wrap", () => {
    const outcome = mapPcrIntermediate(
      request(wrappedInsert({ orientation: "-" }), [
        feature("arm-a", "ARM-A", 52, 56),
        feature("arm-b", "ARM-B", 3, 7),
      ]),
    );
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const mapping = outcome.mapping;

    expect(mapping.residues).toBe(`${F}${rc(S60.slice(50, 60) + S60.slice(0, 10))}${rc(R)}`);
    expect(mapping.footprint.arcs).toEqual([
      { sourceStart: 0, sourceEnd: 10, productStart: 6, reversed: true },
      { sourceStart: 50, sourceEnd: 60, productStart: 16, reversed: true },
    ]);
    const placed = new Map(mapping.annotations.features.map((entry) => [entry.id, entry]));
    expect(placed.get("pcr:insert:row-w:arm-a")?.location).toEqual({
      kind: "single",
      segments: [{ start: 20, end: 24 }],
    });
    expect(placed.get("pcr:insert:row-w:arm-a")?.strand).toBe("reverse");
    expect(placed.get("pcr:insert:row-w:arm-b")?.location).toEqual({
      kind: "single",
      segments: [{ start: 9, end: 13 }],
    });
  });
});

describe("R2 vector PCR", () => {
  it("maps inverse PCR to the retained backbone with its origin wrap", () => {
    const forwardBind = S60.slice(30, 38);
    const reverseBind = rc(S60.slice(12, 20));
    const design: PcrMappingDesign = {
      kind: "inverse-pcr",
      orientation: "+",
      removed: { start: 20, end: 30 },
      junction: 30,
      pair: {
        forward: {
          name: "vector_forward",
          sequence: forwardBind,
          bindingRegion: forwardBind,
          tail: "",
          siteExtension: "",
          bindingStart: 30,
          bindingEnd: 38,
          strand: "+",
        },
        reverse: {
          name: "vector_reverse",
          sequence: reverseBind,
          bindingRegion: reverseBind,
          tail: "",
          siteExtension: "",
          bindingStart: 12,
          bindingEnd: 20,
          strand: "-",
        },
      },
      amplicon: {
        residues: S60.slice(30, 60) + S60.slice(0, 20),
        length: 50,
        start: 30,
        end: 20,
        sourceLength: 50,
        wraps: true,
      },
    };
    const outcome = mapPcrIntermediate(request(design, [feature("kept", "KEPT", 32, 36)]));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const mapping = outcome.mapping;

    expect(mapping.kind).toBe("inverse-pcr");
    expect(mapping.removed).toEqual({ start: 20, end: 30 });
    expect(mapping.junction).toBe(30);
    expect(mapping.residues).toBe(S60.slice(30, 60) + S60.slice(0, 20));
    expect(mapping.footprint.arcs).toEqual([
      { sourceStart: 30, sourceEnd: 60, productStart: 0, reversed: false },
      { sourceStart: 0, sourceEnd: 20, productStart: 30, reversed: false },
    ]);
    expect(mapping.primers[0]?.footprintSpan).toEqual({ start: 0, end: 8 });
    expect(mapping.primers[1]?.footprintSpan).toEqual({ start: 42, end: 50 });
    expect(mapping.annotations.features[0]?.location).toEqual({
      kind: "single",
      segments: [{ start: 2, end: 6 }],
    });
  });

  it("maps whole-vector PCR whose reverse footprint itself wraps the origin", () => {
    const forwardBind = S60.slice(5, 13);
    const reverseBind = rc(S60.slice(57, 60) + S60.slice(0, 5));
    const design: PcrMappingDesign = {
      kind: "whole-vector-pcr",
      orientation: "-",
      junction: 5,
      pair: {
        forward: {
          name: "vector_forward",
          sequence: forwardBind,
          bindingRegion: forwardBind,
          tail: "",
          siteExtension: "",
          bindingStart: 5,
          bindingEnd: 13,
          strand: "+",
        },
        reverse: {
          name: "vector_reverse",
          sequence: reverseBind,
          bindingRegion: reverseBind,
          tail: "",
          siteExtension: "",
          bindingStart: 57,
          bindingEnd: 5,
          strand: "-",
        },
      },
      amplicon: {
        residues: rc(S60.slice(5, 60) + S60.slice(0, 5)),
        length: 60,
        start: 5,
        end: 5,
        sourceLength: 60,
        wraps: true,
      },
    };
    const outcome = mapPcrIntermediate(request(design));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const mapping = outcome.mapping;
    expect(mapping.residues).toBe(rc(S60.slice(5, 60) + S60.slice(0, 5)));
    expect(mapping.footprint.arcs).toEqual([
      { sourceStart: 0, sourceEnd: 5, productStart: 0, reversed: true },
      { sourceStart: 5, sourceEnd: 60, productStart: 5, reversed: true },
    ]);
    expect(mapping.primers[0]?.sourceBinding).toEqual({
      start: 57,
      end: 5,
      wraps: true,
      strand: "-",
    });
    expect(mapping.primers[0]?.footprintSpan).toEqual({ start: 0, end: 8 });
    expect(mapping.primers[1]?.sourceBinding).toEqual({
      start: 5,
      end: 13,
      wraps: false,
      strand: "+",
    });
    expect(mapping.primers[1]?.footprintSpan).toEqual({ start: 52, end: 60 });
  });
});

describe("R2 named refusals", () => {
  it("refuses a linear source with an origin-spanning footprint", () => {
    const outcome = mapPcrIntermediate({
      ...request(wrappedInsert()),
      source: source([], "linear"),
    });
    expect(outcome).toMatchObject({ ok: false, code: "pcr-mapping.source-topology" });
  });

  it("refuses residues that do not equal the exact template plus tails", () => {
    const design = wrappedInsert();
    const corrupted = {
      ...design.amplicon,
      residues: `${F}${S60.slice(50, 59)}${S60.slice(0, 11)}${rc(R)}`,
    };
    const outcome = mapPcrIntermediate(request({ ...design, amplicon: corrupted }));
    expect(outcome).toMatchObject({ ok: false, code: "pcr-mapping.template-not-found" });
  });

  it("refuses a primer whose binding region disagrees with the source footprint", () => {
    const design = wrappedInsert();
    const bindingRegion = `${S60.slice(50, 57)}A`;
    const pair = {
      ...design.pair,
      forward: { ...design.pair.forward, bindingRegion, sequence: F + bindingRegion },
    };
    const outcome = mapPcrIntermediate(request({ ...design, pair }));
    expect(outcome).toMatchObject({ ok: false, code: "pcr-mapping.primer-binding" });
  });

  it("refuses conflicting source coordinates instead of guessing a span", () => {
    const design = wrappedInsert();
    const pair = { ...design.pair, forward: { ...design.pair.forward, bindingStart: 40 } };
    const outcome = mapPcrIntermediate(request({ ...design, pair }));
    expect(outcome).toMatchObject({ ok: false, code: "pcr-mapping.primer-source-binding" });
    if (!outcome.ok) expect(outcome.occurrenceId).toBe("row-w");
  });

  it("refuses a length that contradicts the residue string", () => {
    const design = wrappedInsert();
    const outcome = mapPcrIntermediate(
      request({ ...design, amplicon: { ...design.amplicon, length: 33 } }),
    );
    expect(outcome).toMatchObject({ ok: false, code: "pcr-mapping.amplicon-length" });
  });
});
