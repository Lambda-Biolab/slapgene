/**
 * The Fragment tab's base-level primer view and its physical frame.
 *
 * The desktop unit suite has no jsdom, so the primer editor and the binding
 * context are rendered to static markup. The window itself is OVE's and is not
 * mounted here; these tests pin the contract the wizard supplies it: the
 * science-shaped hybridization built from published fields, the template
 * residues recovered from the designed amplicon, the named unavailable states,
 * and the top-strand order a reverse row prints in.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft, reverseComplementResidues } from "@slapgene/core";

import type {
  AssemblyPrimerPairView,
  AssemblyPrimerView,
} from "../../src/renderer/src/assembly-model";
import type { PlannedPart } from "../../src/renderer/src/assembly-wizard-model";
import { PrimerPairEditor } from "../../src/renderer/src/components/wizard/PrimerPairEditor";
import {
  primerBindingContext,
  primerBindingContextReason,
  primerBindingFrameText,
} from "../../src/renderer/src/components/wizard/primer-binding-context";
import {
  primerDisplayFrame,
  primerSegmentsInFrame,
  type PrimerSegment,
} from "../../src/renderer/src/components/wizard/primer-inspection";

const noop = (): void => undefined;

const TEMPLATE = "ACGTTGCAAGTCCTAGGATC";
const FORWARD_BINDING = TEMPLATE.slice(0, 10);
const REVERSE_BINDING = reverseComplementResidues(TEMPLATE.slice(10), "dna");
const FORWARD_TAIL = "GGGG";
const REVERSE_TAIL = "CCCC";

function primer(overrides: Partial<AssemblyPrimerView> = {}): AssemblyPrimerView {
  return {
    name: "insert_forward",
    sequence: `${FORWARD_TAIL}${FORWARD_BINDING}`,
    bindingRegion: FORWARD_BINDING,
    tail: FORWARD_TAIL,
    siteExtension: "",
    overlapLength: FORWARD_TAIL.length,
    tmCelsius: 61.2,
    overlapTmCelsius: 52,
    gcPercent: 55,
    bindingStart: 0,
    bindingEnd: 10,
    ...overrides,
  };
}

function pair(overrides: Partial<AssemblyPrimerPairView> = {}): AssemblyPrimerPairView {
  return {
    forward: primer(),
    reverse: primer({
      name: "insert_reverse",
      sequence: `${REVERSE_TAIL}${REVERSE_BINDING}`,
      bindingRegion: REVERSE_BINDING,
      tail: REVERSE_TAIL,
      bindingStart: 10,
      bindingEnd: 20,
    }),
    ...overrides,
  };
}

function plannedPart(overrides: Partial<PlannedPart> = {}): PlannedPart {
  return {
    rowKey: "row-1",
    name: "Insert donor",
    residues: TEMPLATE,
    topology: "linear",
    orientation: "+",
    origin: 0,
    length: TEMPLATE.length,
    ...overrides,
  };
}

function renderEditor(view: AssemblyPrimerPairView): string {
  return renderToStaticMarkup(
    createElement(PrimerPairEditor, {
      pair: view,
      amplicon: { start: 0, end: TEMPLATE.length, length: TEMPLATE.length },
      refusal: null,
      origin: "designed",
      sectionId: "0",
      onChange: noop,
    }),
  );
}

/** The markup of one rendered element, from its test id to the next close tag. */
function elementMarkup(html: string, testId: string, close: string): string {
  const start = html.indexOf(`data-testid="${testId}"`);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf(close, start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

describe("primer binding context", () => {
  it("copies the forward pair's published split into a science site", () => {
    const output = primerBindingContext(plannedPart(), pair(), "forward")?.hybridization ?? null;
    expect(output).not.toBeNull();
    if (output === null) return;
    expect(output.primer).toBe(`${FORWARD_TAIL}${FORWARD_BINDING}`);
    expect(output.length).toBe(14);
    expect(output.gcPercent).toBe(55);
    expect(output.preferredSiteMatched).toBe(true);
    expect(output.sites).toHaveLength(1);
    const site = output.sites[0];
    if (site === undefined) throw new Error("no site");
    expect(site.start).toBe(0);
    expect(site.end).toBe(10);
    expect(site.strand).toBe(1);
    expect(site.annealedSequence).toBe(FORWARD_BINDING);
    expect(site.extensionSequence).toBe(FORWARD_TAIL);
    expect(site.footprint).toBe(FORWARD_BINDING);
    expect(site.tmCelsius).toBe(61.2);
    expect(site.tmStatus).toBe("evaluated");
  });

  it("reads the reverse primer's footprint back onto the top strand", () => {
    const output = primerBindingContext(plannedPart(), pair(), "reverse")?.hybridization ?? null;
    expect(output).not.toBeNull();
    if (output === null) return;
    const site = output.sites[0];
    if (site === undefined) throw new Error("no site");
    expect(site.strand).toBe(-1);
    expect(site.annealedSequence).toBe(REVERSE_BINDING);
    expect(site.footprint).toBe(TEMPLATE.slice(10));
    expect(site.start).toBe(10);
    expect(site.end).toBe(20);
  });

  it("refuses a pair with no single-line footprint instead of drawing one", () => {
    const noFootprint = pair({
      forward: primer({ bindingStart: null, bindingEnd: null, bindingRegion: FORWARD_BINDING }),
    });
    expect(primerBindingContext(plannedPart(), noFootprint, "forward")).toBeNull();
    const inverted = pair({
      forward: primer({ bindingStart: 10, bindingEnd: 5, bindingRegion: FORWARD_BINDING }),
    });
    expect(primerBindingContext(plannedPart(), inverted, "forward")).toBeNull();
  });
});

describe("primer template and context", () => {
  it("uses the row's planned residues as the design template", () => {
    expect(primerBindingContext(plannedPart(), pair(), "forward")?.document.residues).toBe(
      TEMPLATE,
    );
  });

  it("builds a template document with the published footprint", () => {
    const context = primerBindingContext(plannedPart(), pair(), "reverse");
    expect(context).not.toBeNull();
    if (context === null) return;
    expect(context.document.residues).toBe(TEMPLATE);
    expect(context.document.topology).toBe("linear");
    expect(context.hybridization.sites[0]?.footprint).toBe(TEMPLATE.slice(10));
  });

  it("names why a side has no window", () => {
    expect(primerBindingContextReason(null, pair(), "forward")).toContain("no planned sequence");
    expect(primerBindingContextReason(plannedPart(), null, "forward")).toContain(
      "No designed pair",
    );
    expect(
      primerBindingContextReason(
        plannedPart(),
        pair({ forward: primer({ bindingStart: null, bindingEnd: null }) }),
        "forward",
      ),
    ).toContain("no single-line binding footprint");
    expect(primerBindingContextReason(plannedPart({ residues: "" }), pair(), "forward")).toContain(
      "no template residues",
    );
  });

  it("states each side's frame in top-strand order and that only the footprint is drawn", () => {
    expect(primerBindingFrameText("forward")).toContain(
      "unpaired 5′ extension lies to the left of the 3′ annealing footprint",
    );
    expect(primerBindingFrameText("reverse")).toContain(
      "unpaired 5′ extension lies to the right of the 3′ annealing footprint",
    );
    expect(primerBindingFrameText("forward")).toContain(
      "only the annealed footprint is drawn on the template",
    );
  });
});

describe("primer frame for both rows", () => {
  const segments: readonly PrimerSegment[] = [
    { kind: "tail", length: 4, bases: "CCCC" },
    { kind: "binding", length: 10, bases: "ACGT" },
  ];

  it("keeps the forward row's primer order", () => {
    expect(primerDisplayFrame("forward")).toBe("primer");
    expect(primerSegmentsInFrame(segments, "forward").map((segment) => segment.kind)).toEqual([
      "tail",
      "binding",
    ]);
  });

  it("keeps the reverse row in primer order beneath its 5′→3′ oligo field", () => {
    expect(primerDisplayFrame("reverse")).toBe("primer");
    expect(primerSegmentsInFrame(segments, "reverse").map((segment) => segment.kind)).toEqual([
      "tail",
      "binding",
    ]);
  });

  it("prints the reverse row's split and bar in primer order", () => {
    const html = renderEditor(pair());
    const split = elementMarkup(html, "assembly-primer-split-0-1", "</dl>");
    expect(split).toContain('data-frame="primer"');
    const annealing = split.indexOf("3′ annealing");
    const tail = split.indexOf("5′ homology tail");
    expect(annealing).toBeGreaterThan(-1);
    expect(tail).toBeGreaterThan(-1);
    expect(tail).toBeLessThan(annealing);
    // The bar's segments carry the same order as the list beside it.
    const bar = elementMarkup(html, "assembly-primer-footprint-0-1", "</div>");
    const firstBindingSegment = bar.indexOf('data-segment="binding"');
    const firstTailSegment = bar.indexOf('data-segment="tail"');
    expect(firstBindingSegment).toBeGreaterThan(-1);
    expect(firstTailSegment).toBeGreaterThan(-1);
    expect(firstTailSegment).toBeLessThan(firstBindingSegment);
    expect(split).toContain("template bases 11–20");
    expect(html).toContain("Oligo 5′→3′ order (5′ left · 3′ right)");
  });

  it("keeps the forward row in primer order with the 5' tail first", () => {
    const html = renderEditor(pair());
    expect(html).toContain('data-frame="primer"');
    expect(html).toContain("Oligo 5′→3′ order (5′ left · 3′ right)");
  });
});

describe("binding context helpers", () => {
  it("keeps the row's own topology in the throwaway window", () => {
    const context = primerBindingContext(
      plannedPart({ topology: "circular", residues: TEMPLATE }),
      pair(),
      "forward",
    );
    expect(context?.document.topology).toBe("circular");
    expect(context?.document.residues).toBe(TEMPLATE);
  });

  it("uses a throwaway document, never the open one", () => {
    const open = moleculeDocumentFromDraft({
      documentId: "open-insert",
      name: "Open insert",
      molecule: "dna",
      topology: "circular",
      residues: TEMPLATE,
    });
    const context = primerBindingContext(plannedPart(), pair(), "forward");
    expect(context?.document.documentId).not.toBe(open.documentId);
    expect(context?.document.revision).toBe(0);
    expect(context?.document.topology).toBe("linear");
  });
});
