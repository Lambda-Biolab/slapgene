/**
 * Primer inspection on a linear product.
 *
 * The terminal reverse primer intentionally has no closing homology tail: a
 * linear product has two free ends and no closing junction, so the absence is
 * the expected design. A tail still present after a topology change is named
 * as a stale circular design instead of being shown as a valid closing arm.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AssemblyPrimerPairView,
  AssemblyPrimerView,
} from "../../src/renderer/src/assembly-model";
import { PrimerPairEditor } from "../../src/renderer/src/components/wizard/PrimerPairEditor";
import { inspectPrimer } from "../../src/renderer/src/components/wizard/primer-inspection";

const BINDING = "ACGTACGTACGTACGTACGT";
const noop = (): void => undefined;

function primer(overrides: Partial<AssemblyPrimerView> = {}): AssemblyPrimerView {
  return {
    name: "insert_forward",
    sequence: `${"G".repeat(20)}${BINDING}`,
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
    reverse: primer({
      name: "insert_reverse",
      sequence: `${"C".repeat(20)}${BINDING}`,
      tail: "C".repeat(20),
      bindingStart: 180,
      bindingEnd: 200,
    }),
    ...overrides,
  };
}

function renderEditor(view: AssemblyPrimerPairView): string {
  return renderToStaticMarkup(
    createElement(PrimerPairEditor, {
      pair: view,
      amplicon: { start: 0, end: 200, length: 200 },
      refusal: null,
      origin: "designed",
      sectionId: "0",
      onChange: noop,
      productTopology: "linear",
      terminalReverse: true,
      source: { origin: 180, length: 1000 },
    }),
  );
}

function visibleText(markup: string): string {
  return markup
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;|&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

function elementMarkup(html: string, testId: string): string {
  const marker = html.indexOf(`data-testid="${testId}"`);
  expect(marker).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<p", marker);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</p>", marker);
  expect(end).toBeGreaterThan(marker);
  return html.slice(start, end);
}

describe("terminal reverse primer on a linear product", () => {
  it("states the absent closing tail as expected, not an error", () => {
    const row = inspectPrimer(primer({ tail: "", sequence: BINDING }), "reverse", {
      productTopology: "linear",
      terminalReverse: true,
    });

    expect(row.terminalTailState).toBe("expected-absent");
    expect(row.terminalTailText).toContain("No closing 5′ homology tail");
    expect(row.terminalTailText).toContain("expected");
  });

  it("names a remaining closing tail as a stale circular design", () => {
    const row = inspectPrimer(pair().reverse, "reverse", {
      productTopology: "linear",
      terminalReverse: true,
    });

    expect(row.terminalTailState).toBe("stale-circular");
    expect(row.terminalTailText).toContain("stale circular design");
    expect(row.terminalTailText).toContain("regenerate");
  });

  it("does not treat a forward primer or a non-terminal reverse primer as terminal", () => {
    const forward = inspectPrimer(primer(), "forward", {
      productTopology: "linear",
      terminalReverse: true,
    });
    const nonTerminal = inspectPrimer(pair().reverse, "reverse", {
      productTopology: "linear",
      terminalReverse: false,
    });

    expect(forward.terminalTailText).toBeNull();
    expect(nonTerminal.terminalTailText).toBeNull();
  });
});

describe("primer editor presentation for a linear terminal primer", () => {
  it("renders the expected absence with a status role, not an alert", () => {
    const html = renderEditor(
      pair({
        reverse: primer({
          name: "insert_reverse",
          sequence: BINDING,
          tail: "",
          bindingStart: 180,
          bindingEnd: 200,
        }),
      }),
    );
    const notice = elementMarkup(html, "assembly-primer-terminal-tail-0-1");

    expect(notice).toContain('role="status"');
    expect(notice).toContain('data-state="expected-absent"');
    expect(notice).not.toContain("modal__error");
    expect(notice).toContain("No closing 5′ homology tail");
  });

  it("renders a stale circular tail as an alert", () => {
    const html = renderEditor(pair());
    const notice = elementMarkup(html, "assembly-primer-terminal-tail-0-1");

    expect(notice).toContain('role="alert"');
    expect(notice).toContain('data-state="stale-circular"');
    expect(notice).toContain("modal__error");
    expect(notice).toContain("regenerate the pair");
  });

  it("still shows the full sequence, Tm, GC, source coordinates and amplicon", () => {
    const html = renderEditor(pair());

    expect(html).toContain("GGGGGGGGGGGGGGGGGGGGACGTACGTACGTACGTACGT");
    expect(visibleText(html)).toContain("Tm 61.2 °C");
    expect(visibleText(html)).toContain("binding GC 55.0%");
    expect(visibleText(html)).toContain("source 201–220");
    expect(html).toContain("Amplified region 1..200");
  });
});
