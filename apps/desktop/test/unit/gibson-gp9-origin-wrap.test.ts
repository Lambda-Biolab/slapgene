/**
 * GP9 — an origin-spanning selection on a circular source.
 *
 * Independent derivation
 * ----------------------
 * The circular template is 600 deterministic residues. The still-open region
 * is typed 1-based inclusive as 501..100, which is the 0-based half-open wrap
 * `{ start: 500, end: 100 }`. Its exact residues are `template.slice(500)`
 * followed by `template.slice(0, 100)`, 200 bp. Nothing here imports a
 * production slicer or amplifier to build the expected string, so a passing
 * assertion compares the plan with plain `slice` arithmetic.
 *
 * `rangeSpanFromText` in `assembly-derivations.ts` stays linear-only and is not
 * the entry point this flow uses; the lane-C oracle keeps pinning it.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Span } from "@slapgene/core";

import type {
  AssemblyFragmentDraft,
  AssemblyPrimerPairView,
} from "../../src/renderer/src/assembly-model";
import { planInsertPcrForRow } from "../../src/renderer/src/assembly-pcr-planning";
import {
  originalSpan,
  originalSpanLabel,
  planFragment,
  planVector,
  sliceRegion,
  type Orientation,
  type WizardSourceDocument,
} from "../../src/renderer/src/assembly-wizard-model";
import { designTemplateRow } from "../../src/renderer/src/components/assembly/assembly-wizard-actions";
import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  TypedRangeEditor,
  appliedRangeText,
  validateRangeDraft,
} from "../../src/renderer/src/components/assembly/fragment-row-editor";
import { generatedResidues, reverseComplement } from "../fixtures/gibson-next-wave/experiment";

const CIRCLE = generatedResidues(600, 0x9a17);
const WRAP: Span = { kind: "range", start: 500, end: 100 };
const WRAPPED = `${CIRCLE.slice(WRAP.start)}${CIRCLE.slice(0, WRAP.end)}`;
const FLATTENED = CIRCLE.slice(WRAP.end, WRAP.start);

const CIRCULAR_SOURCE: WizardSourceDocument = {
  documentId: "doc-circle",
  name: "wrapped circle",
  residues: CIRCLE,
  topology: "circular",
};

const LINEAR_SOURCE: WizardSourceDocument = {
  documentId: "doc-line",
  name: "linear source",
  residues: CIRCLE,
  topology: "linear",
};

describe("GP9 typed wrap on a circular source", () => {
  it("turns 501..100 into the core wrap span, 1-based inclusive preserved", () => {
    const validation = validateRangeDraft({
      draft: { from: "501", to: "100" },
      sourceLength: CIRCLE.length,
      topology: "circular",
    });
    expect(validation).toEqual({ span: WRAP, error: null });
    expect(appliedRangeText(WRAP)).toBe("501–100 (wraps origin)");
  });

  it("still names the wrap refusal on a linear source", () => {
    const validation = validateRangeDraft({
      draft: { from: "501", to: "100" },
      sourceLength: CIRCLE.length,
      topology: "linear",
    });
    expect(validation.span).toBeNull();
    expect(validation.error).toContain("linear source");
  });

  it("renders the applied wrap from its 1-based inclusive endpoints", () => {
    const html = renderToStaticMarkup(
      createElement(TypedRangeEditor, {
        testIdPrefix: "assembly-vector-range",
        applied: WRAP,
        sourceLength: CIRCLE.length,
        topology: "circular",
        onApply: (): void => undefined,
      }),
    );
    expect(html).toContain('value="501"');
    expect(html).toContain('value="100"');
    expect(html).toContain('data-applied="501–100 (wraps origin)"');
    expect(html).toContain('data-draft="applied"');
  });
});

describe("GP9 slicing a wrapped region", () => {
  it("slices a circular wrap as both arcs, never flattened", () => {
    const sliced = sliceRegion(CIRCLE, WRAP, "circular");
    expect(sliced).toEqual({ ok: true, residues: WRAPPED });
    if (!sliced.ok) return;
    expect(sliced.residues).not.toBe(FLATTENED);
    expect(sliced.residues.length).toBe(200);
  });

  it("refuses a wrapped slice on a linear source by name", () => {
    const sliced = sliceRegion(CIRCLE, WRAP, "linear");
    expect(sliced.ok).toBe(false);
    if (sliced.ok) return;
    expect(sliced.code).toBe("assembly.wizard.region-wraps-linear-source");
  });

  it("keeps refusing a caret", () => {
    const sliced = sliceRegion(CIRCLE, { kind: "caret", start: 100, end: 100 }, "circular");
    expect(sliced.ok).toBe(false);
    if (sliced.ok) return;
    expect(sliced.code).toBe("assembly.wizard.empty-region");
  });
});

describe("GP9 a wrapped selection plans exact residues", () => {
  it("plans a direct fragment row from both arcs", () => {
    const outcome = planFragment({
      rowKey: "row-wrap",
      name: "Wrap insert",
      source: CIRCULAR_SOURCE,
      pasted: null,
      region: "selection",
      selection: WRAP,
      orientation: "+",
    });
    expect(outcome.ok, outcome.ok ? "planned" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.part.residues).toBe(WRAPPED);
    expect(outcome.part.length).toBe(200);
    expect(outcome.part.origin).toBe(500);
    expect(outcome.part.topology).toBe("linear");
    expect(outcome.part.source?.span).toEqual(WRAP);
  });

  it("reverse-complements the wrapped residues without moving the source span", () => {
    const outcome = planFragment({
      rowKey: "row-wrap",
      name: "Wrap insert",
      source: CIRCULAR_SOURCE,
      pasted: null,
      region: "selection",
      selection: WRAP,
      orientation: "-",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.part.residues).toBe(reverseComplement(WRAPPED));
    expect(outcome.part.orientation).toBe("-");
    expect(outcome.part.source?.span).toEqual(WRAP);
  });

  // GX2: a wrapped selection on an intact circle is a design interval, not a
  // cut molecule. Wrapped-origin arithmetic stays verified by the PCR-amplicon
  // test below, which uses a real preparation.
  it("refuses a wrapped vector selection without a preparation", () => {
    const outcome = planVector({
      source: CIRCULAR_SOURCE,
      region: "selection",
      selection: WRAP,
      position: null,
      linearise: false,
      orientation: "+",
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe("assembly.wizard.preparation-needed");
      expect(outcome.message).toMatch(/prepare|PCR|restrict/u);
    }
  });
});

describe("GP9 wrapped PCR amplicon and footprints", () => {
  it("carries the wrap through the amplicon with exact residues", () => {
    const outcome = planInsertPcrForRow({
      source: CIRCULAR_SOURCE,
      span: WRAP,
      orientation: "+",
      forwardTail: "",
      reverseTail: "",
      expected: WRAPPED,
    });
    expect(outcome.ok, outcome.ok ? "planned" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.amplicon.residues).toBe(WRAPPED);
    expect(outcome.plan.amplicon.length).toBe(200);
    expect(outcome.plan.amplicon.start).toBe(500);
    expect(outcome.plan.amplicon.end).toBe(100);
    expect(outcome.plan.amplicon.wraps).toBe(true);
    expect(outcome.plan.product).toBe(WRAPPED);
  });

  it("keeps both provable source footprints on a reversed wrapped row", () => {
    const expected = reverseComplement(WRAPPED);
    const outcome = planInsertPcrForRow({
      source: CIRCULAR_SOURCE,
      span: WRAP,
      orientation: "-",
      forwardTail: "",
      reverseTail: "",
      expected,
    });
    expect(outcome.ok, outcome.ok ? "planned" : `${outcome.code}: ${outcome.message}`).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.plan.amplicon.residues).toBe(expected);
    expect(outcome.plan.amplicon.wraps).toBe(true);
    // The physical pair still reads the source's two arcs: the forward
    // footprint opens at the high coordinate and the reverse closes at the low
    // one, so neither location is dropped or unwrapped.
    expect(outcome.plan.binding.forward.start).toBe(500);
    expect(outcome.plan.binding.forward.strand).toBe("+");
    expect(outcome.plan.binding.reverse.end).toBe(100);
    expect(outcome.plan.binding.reverse.strand).toBe("-");
  });

  it("maps the wrapped region back to one origin-crossing label", () => {
    expect(originalSpan(500, CIRCLE.length, 0, 200)).toEqual({
      start: 500,
      end: 100,
      wraps: true,
    });
    expect(originalSpanLabel(originalSpan(500, CIRCLE.length, 0, 200), CIRCLE.length)).toBe(
      "501–600 + 1–100",
    );
  });

  it("keeps a region that ends exactly at the origin contiguous", () => {
    expect(originalSpan(500, CIRCLE.length, 0, 100)).toEqual({
      start: 500,
      end: 600,
      wraps: false,
    });
    expect(originalSpanLabel(originalSpan(500, CIRCLE.length, 0, 100), CIRCLE.length)).toBe(
      "501–600",
    );
  });
});

describe("GP9 wrap on a linear source refuses without a plan", () => {
  it("refuses a wrapped selection on a linear document", () => {
    const outcome = planFragment({
      rowKey: "row-linear",
      name: "Linear wrap",
      source: LINEAR_SOURCE,
      pasted: null,
      region: "selection",
      selection: WRAP,
      orientation: "+",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe("assembly.wizard.region-wraps-linear-source");
  });
});

/**
 * The create path's own design seam. `designTemplateRow` slices the row's
 * region, replans the PCR against the source, and writes the pair's footprints
 * into product-relative coordinates; a wrapped region used to be refused at
 * the slice and, once sliced, had its second-arc primer dropped. The expected
 * offsets below are plain arithmetic on the 200 bp wrapped region: the forward
 * footprint opens the product at 0 and the reverse closes it at 200, with the
 * second arc (`80..100` on the 600 bp molecule) offset to `180..200`. The
 * 110 bp edge wrap then puts the forward primer itself across the origin, so
 * its own wrapped source pair still maps to one span at the product's start.
 */
