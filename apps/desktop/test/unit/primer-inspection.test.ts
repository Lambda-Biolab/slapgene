import { describe, expect, it } from "vitest";

import type {
  AssemblyPrimerPairView,
  AssemblyPrimerView,
} from "../../src/renderer/src/assembly-model";
import {
  inspectPrimer,
  inspectPrimerPair,
  primerHighlightSpans,
} from "../../src/renderer/src/components/wizard/primer-inspection";

/**
 * The primer inspection reads published `AssemblyPrimerView` fields only, so
 * every expected string below is either one of those fields or the shared
 * `originalSpan` remap applied to them. Nothing here measures, searches or
 * designs: GC, Tm, footprints and tails are copied.
 */
const BINDING = "ACGTACGTACGTACGTACGT";

function primer(overrides: Partial<AssemblyPrimerView> = {}): AssemblyPrimerView {
  return {
    name: "insert_forward",
    sequence: `GGGGGGGGGGGGGGGGGGGG${BINDING}`,
    bindingRegion: BINDING,
    tail: "G".repeat(20),
    siteExtension: "",
    overlapLength: 20,
    tmCelsius: 61.2,
    overlapTmCelsius: 52,
    gcPercent: 55,
    bindingStart: 20,
    bindingEnd: 40,
    ...overrides,
  };
}

function pair(overrides: Partial<AssemblyPrimerPairView> = {}): AssemblyPrimerPairView {
  return {
    forward: primer(),
    reverse: {
      ...primer(),
      name: "insert_reverse",
      sequence: `CCCCCCCCCCCCCCCCCCCC${BINDING}`,
      tail: "C".repeat(20),
      bindingStart: 180,
      bindingEnd: 200,
    },
    ...overrides,
  };
}

describe("inspectPrimer", () => {
  it("copies the published Tm, binding GC, strand and binding span", () => {
    const row = inspectPrimer(primer(), "forward");
    expect(row.heading).toBe("Primer 1");
    expect(row.name).toBe("insert_forward");
    expect(row.sequence).toBe(primer().sequence);
    expect(row.tmText).toBe("Tm 61.2 °C");
    expect(row.gcText).toBe("Binding GC 55.0%");
    expect(row.gcValueText).toBe("55.0%");
    expect(row.strandText).toBe("+ strand");
    expect(row.bindingText).toBe("binding 21–40");
    expect(row.tailText).toContain("5' tail 20 nt");
    expect(row.sourceText).toBeNull();
  });

  it("labels GC by its canonical binding-region scope and never derives it from the residues", () => {
    // The sequence is all A (literal GC 0%) while the science published 72.2%.
    // The row must print the published binding-region number, not recompute it.
    const row = inspectPrimer(
      primer({ sequence: "A".repeat(38), bindingRegion: BINDING, gcPercent: 72.25 }),
      "forward",
    );
    expect(row.gcText).toBe("Binding GC 72.3%");
    expect(row.gcValueText).toBe("72.3%");
    expect(row.gcText).not.toContain("0.0");
  });

  it("shows the same binding-region GC for designed and edited views of one binding site", () => {
    // Both provenance paths publish the binding-region GC for the same site;
    // the UI must render the same scope label and value without recomputation.
    const designed = inspectPrimer(
      primer({ sequence: `${"C".repeat(40)}${BINDING}`, gcPercent: 72.25 }),
      "forward",
    );
    const edited = inspectPrimer(
      primer({
        name: "insert_forward_edited",
        sequence: `${"ACGT".repeat(33)}${BINDING}`,
        tail: "ACGT".repeat(33),
        overlapLength: 132,
        gcPercent: 72.25,
      }),
      "forward",
    );
    expect(edited.gcText).toBe(designed.gcText);
    expect(edited.gcValueText).toBe(designed.gcValueText);
    expect(edited.gcText).toBe("Binding GC 72.3%");
  });

  it("reports the reverse primer on the reverse strand", () => {
    const row = inspectPrimer(pair().reverse, "reverse");
    expect(row.heading).toBe("Primer 2");
    expect(row.strandText).toBe("- strand");
    expect(row.bindingText).toBe("binding 181–200");
  });

  it("maps the binding footprint into source coordinates through originalSpan", () => {
    const row = inspectPrimer(primer(), "forward", {
      source: { origin: 180, length: 1000 },
    });
    // 180 + 20 = 200 (0-based) → 201–220 when shown 1-based inclusive.
    expect(row.sourceText).toBe("source 201–220");
    expect(row.bindingSpans).toEqual([{ start: 20, end: 40 }]);
  });

  it("stays in the template frame when no source mapping is supplied", () => {
    const row = inspectPrimer(primer(), "forward", { source: null });
    expect(row.sourceText).toBeNull();
  });

  it("separates the 5' tail, a restored half-site and the binding region", () => {
    const row = inspectPrimer(primer({ siteExtension: "CCCGGG" }), "forward");
    expect(row.segments).toEqual([
      { kind: "tail", length: 20, bases: "GGGGGGGGGGGGGGGGGGGG" },
      { kind: "extension", length: 6, bases: "CCCGGG" },
      { kind: "binding", length: 20, bases: BINDING },
    ]);
    expect(row.extensionText).toBe("regenerated site +CCCGGG");
  });

  it("draws no tail segment for a pair that carries no 5' extension", () => {
    const row = inspectPrimer(primer({ tail: "", overlapLength: 0 }), "forward");
    expect(row.segments).toEqual([{ kind: "binding", length: 20, bases: BINDING }]);
    expect(row.tailText).toBe("no 5' tail");
  });

  it("reports an unavailable footprint instead of guessing one", () => {
    const row = inspectPrimer(primer({ bindingStart: null, bindingEnd: null }), "forward", {
      source: { origin: 0, length: 1000 },
    });
    expect(row.bindingText).toBe("binding unavailable");
    expect(row.bindingSpans).toEqual([]);
    expect(row.sourceText).toBeNull();
    // The model's 0 sentinel is not a measured 0 % binding region.
    expect(row.gcText).toBe("Binding GC unavailable");
    expect(row.gcValueText).toBe("unavailable");
  });

  it("says binding GC unavailable when the published value is not a number", () => {
    const row = inspectPrimer(primer({ gcPercent: Number.NaN }), "forward");
    expect(row.gcText).toBe("Binding GC unavailable");
    expect(row.gcValueText).toBe("unavailable");
  });
});

