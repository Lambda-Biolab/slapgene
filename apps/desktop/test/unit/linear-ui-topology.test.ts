/**
 * The product topology control: one declared choice, not a "circular only"
 * checkbox.
 *
 * The desktop unit suite runs in Node without jsdom, so the option block is
 * rendered to static markup and the assertions read the semantics a screen
 * reader and a test both see: two radios in one named group, exactly one
 * checked, descriptions tied by `aria-describedby`, and copy that no longer
 * claims a false linear mode. The orchestrator owns the state and filtering;
 * these tests pin the component contract it passes into.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  ProductTopologyChoice,
  type ProductTopology,
} from "../../src/renderer/src/components/assembly/linear-topology-choice";
import { productTopologySummary } from "../../src/renderer/src/components/assembly/assembly-derivations";
import { showsClosingIntent } from "../../src/renderer/src/components/assembly/assembly-derivations";

const noop = (): void => undefined;

function renderChoice(
  topology: ProductTopology,
  overrides: Partial<Parameters<typeof ProductTopologyChoice>[0]> = {},
): string {
  return renderToStaticMarkup(
    createElement(ProductTopologyChoice, {
      productTopology: topology,
      onProductTopologyChange: noop,
      ...overrides,
    }),
  );
}

function optionMarkup(html: string, value: ProductTopology): string {
  const start = html.indexOf(`data-testid="assembly-topology-${value}"`);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</label>", start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

describe("product topology choice", () => {
  it("renders two radios in one group and checks the declared topology", () => {
    const html = renderChoice("linear");

    expect(html).toContain('data-testid="assembly-topology"');
    expect(html).toContain('data-topology="linear"');
    expect(html).toContain("<legend>Product topology</legend>");
    expect(html.split('type="radio"').length - 1).toBe(2);
    expect(html).toContain('name="assembly-product-topology"');
    expect(html).toContain('value="circular"');
    expect(html).toContain('value="linear"');

    expect(optionMarkup(html, "linear")).toContain('data-checked="true"');
    expect(optionMarkup(html, "circular")).toContain('data-checked="false"');
    expect(optionMarkup(html, "linear")).toContain(
      'aria-describedby="assembly-topology-linear-description"',
    );
  });

  it("checks the circular option when the orchestrator declares circular", () => {
    const html = renderChoice("circular");

    expect(optionMarkup(html, "circular")).toContain('data-checked="true"');
    expect(optionMarkup(html, "linear")).toContain('data-checked="false"');
  });

  it("never offers a label that says circular products only", () => {
    for (const topology of ["circular", "linear"] as const) {
      const html = renderChoice(topology);
      expect(html).not.toContain("Circular products only");
      expect(html).not.toContain('type="checkbox"');
    }
  });

  it("states the candidate and redesign contract beside the choice", () => {
    const html = renderChoice("linear", {
      redesignNotice:
        "Topology changed from circular to linear; the circular primer pairs were invalidated.",
    });

    expect(html).toContain(
      "Linear product: the parts are ordered end to end, with two free ends and no closing homology tail.",
    );
    expect(html).toContain("Changing the topology invalidates the topology-dependent primer pairs");
    expect(html).toContain("offers only candidates of the chosen topology");
    expect(html).toContain('data-testid="assembly-topology-change-notice"');
    expect(html).toContain("Topology changed from circular to linear");
  });

  it("places a compact closing-junction intent control in the design step", () => {
    // Renamed from "composes the topology choice on Product": the control moved
    // to Vector/Fragments, so the design-step control is asserted here instead.
    const html = renderToStaticMarkup(
      createElement(ProductTopologyChoice, {
        compact: true,
        productTopology: "linear",
        onProductTopologyChange: noop,
        testIdPrefix: "assembly-intent",
      }),
    );

    expect(html).toContain("<legend>Closing-junction intent</legend>");
    expect(html).toContain('data-testid="assembly-intent-topology"');
    expect(html).toContain('data-testid="assembly-intent-topology-linear"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain("Close the last junction");
    expect(html).toContain("Keep two free ends");
    expect(html).toContain('data-testid="assembly-intent-topology-summary"');
    expect(html).toContain("Linear product: the parts are ordered end to end");
  });

  it("offers the closing intent to every non-Golden-Gate assembly", () => {
    const base = { productTopology: "circular" as const, onProductTopologyChange: noop };
    expect(showsClosingIntent({ ...base, isGoldenGate: false })).toBe(true);
    // Golden Gate topology comes from the enzyme's ligation product.
    expect(showsClosingIntent({ ...base, isGoldenGate: true })).toBe(false);
    expect(showsClosingIntent({ ...base, isGoldenGate: false, productTopology: undefined })).toBe(
      false,
    );
  });

  it("words the Product topology from the product's verified joins, not the intent", () => {
    // Renamed from the Product card assertion: the product now reports only its
    // own verified topology, from the same frozen summary the coordinator uses.
    expect(
      productTopologySummary({
        topology: "circular",
        composition: [1, 2, 3],
        terminalJunctions: [{ closure: false }, { closure: false }, { closure: true }],
      }),
    ).toEqual({ topology: "circular", joins: 3, freeEnds: 0, closingJoin: true });
    expect(
      productTopologySummary({
        topology: "linear",
        composition: [1, 2],
        terminalJunctions: [{ closure: false }],
      }),
    ).toEqual({ topology: "linear", joins: 1, freeEnds: 2, closingJoin: false });
  });
});
