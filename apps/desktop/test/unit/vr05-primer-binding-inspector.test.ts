/**
 * VR05c: the distinct binding inspector over the published designed pair.
 *
 * The desktop unit suite has no DOM, so the inspector is rendered to static
 * markup. The real OVE preview window is covered by the existing preview model
 * and window tests plus the Electron spec; here the component contract is
 * pinned: the template frame and forward/reverse orientation are explicit, the
 * unpaired extension is named, GC and exact-match facts are present, the model
 * conditions live under Advanced analysis, and the existing unavailable state
 * stays honest.
 */
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AssemblyPrimerView } from "../../src/renderer/src/assembly-model";
import type { PlannedPart } from "../../src/renderer/src/assembly-wizard-model";
import { PrimerBindingInspector } from "../../src/renderer/src/components/wizard/PrimerPairEditor";
import { primerBindingFrameText } from "../../src/renderer/src/components/wizard/primer-binding-context";

const noop = (): void => undefined;
const BINDING = "ACGTACGTACGTACGTACGT";
const EXTENSION = "GGGGGGGGGGGGGGGGGGGG";
const TEMPLATE = `${EXTENSION}${BINDING}${"TTTTTTTTTT".repeat(2)}`;

function primer(overrides: Partial<AssemblyPrimerView> = {}): AssemblyPrimerView {
  return {
    name: "insert_forward",
    sequence: `${EXTENSION}${BINDING}`,
    bindingRegion: BINDING,
    tail: EXTENSION,
    siteExtension: "",
    overlapLength: EXTENSION.length,
    tmCelsius: 61.2,
    overlapTmCelsius: 52,
    gcPercent: 55,
    bindingStart: 20,
    bindingEnd: 40,
    ...overrides,
  };
}

function part(overrides: Partial<PlannedPart> = {}): PlannedPart {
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

function renderInspector(
  side: "forward" | "reverse",
  primerView: AssemblyPrimerView = primer(),
  partView: PlannedPart | null = part(),
): string {
  return renderToStaticMarkup(
    createElement(PrimerBindingInspector, {
      primer: primerView,
      side,
      part: partView,
      templateFeatures: [],
      headingRef: createRef<HTMLHeadingElement>(),
      onBack: noop,
    }),
  );
}

function elementText(html: string, testId: string): string {
  const marker = `data-testid="${testId}"`;
  const at = html.indexOf(marker);
  expect(at, `no ${testId}`).toBeGreaterThanOrEqual(0);
  const open = html.lastIndexOf("<", at);
  const tagName = /^<([a-z0-9]+)/iu.exec(html.slice(open))?.[1];
  if (tagName === undefined) throw new Error(`unreadable ${testId}`);
  const close = html.indexOf(`</${tagName}>`, at);
  return html.slice(open, close === -1 ? undefined : close + tagName.length + 3);
}

function textContent(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;|&apos;/gu, "'")
    .replace(/\s+/gu, " ")
    .trim();
}

