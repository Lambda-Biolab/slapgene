/**
 * The pinned readiness cell's own rendering.
 *
 * The desktop unit suite runs in Node without jsdom, so the panel is rendered
 * to static markup. The action is the reported defect's remedy: a block that
 * stays visible at 1280x800 must offer the design call itself, wired to the
 * host's handler, and must not duplicate the call when the code does not match.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  VECTOR_PRIMERS_REQUIRED_CODE,
  type AssemblyReadiness,
} from "../../src/renderer/src/assembly-readiness";
import { GibsonReadinessPanel } from "../../src/renderer/src/components/assembly/gibson-readiness";

const READINESS: AssemblyReadiness = {
  phase: "blocked",
  preparation: {
    sourceDocumentId: "doc-vector",
    sourceRevision: 1,
    topology: "circular",
    removed: null,
    retainedLength: 7235,
    requiresPcr: true,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "missing",
    overlaps: [],
  },
  reason: {
    code: VECTOR_PRIMERS_REQUIRED_CODE,
    message: "The vector backbone is opened by PCR, but no vector primer pair is designed",
    tab: "vector",
    nextAction: "Design the required vector and template PCR primers",
    target: { kind: "primer-design", occurrenceId: "vector" },
  },
};

const IDENTITY_READINESS: AssemblyReadiness = {
  phase: "blocked",
  preparation: READINESS.preparation,
  reason: {
    code: "assembly.wizard.vector-pcr-identity",
    message: "The vector PCR product does not match the retained backbone",
    tab: "vector",
    nextAction: "Redesign the vector PCR primers so their product equals the retained backbone",
    target: { kind: "primer-design", occurrenceId: "vector" },
  },
};

function render(
  action?: {
    readonly code: string;
    readonly busy: boolean;
    readonly disabled: boolean;
  },
  options: {
    readonly currentTab?: "vector" | "fragments" | "product";
    readonly readiness?: AssemblyReadiness;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(GibsonReadinessPanel, {
      readiness: options.readiness ?? READINESS,
      testId: "assembly-readiness-vector",
      ...(options.currentTab === undefined ? {} : { currentTab: options.currentTab }),
      ...(action === undefined
        ? {}
        : {
            action: {
              ...action,
              label: "Design PCR primers",
              onSelect: (): void => undefined,
            },
          }),
    }),
  );
}

describe("GibsonReadinessPanel > design action", () => {
  it("offers the host handler for the vector-primer code, without repeating the tab", () => {
    const html = render({ code: VECTOR_PRIMERS_REQUIRED_CODE, busy: false, disabled: false });
    expect(html).toContain('data-testid="assembly-readiness-vector-action"');
    expect(html).toContain("Design PCR primers");
    expect(html).toContain("Design the required vector and template PCR primers");
    expect(html).not.toContain("Open the Vector step");
  });

  it("renders no action when the host supplies one for another code", () => {
    const html = render({ code: "assembly.wizard.overlap-invalid", busy: false, disabled: false });
    expect(html).not.toContain("assembly-readiness-vector-action");
  });

  it("renders the in-flight state disabled", () => {
    const html = render({ code: VECTOR_PRIMERS_REQUIRED_CODE, busy: true, disabled: false });
    expect(html).toContain("Designing…");
    expect(html).toContain("disabled");
  });

  it("forwards the panel's tab so a block on its own step names no other step", () => {
    const own = render(undefined, { currentTab: "vector", readiness: IDENTITY_READINESS });
    expect(own).toContain("Redesign the vector PCR primers");
    expect(own).not.toContain("Open the Vector step");

    const elsewhere = render(undefined, { currentTab: "product", readiness: IDENTITY_READINESS });
    expect(elsewhere).toContain("Open the Vector step");
  });
});
