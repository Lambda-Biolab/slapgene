/**
 * The linear product preview.
 *
 * The preview reads the same create payload the document will receive: actual
 * product residues, mapped features and the designed primers. A linear payload
 * draws a linear frame, labels both free ends, and lists the adapter-resolved
 * primer spans. A stale circular candidate never stands in for a declared
 * linear request.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reverseComplement } from "@slapgene/science";
import type { Feature, Primer } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { AssemblySuccess } from "../../src/renderer/src/components/assembly/assembly-helpers";
import { ProductPreviewQuadrant } from "../../src/renderer/src/components/assembly/product-previews";
import { ProductPreview } from "../../src/renderer/src/components/wizard/ProductPreview";
import { productPrimerPositions } from "../../src/renderer/src/components/wizard/gibson-preview-model";
import type { CreateDocumentPayload } from "../../src/shared/ipc";

const RESIDUES = "ACGTTGCAAGTCCTAGGCTA".repeat(5);
const FORWARD = RESIDUES.slice(0, 20);
const REVERSE = reverseComplement(RESIDUES.slice(80, 100));

function primer(
  id: string,
  name: string,
  sequence: string,
  start: number,
  end: number,
  strand: "forward" | "reverse",
): Primer {
  return {
    id,
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {
      binding: { start, end, strand },
      snapgene: {
        parsedName: name,
        parsedSequence: sequence,
        bindingSite: {
          location: `${String(start)}-${String(end - 1)}`,
          boundStrand: strand === "forward" ? "0" : "1",
        },
      },
    },
  };
}

const FEATURE: Feature = {
  id: "feature-insert",
  name: "Insert",
  type: "misc_feature",
  strand: "forward",
  location: { kind: "single", segments: [{ start: 10, end: 50 }] },
  color: null,
  qualifiers: [],
  originNodeId: null,
  metadata: {},
};

function payload(overrides: Partial<CreateDocumentPayload> = {}): CreateDocumentPayload {
  return {
    name: "Linear product",
    molecule: "dna",
    topology: "linear",
    residues: RESIDUES,
    features: [FEATURE],
    primers: [
      primer("primer-forward", "insert_forward", FORWARD, 0, 20, "forward"),
      primer("primer-reverse", "insert_reverse", REVERSE, 80, 100, "reverse"),
    ],
    ...overrides,
  };
}

function renderPreview(payloadValue: CreateDocumentPayload): string {
  return renderToStaticMarkup(
    createElement(ProductPreview, {
      payload: payloadValue,
      testId: "linear-preview",
    }),
  );
}

function renderCaption(payloadValue: CreateDocumentPayload): string {
  return renderToStaticMarkup(
    createElement(ProductPreviewQuadrant, {
      selectedProduct: product("linear"),
      previewPayload: payloadValue,
      junctions: [],
      productTopology: "linear",
      onSelectionChange: () => {},
    }),
  );
}

function product(topology: "circular" | "linear"): AssemblySuccess["products"][number] {
  return {
    residues: RESIDUES,
    length: RESIDUES.length,
    topology,
    composition: [],
    junctions: [],
  };
}

describe("product primer positions", () => {
  it("uses the adapter's resolved spans and strands", () => {
    expect(productPrimerPositions(payload())).toEqual([
      {
        name: "insert_forward",
        sequence: FORWARD,
        label: "1–20",
        strand: "+",
        refusalCode: null,
      },
      {
        name: "insert_reverse",
        sequence: REVERSE,
        label: "81–100",
        strand: "-",
        refusalCode: null,
      },
    ]);
  });
});

describe("linear product preview", () => {
  it("draws a linear frame and marks its two free ends", () => {
    const frame = renderPreview(payload());

    expect(frame).toContain('data-testid="linear-preview-frame"');
    expect(frame).toContain('data-topology="linear"');
    expect(frame).toContain('data-free-ends="2"');
    expect(frame).toContain('data-primer-count="2"');

    const caption = renderCaption(payload());
    expect(caption).not.toContain('data-testid="assembly-product-preview-caption"');
    expect(caption).not.toContain('data-testid="assembly-product-preview-free-ends"');
    expect(caption).toContain('data-free-ends="2"');
  });

  it("lists the mapped primer positions from the actual payload", () => {
    const frame = renderPreview(payload());

    expect(frame).toContain('data-primer-count="2"');
    expect(frame).toContain('data-feature-spans="10-50"');
    expect(frame).not.toContain('data-testid="assembly-product-preview-primer-list"');
  });

  it("draws no linear free ends for a circular payload", () => {
    const frame = renderPreview(payload({ topology: "circular" }));
    const caption = renderCaption(payload({ topology: "circular" }));

    expect(frame).toContain('data-topology="circular"');
    expect(frame).not.toContain('data-free-ends="2"');
    expect(caption).not.toContain('data-testid="assembly-product-preview-free-ends"');
    expect(caption).not.toContain('data-free-ends="2"');
  });
});

describe("declared topology and the selected candidate", () => {
  it("shows the verified candidate map with an honest topology mismatch notice", () => {
    const html = renderToStaticMarkup(
      createElement(ProductPreviewQuadrant, {
        selectedProduct: product("circular"),
        previewPayload: payload({ topology: "circular" }),
        junctions: [],
        productTopology: "linear",
        onSelectionChange: () => {},
      }),
    );

    expect(html).toContain('data-testid="assembly-product-topology-mismatch"');
    // GX9: the science-verified candidate is still inspectable; a declaration
    // mismatch is named in one notice and never relabels the molecule.
    expect(html).toContain('data-testid="assembly-product-preview-frame"');
    expect(html).toContain("its topology is not changed by the declaration");
  });

  it("draws the matching linear candidate", () => {
    const html = renderToStaticMarkup(
      createElement(ProductPreviewQuadrant, {
        selectedProduct: product("linear"),
        previewPayload: payload(),
        junctions: [],
        productTopology: "linear",
        onSelectionChange: () => {},
      }),
    );

    expect(html).toContain('data-testid="assembly-product-preview-frame"');
    expect(html).not.toContain('data-testid="assembly-product-topology-mismatch"');
  });
});