describe("inspectPrimerPair and the plan highlight", () => {
  it("returns both rows in the pair's own order", () => {
    const rows = inspectPrimerPair(pair());
    expect(rows.map((row) => row.heading)).toEqual(["Primer 1", "Primer 2"]);
    expect(rows.map((row) => row.side)).toEqual(["forward", "reverse"]);
  });

  it("highlights only the 3' binding footprints the template actually carries", () => {
    expect(primerHighlightSpans(pair())).toEqual({
      forward: [{ start: 20, end: 40 }],
      reverse: [{ start: 180, end: 200 }],
    });
  });
});

describe("primerFieldSegments: authoritative editable-field endpoints", () => {
  it("maps the published tail, extension and binding region onto the exact sequence", () => {
    const row = inspectPrimer(
      primer({
        sequence: `${"G".repeat(20)}CCCGGG${BINDING}`,
        siteExtension: "CCCGGG",
      }),
      "forward",
    );
    expect(row.fieldSegments).toEqual([
      { kind: "tail", start: 0, end: 20 },
      { kind: "extension", start: 20, end: 26 },
      { kind: "binding", start: 26, end: 46 },
    ]);
  });

  it("omits absent segments and returns no stale overlay when an edit breaks the split", () => {
    const noTail = primer({ sequence: BINDING, bindingRegion: BINDING, tail: "" });
    expect(inspectPrimer(noTail, "forward").fieldSegments).toEqual([
      { kind: "binding", start: 0, end: 20 },
    ]);
    expect(inspectPrimer({ ...primer(), sequence: "ACGTACGT" }, "forward").fieldSegments).toEqual(
      [],
    );
  });

  it("names the original-molecule coordinate frame for the Vector source span", () => {
    const row = inspectPrimer(primer(), "forward", {
      source: { origin: 0, length: 1000 },
      sourceFrameLabel: "original",
    });
    expect(row.sourceText).toBe("source 21–40");
    expect(row.sourceValueText).toBe("binding 21–40 in the original molecule");
  });
});
