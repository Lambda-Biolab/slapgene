/**
 * The Enzyme site insertion tool: what it inserts and what it says about it.
 *
 * The desktop unit suite runs in a Node environment (there is no jsdom or
 * @testing-library in this repo), so the components are rendered to static
 * markup and the assertions read the text the user receives. The insertion
 * values themselves come from `primer-insertion-catalog`, so the cases here
 * prove that the summary separates the catalog motif from the flank the user
 * added, that a degenerate motif warns instead of posing as a definite oligo,
 * and that Insert hands the composed insertion to the caller once.
 */
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { EnzymeDefinition } from "@slapgene/science";

import { PrimerEnzymeInsertion } from "../../src/renderer/src/components/primer/PrimerEnzymeInsertion";
import {
  EnzymeInsertionSummary,
  InsertionActions,
} from "../../src/renderer/src/components/primer/PrimerInsertionParts";
import {
  enzymeInsertion,
  findInsertionEnzyme,
} from "../../src/renderer/src/components/primer/primer-insertion-catalog";
import type { PrimerInsertionResolution } from "../../src/renderer/src/components/primer/primer-insertion-catalog";

const ECO_RI = requiredEnzyme("EcoRI");
const ECO_RII = requiredEnzyme("EcoRII");

function requiredEnzyme(name: string): EnzymeDefinition {
  const enzyme = findInsertionEnzyme(name);
  if (enzyme === null) throw new Error(`the shipped catalog lost ${name}`);
  return enzyme;
}

function renderTool(props: {
  readonly initialEnzyme?: string;
  readonly upstreamSuggestion?: string;
}): string {
  return renderToStaticMarkup(
    createElement(PrimerEnzymeInsertion, { ...props, onInsert: () => undefined }),
  );
}

function renderSummary(enzyme: EnzymeDefinition, resolution: PrimerInsertionResolution): string {
  return renderToStaticMarkup(createElement(EnzymeInsertionSummary, { enzyme, resolution }));
}

/** The visible text of the element carrying `data-testid="…"`, or null. */
function textOf(markup: string, testId: string): string | null {
  const pattern = new RegExp(`data-testid="${testId}"[^>]*>(.*?)</(?:p|span|div)>`, "u");
  const inner = pattern.exec(markup)?.[1];
  if (inner === undefined) return null;
  return inner
    .replace(/<[^>]*>/gu, " ")
    .replace(/&#x27;|&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
}

describe("enzyme insertion tool", () => {
  it("opens with EcoRI and states that no flank is added", () => {
    const markup = renderTool({});

    expect(textOf(markup, "primer-enzyme-recognition")).toBe("GAATTC");
    expect(textOf(markup, "primer-enzyme-motif-summary")).toBe(
      "Motif GAATTC · 6 bases · the enzyme site",
    );
    expect(textOf(markup, "primer-enzyme-flank-summary")).toBe(
      "No flank added: the insertion is the enzyme site alone.",
    );
    expect(textOf(markup, "primer-enzyme-ambiguity-warning")).toBeNull();
  });

  it("warns that a degenerate catalog motif is not a definite A/C/G/T sequence", () => {
    const markup = renderTool({ initialEnzyme: "EcoRII" });

    expect(textOf(markup, "primer-enzyme-recognition")).toBe("CCWGG");
    const warning = textOf(markup, "primer-enzyme-ambiguity-warning");
    expect(warning).toContain("IUPAC ambiguity code W");
    expect(warning).toContain("CCWGG");
    expect(warning).toContain("not a definite A/C/G/T sequence");
  });

  it("keeps the published ambiguous motif in the insertion it hands to the caller", () => {
    const resolution = enzymeInsertion({ enzyme: "EcoRII" });
    expect(resolution.ok).toBe(true);
    if (!resolution.ok) throw new Error("expected EcoRII to resolve");
    expect(resolution.insertion.sequence).toBe("CCWGG");

    const markup = renderSummary(ECO_RII, resolution);
    expect(textOf(markup, "primer-enzyme-motif-summary")).toContain("CCWGG");
    expect(textOf(markup, "primer-enzyme-ambiguity-warning")).not.toBeNull();
  });
});

describe("enzyme insertion summary", () => {
  it("names the flank bases, its length and its 5' position", () => {
    const markup = renderSummary(
      ECO_RI,
      enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "TTGACC" }),
    );

    expect(textOf(markup, "primer-enzyme-flank-summary")).toBe(
      "Added flank TTGACC · 6 bases · 5' of the motif",
    );
    expect(textOf(markup, "primer-enzyme-motif-summary")).toBe(
      "Motif GAATTC · 6 bases · the enzyme site",
    );
  });

  it("says where the flank lands once the segment is reverse complemented", () => {
    const markup = renderSummary(
      ECO_RI,
      enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "TTGACC", reverseComplemented: true }),
    );

    expect(textOf(markup, "primer-enzyme-flank-summary")).toBe(
      "Added flank GGTCAA · 6 bases · 3' of the motif",
    );
    expect(textOf(markup, "primer-enzyme-ambiguity-warning")).toBeNull();
  });

  it("still names the motif when the flank is refused", () => {
    const refused = enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "CAGTN" });
    const markup = renderSummary(ECO_RI, refused);

    expect(refused.ok).toBe(false);
    expect(textOf(markup, "primer-enzyme-motif-summary")).toBe(
      "Motif GAATTC · 6 bases · the enzyme site",
    );
    expect(textOf(markup, "primer-enzyme-flank-summary")).toBe(
      "No flank added: the insertion is the enzyme site alone.",
    );
  });
});

/** The first element in `node` whose props carry `testId`. */
function findByTestId(node: ReactNode, testId: string): ReactElement | null {
  if (node === null || typeof node !== "object" || !("props" in node)) return null;
  const element = node as ReactElement<Record<string, unknown>>;
  if (element.props["data-testid"] === testId) return element;
  const children = element.props["children"] as ReactNode;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const found = findByTestId(child, testId);
    if (found !== null) return found;
  }
  return null;
}

describe("enzyme insertion action", () => {
  it("hands the composed insertion to the caller once", () => {
    const onInsert = vi.fn();
    const resolution = enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "TTGACC" });
    const tree = InsertionActions({
      disabled: false,
      resolution,
      testId: "primer-enzyme-insert",
      onInsert,
    });

    const button = findByTestId(tree, "primer-enzyme-insert");
    expect(button?.props["disabled"]).toBe(false);
    (button?.props["onClick"] as () => void)();

    expect(onInsert).toHaveBeenCalledTimes(1);
    expect(onInsert).toHaveBeenCalledWith(resolution.ok ? resolution.insertion : null);
  });

  it("cannot insert a refused composition", () => {
    const onInsert = vi.fn();
    const tree = InsertionActions({
      disabled: false,
      resolution: enzymeInsertion({ enzyme: "EcoRI", upstreamBases: "CAGTN" }),
      testId: "primer-enzyme-insert",
      onInsert,
    });

    const button = findByTestId(tree, "primer-enzyme-insert");
    expect(button?.props["disabled"]).toBe(true);
    expect(onInsert).not.toHaveBeenCalled();
  });
});
