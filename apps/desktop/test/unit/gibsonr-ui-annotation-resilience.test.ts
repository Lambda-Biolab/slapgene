/**
 * The Product tab's one status and its annotation-independent map.
 *
 * Two defects this pins:
 *
 *  - the Product tab drew a science-derived `Ready` beside the orchestrator's
 *    `AssemblyReadiness`, so an annotation-only error produced a green status
 *    next to a blocked one;
 *  - the Product map was gated on a successful create plan, so it disappeared
 *    when annotation mapping refused even though the science had produced the
 *    molecule.
 *
 * The desktop unit suite runs in Node without jsdom, so the quadrants render to
 * static markup with the test-only OVE stub (vitest.config.mts). The assertion
 * is the contract the host reads: the preview's frame exists whenever a payload
 * is supplied, the empty state does not, the readiness panel is the only status,
 * and the annotation notice is a warning beside the map, not a replacement.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AssemblyReadiness,
  PreparationReadiness,
} from "../../src/renderer/src/assembly-readiness";
import type {
  AssemblySuccess,
  NamedError,
} from "../../src/renderer/src/components/assembly/assembly-helpers";
import { ProductPreviewQuadrant } from "../../src/renderer/src/components/assembly/product-previews";
import { ProductValidationQuadrant } from "../../src/renderer/src/components/assembly/product-step";
import type { CreateDocumentPayload } from "../../src/shared/ipc";

const RESIDUES = "ACGT".repeat(25);
const noop = (): void => undefined;

function payload(overrides: Partial<CreateDocumentPayload> = {}): CreateDocumentPayload {
  return {
    name: "Product",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    ...overrides,
  };
}

function success(): AssemblySuccess {
  return {
    ok: true,
    mode: "gibson",
    products: [
      {
        residues: RESIDUES,
        length: RESIDUES.length,
        topology: "circular",
        composition: [],
        junctions: [],
      },
    ],
    warnings: [],
  };
}

function preparation(): PreparationReadiness {
  return {
    sourceDocumentId: "vector",
    sourceRevision: 1,
    topology: "circular",
    removed: { kind: "range", start: 0, end: 10 },
    retainedLength: 90,
    requiresPcr: false,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "not-required",
    overlaps: [],
  };
}

function readinessError(code: string): AssemblyReadiness {
  return {
    phase: "error",
    preparation: preparation(),
    reason: {
      code,
      message: "Annotation refused two features that cross a junction",
      tab: "product",
      nextAction: "Review the product's annotations",
      target: { kind: "tab", tab: "product" },
    },
  };
}

function readinessReady(): AssemblyReadiness {
  return { phase: "ready", preparation: preparation() };
}

function previewQuadrant(
  overrides: Partial<Parameters<typeof ProductPreviewQuadrant>[0]> = {},
): string {
  return renderToStaticMarkup(
    createElement(ProductPreviewQuadrant, {
      selectedProduct: success().products[0] ?? null,
      previewPayload: payload(),
      junctions: [],
      onSelectionChange: () => {},
      ...overrides,
    }),
  );
}

interface ValidationOverrides {
  readonly readiness?: AssemblyReadiness | undefined;
  readonly createError?: string | null;
  readonly planError?: NamedError | null;
}

function validationQuadrant(overrides: ValidationOverrides = {}): string {
  return renderToStaticMarkup(
    createElement(ProductValidationQuadrant, {
      readiness: readinessReady(),
      outcome: success(),
      planError: null,
      running: false,
      rows: [],
      label: "Gibson Assembly",
      selectedIndex: 0,
      selectedProduct: success().products[0] ?? null,
      isGoldenGate: false,
      isTerminalHomology: true,
      historyNodeName: "Gibson Assembly",
      enzyme: "BsaI",
      operationName: "Gibson Assembly",
      createError: null,
      onChoose: noop,
      ...overrides,
    }),
  );
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("Product tab status", () => {
  it("renders the orchestrator readiness as the only status", () => {
    const html = validationQuadrant({ readiness: readinessError("annotation.refused") });

    // The compact readiness panel is the status; the science-derived one is gone.
    expect(html).toContain('data-testid="assembly-readiness-product"');
    expect(html).toContain('data-phase="error"');
    expect(html).toContain("annotation.refused");
    expect(html).not.toContain('data-testid="assembly-product-readiness"');

    // Exactly one status headline, and it is not the science's Ready.
    expect(occurrences(html, "<strong>Ready</strong>")).toBe(0);
  });

  it("shows no second Ready when the science outcome is ready", () => {
    const html = validationQuadrant();

    expect(html).not.toContain('data-testid="assembly-product-readiness"');
    expect(occurrences(html, "<strong>Ready</strong>")).toBe(1);
    expect(html).toContain('data-testid="assembly-readiness-product-phase"');
  });
});

describe("Product map", () => {
  it("renders the map from the payload whenever a product is selected", () => {
    const html = previewQuadrant();

    expect(html).toContain('data-testid="assembly-product-preview-frame"');
    expect(html).not.toContain('data-testid="assembly-product-preview-empty"');
    expect(html).toContain('data-testid="assembly-product-preview"');
  });

  it("ignores the create plan when the host supplies a preview payload", () => {
    const html = previewQuadrant({
      previewPayload: payload({ name: "Annotated product" }),
    });

    expect(html).toContain('data-testid="assembly-product-preview-frame"');
    expect(html).not.toContain('data-testid="assembly-product-preview-empty"');
  });

  it("keeps the map when readiness is an error", () => {
    const validation = validationQuadrant({ readiness: readinessError("annotation.refused") });
    const preview = previewQuadrant();

    expect(validation).not.toContain('data-testid="assembly-product-readiness"');
    expect(preview).toContain('data-testid="assembly-product-preview-frame"');
    expect(preview).not.toContain('data-testid="assembly-product-preview-empty"');
  });

  it("shows the idle hint instead of the map when no product is selected", () => {
    const html = previewQuadrant({ selectedProduct: null });

    expect(html).toContain('data-testid="assembly-product-preview-idle"');
    expect(html).not.toContain('data-testid="assembly-product-preview-frame"');
  });
});

describe("Product annotation notice", () => {
  it("shows the host's notice as a warning beside the map", () => {
    const html = previewQuadrant({
      annotationNotice: "2 features cross a junction and keep clipped spans.",
    });

    const notice = 'data-testid="assembly-product-annotation-notice"';
    expect(html).toContain(notice);
    expect(html).toContain("2 features cross a junction and keep clipped spans.");
    // The component states the invariant even with a terse host string.
    expect(html).toContain("clipped");
    expect(html).toContain("partial");
    expect(html).toContain('role="status"');
    // The notice is beside the map, never instead of it.
    expect(html).toContain('data-testid="assembly-product-preview-frame"');
    expect(html.indexOf(notice)).toBeLessThan(
      html.indexOf('data-testid="assembly-product-preview-frame"'),
    );
  });

  it("renders no notice when the host has none", () => {
    const html = previewQuadrant();

    expect(html).not.toContain('data-testid="assembly-product-annotation-notice"');
  });
});