describe("PrimerBindingInspector orientation and frame", () => {
  it("names the template frame, forward orientation and unpaired 5′ extension", () => {
    const html = renderInspector("forward");

    expect(html).toContain('data-coordinate-frame="template"');
    expect(html).toContain('data-side="forward"');
    expect(html).toContain('data-template-strand="+"');
    expect(html).toContain('data-orientation="forward"');
    expect(textContent(elementText(html, "assembly-primer-inspector-frame"))).toContain(
      primerBindingFrameText("forward"),
    );
    expect(elementText(html, "assembly-primer-inspector-context")).toContain("21–40 · Forward");
    expect(textContent(elementText(html, "assembly-primer-inspector-facts-direction"))).toContain(
      "Forward · + strand",
    );
    expect(textContent(elementText(html, "assembly-primer-inspector-facts-extension"))).toContain(
      "20 nt",
    );
    expect(textContent(elementText(html, "assembly-primer-inspector-facts-extension"))).toContain(
      EXTENSION,
    );
    // The label and value render once: dt carries the scope, dd the value.
    expect(textContent(elementText(html, "assembly-primer-inspector-facts-gc"))).toBe("55.0%");
    expect(textContent(html)).toContain("Binding GC 55.0%");
    expect(textContent(html)).not.toContain("GC GC");
    expect(elementText(html, "assembly-primer-inspector-facts-tm")).toContain("61.2 °C");
    expect(elementText(html, "assembly-primer-inspector-facts-length")).toContain("20 nt");
    expect(elementText(html, "assembly-primer-inspector-facts-sites")).toContain("1 designed site");
    expect(elementText(html, "assembly-primer-inspector-selected")).toContain(
      "Selected binding site 21–40 · 20 nt",
    );
  });

  it("states the reverse primer's actual top-strand template orientation", () => {
    const html = renderInspector("reverse", primer({ name: "insert_reverse" }));

    expect(html).toContain('data-side="reverse"');
    expect(html).toContain('data-template-strand="-"');
    expect(html).toContain('data-orientation="reverse"');
    expect(textContent(elementText(html, "assembly-primer-inspector-frame"))).toContain(
      primerBindingFrameText("reverse"),
    );
    expect(elementText(html, "assembly-primer-inspector-context")).toContain("21–40 · Reverse");
    expect(textContent(elementText(html, "assembly-primer-inspector-facts-direction"))).toContain(
      "Reverse · - strand",
    );
  });

  it("places GC, mismatch and model conditions under native keyboard-operable Details", () => {
    const html = renderInspector("forward");

    expect(html).toContain('<details class="primer-inspector__advanced"');
    expect(html).toContain("<summary>Advanced analysis</summary>");
    const detailsStart = html.indexOf('<details class="primer-inspector__advanced"');
    const detailsEnd = html.indexOf("</details>", detailsStart);
    expect(detailsStart).toBeGreaterThan(-1);
    expect(detailsEnd).toBeGreaterThan(detailsStart);
    const details = html.slice(detailsStart, detailsEnd);
    for (const testId of [
      "assembly-primer-inspector-facts-gc",
      "assembly-primer-inspector-facts-mismatch",
      "assembly-primer-inspector-facts-model",
    ]) {
      expect(details, `${testId} lives under Advanced analysis`).toContain(
        `data-testid="${testId}"`,
      );
    }
    const gc = textContent(elementText(html, "assembly-primer-inspector-facts-gc"));
    expect(gc).toBe("55.0%");
    expect(textContent(details)).toContain("Binding GC 55.0%");
    const mismatch = textContent(elementText(html, "assembly-primer-inspector-facts-mismatch"));
    expect(mismatch).toContain("none");
    const model = textContent(elementText(html, "assembly-primer-inspector-facts-model"));
    expect(model).toContain("DNA_NN4");
    expect(model).toMatch(/50 mM/u);
    expect(model).toMatch(/250 nM/u);
    expect(details).toContain("No advanced binding analysis");
  });

  it("states the honest unavailable binding GC under Details once", () => {
    const html = renderInspector(
      "forward",
      primer({ bindingRegion: "", bindingStart: null, bindingEnd: null }),
    );
    const facts = textContent(elementText(html, "assembly-primer-inspector-facts"));
    expect(facts).not.toContain("GC");
    expect(textContent(elementText(html, "assembly-primer-inspector-facts-gc"))).toBe(
      "unavailable",
    );
    expect(textContent(html)).toContain("Binding GC unavailable");
    expect(textContent(html)).not.toContain("GC GC");
  });

  it("keeps the named unavailable state and no fabricated template for a missing footprint", () => {
    const html = renderInspector("forward", primer({ bindingStart: null, bindingEnd: null }));

    expect(html).toContain('data-testid="assembly-primer-inspector-unavailable"');
    expect(html).toContain("no single-line binding footprint");
    expect(html).not.toContain('data-testid="primer-hybridization-preview"');
  });

  it("reports extension honestly when there is no published annealed region", () => {
    const html = renderInspector(
      "forward",
      primer({ bindingRegion: "", bindingStart: null, bindingEnd: null }),
    );
    const facts = textContent(elementText(html, "assembly-primer-inspector-facts"));

    expect(facts).toContain("extension unavailable");
  });

  it("states the unpaired extension side and that only the annealed footprint is drawn", () => {
    expect(primerBindingFrameText("forward")).toContain(
      "unpaired 5′ extension lies to the left of the 3′ annealing footprint",
    );
    expect(primerBindingFrameText("forward")).toContain(
      "only the annealed footprint is drawn on the template",
    );
    expect(primerBindingFrameText("reverse")).toContain(
      "unpaired 5′ extension lies to the right of the 3′ annealing footprint",
    );
    expect(primerBindingFrameText("reverse")).toContain(
      "only the annealed footprint is drawn on the template",
    );
  });
});