describe("GP9 wrapped template row in the create/design path", () => {
  const TAILS: AssemblyPrimerPairView = {
    forward: primerPairView("GGTACCTGACTGATCGTAGC", "row-wrap_forward"),
    reverse: primerPairView("TCGATCGGATCCGATCGATC", "row-wrap_reverse"),
  };
  /**
   * A wrap whose first arc is 10 bases, shorter than any science binding
   * window, so the forward primer's own footprint crosses the origin as well.
   */
  const EDGE_WRAP: Span = { kind: "range", start: 590, end: 100 };

  function primerPairView(tail: string, name: string): AssemblyPrimerPairView["forward"] {
    return {
      name,
      sequence: `${tail}ACGTACGTACGT`,
      bindingRegion: "ACGTACGTACGT",
      tail,
      siteExtension: "",
      overlapLength: tail.length,
      tmCelsius: 58,
      overlapTmCelsius: 52,
      gcPercent: 50,
      bindingStart: 0,
      bindingEnd: 12,
    };
  }

  function wrappedResidues(region: Span): string {
    return `${CIRCLE.slice(region.start)}${CIRCLE.slice(0, region.end)}`;
  }

  function wrapRow(region: Span, orientation: Orientation): FragmentRow {
    return {
      rowKey: "row-wrap",
      kind: "document",
      documentId: CIRCULAR_SOURCE.documentId,
      name: "Wrap insert",
      pastedResidues: "",
      region: "selection",
      selection: region,
      orientation,
      sourceMode: "template",
      design: null,
    };
  }

  function wrapDraft(region: Span, orientation: Orientation): AssemblyFragmentDraft {
    const residues = wrappedResidues(region);
    return {
      key: "row-wrap",
      name: "Wrap insert",
      residues: orientation === "+" ? residues : reverseComplement(residues),
      topology: "linear",
    };
  }

  function design(region: Span, orientation: Orientation) {
    return designTemplateRow({
      row: wrapRow(region, orientation),
      index: 0,
      draft: wrapDraft(region, orientation),
      pair: TAILS,
      source: CIRCULAR_SOURCE,
      region,
      circularAssembly: true,
      targetTmCelsius: 60,
    });
  }

  function expectedProduct(region: Span, orientation: Orientation): string {
    const residues = wrappedResidues(region);
    const regionResidues = orientation === "+" ? residues : reverseComplement(residues);
    return `${TAILS.forward.tail}${regionResidues}${reverseComplement(TAILS.reverse.tail)}`;
  }

  it("slices the wrapped region instead of refusing it", () => {
    const outcome = design(WRAP, "+");
    expect(outcome.ok, outcome.ok ? "designed" : `${outcome.code}: ${outcome.message}`).toBe(true);
  });

  it("keeps both product-relative footprints on a + row", () => {
    const outcome = design(WRAP, "+");
    if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
    const pair = outcome.design.pair;
    expect(pair.forward.bindingStart).toBe(0);
    expect(pair.forward.bindingEnd).toBe(pair.forward.bindingRegion.length);
    expect(pair.reverse.bindingEnd).toBe(200);
    expect(pair.reverse.bindingStart).toBe(200 - pair.reverse.bindingRegion.length);
    expect(outcome.design.amplicon?.residues).toBe(expectedProduct(WRAP, "+"));
    expect(outcome.design.amplicon?.wraps).toBe(true);
    expect(outcome.design.refusal).toBeNull();
  });

  it("reflects both footprints onto the reverse complement for a - row", () => {
    const outcome = design(WRAP, "-");
    if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
    const pair = outcome.design.pair;
    expect(pair.forward.bindingEnd).toBe(200);
    expect(pair.forward.bindingStart).toBe(200 - pair.forward.bindingRegion.length);
    expect(pair.reverse.bindingStart).toBe(0);
    expect(pair.reverse.bindingEnd).toBe(pair.reverse.bindingRegion.length);
    expect(outcome.design.amplicon?.residues).toBe(expectedProduct(WRAP, "-"));
    expect(outcome.design.amplicon?.wraps).toBe(true);
    expect(outcome.design.refusal).toBeNull();
  });

  it("maps a forward binding that itself crosses the origin to one part-relative span", () => {
    const outcome = design(EDGE_WRAP, "+");
    if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
    const pair = outcome.design.pair;
    // The first arc is 10 bases, so the forward footprint starts at source 590
    // and continues past the origin; the second-arc residue gets the 600 bp lap
    // offset and the primer still opens the 110 bp product at 0.
    expect(pair.forward.bindingStart).toBe(0);
    expect(pair.forward.bindingEnd).toBe(pair.forward.bindingRegion.length);
    expect(pair.reverse.bindingEnd).toBe(110);
    expect(pair.reverse.bindingStart).toBe(110 - pair.reverse.bindingRegion.length);
    expect(outcome.design.amplicon?.residues).toBe(expectedProduct(EDGE_WRAP, "+"));
    expect(outcome.design.amplicon?.wraps).toBe(true);
    expect(outcome.design.refusal).toBeNull();
  });

  it("reflects an origin-crossing binding footprint on a - row", () => {
    const outcome = design(EDGE_WRAP, "-");
    if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
    const pair = outcome.design.pair;
    expect(pair.forward.bindingEnd).toBe(110);
    expect(pair.forward.bindingStart).toBe(110 - pair.forward.bindingRegion.length);
    expect(pair.reverse.bindingStart).toBe(0);
    expect(pair.reverse.bindingEnd).toBe(pair.reverse.bindingRegion.length);
    expect(outcome.design.amplicon?.residues).toBe(expectedProduct(EDGE_WRAP, "-"));
    expect(outcome.design.amplicon?.wraps).toBe(true);
    expect(outcome.design.refusal).toBeNull();
  });
});
