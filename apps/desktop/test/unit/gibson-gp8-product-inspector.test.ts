/**
 * GP8: the product inspector reads the create payload, not a second product.
 *
 * The fixture is one 80 bp linear payload with a mapped feature, a forward and
 * a reverse primer whose stored bindings verify against the residues, and two
 * curated restriction sites. Every assertion reads either the pure model or the
 * static markup of a panel at a given tab: there is no DOM in the unit suite, so
 * tab switching and row clicks are the E2E spec's job.
 *
 * The "no secondary computation" claim is pinned concretely: the document the
 * sequence view draws carries the payload's residues exactly, and the selection's
 * highlight pass is exactly the selected feature's own payload span.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reverseComplement } from "@slapgene/science";
import type { Feature, Primer } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import type { CreateDocumentPayload } from "../../src/shared/ipc";
import type {
  GibsonClippedFeatureWindow,
  GibsonFeatureIdentity,
} from "../../src/renderer/src/annotation-remap";
import type { CreatePlan } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  PRODUCT_INSPECTOR_TABS,
  productClippedRows,
  productEnzymeRowId,
  productEnzymeRows,
  productEnzymeSites,
  productFeatureRows,
  productIdentityRows,
  productPrimerRows,
  productSelectionDetail,
  selectionHighlightGroups,
  type ProductInspectorTab,
  type ProductSelection,
} from "../../src/renderer/src/components/assembly/product-inspection-model";
import {
  ProductInspector,
  sequenceFocusAvailability,
} from "../../src/renderer/src/components/assembly/product-inspector";
import {
  ProductsTable,
  SelectedProductPanel,
} from "../../src/renderer/src/components/assembly/product-step";
import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import { ProductPreview } from "../../src/renderer/src/components/wizard/ProductPreview";
import { productPreviewDocument } from "../../src/renderer/src/components/wizard/gibson-preview-model";
import { junctionHeadingText } from "../../src/renderer/src/components/wizard/junction-heading";
import { JunctionPanelSurface } from "../../src/renderer/src/components/wizard/JunctionPanelSurface";

const RESIDUES = `${"ACGT".repeat(7)}GAATTC${"ACGT".repeat(4)}GGATCC${"ACGT".repeat(6)}`;
const FEATURE_START = 10;
const FEATURE_END = 40;
const ECO_RI_START = 28;
const BAM_HI_START = 50;

function feature(): Feature {
  return {
    id: "feature-insert",
    name: "Insert",
    type: "CDS",
    strand: "forward",
    location: { kind: "single", segments: [{ start: FEATURE_START, end: FEATURE_END }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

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
    metadata: { binding: { start, end, strand } },
  };
}

function forwardPrimer(): Primer {
  return primer("primer-forward", "insert_forward", RESIDUES.slice(0, 20), 0, 20, "forward");
}

function reversePrimer(): Primer {
  return primer(
    "primer-reverse",
    "insert_reverse",
    reverseComplement(RESIDUES.slice(60, 80)),
    60,
    80,
    "reverse",
  );
}

function payload(overrides: Partial<CreateDocumentPayload> = {}): CreateDocumentPayload {
  return {
    name: "Inspected product",
    molecule: "dna",
    topology: "linear",
    residues: RESIDUES,
    features: [feature()],
    primers: [forwardPrimer(), reversePrimer()],
    ...overrides,
  };
}

function renderInspector(
  value: CreateDocumentPayload,
  initialTab: ProductInspectorTab = "map",
  plan: CreatePlan | null = null,
  options: {
    readonly selection?: ProductSelection | null;
    readonly currentJunction?: GibsonProductJunction | null;
    readonly junctions?: readonly GibsonProductJunction[];
    readonly onOpenJunction?: (id: string, openerTestid: string) => void;
  } = {},
): string {
  return renderToStaticMarkup(
    createElement(ProductInspector, {
      payload: value,
      junctions: options.junctions ?? [],
      plan,
      initialTab,
      // The selection is controlled by the shared Product-step owner (CU08);
      // these renders hold nothing selected unless a test says otherwise.
      selection: options.selection ?? null,
      onSelectionChange: () => {},
      ...(options.currentJunction === undefined
        ? {}
        : { currentJunction: options.currentJunction }),
      ...(options.onOpenJunction === undefined ? {} : { onOpenJunction: options.onOpenJunction }),
    }),
  );
}

const PRODUCT_FEATURE_ID = "gibson:insert:occ-1:feature-insert";

const CLIPPED: GibsonClippedFeatureWindow = {
  occurrenceId: "occ-1",
  role: "insert",
  documentId: "doc-insert",
  featureId: "feature-insert",
  productFeatureId: PRODUCT_FEATURE_ID,
  name: "Insert",
  reason: "crosses-junction",
  windows: [{ start: FEATURE_START, end: FEATURE_END }],
};

const IDENTITY: GibsonFeatureIdentity = {
  occurrenceId: "occ-1",
  role: "insert",
  documentId: "doc-insert",
  sourceFeatureId: "feature-insert",
  name: "Insert",
  productFeatureId: PRODUCT_FEATURE_ID,
};

function createPlan(
  overrides: {
    readonly clipped?: readonly GibsonClippedFeatureWindow[];
    readonly identities?: readonly GibsonFeatureIdentity[];
  } = {},
): CreatePlan {
  return {
    ok: true,
    // The payload's feature id is the occurrence-scoped product id so the
    // identity join has a product row to land on.
    payload: payload({ features: [{ ...feature(), id: PRODUCT_FEATURE_ID }] }),
    pcrCreations: [],
    features: undefined,
    primers: undefined,
    excluded: [],
    partial: [],
    clipped: overrides.clipped ?? [CLIPPED],
    identities: overrides.identities ?? [IDENTITY],
    pcrDocuments: [],
    pcrDocumentRefusals: [],
  };
}

describe("product inspector tabs", () => {
  it("offers Map, Sequence, Enzymes, Primers and Provenance in that order", () => {
    expect(PRODUCT_INSPECTOR_TABS.map((tab) => tab.label)).toEqual([
      "Map",
      "Sequence",
      "Enzymes",
      "Primers",
      "Provenance",
    ]);
  });

  it("renders the tab strip and the shipped product map by default", () => {
    const html = renderInspector(payload());

    expect(html).toContain('data-testid="assembly-product-inspector"');
    expect(html).toContain('data-testid="assembly-product-inspector-tab-map"');
    expect(html).toContain('data-testid="assembly-product-inspector-tab-sequence"');
    expect(html).toContain('data-testid="assembly-product-inspector-tab-enzymes"');
    expect(html).toContain('data-testid="assembly-product-inspector-tab-primers"');
    expect(html).toContain('data-testid="assembly-product-inspector-tab-provenance"');
    expect(html).toContain('data-testid="assembly-product-inspector-map"');
    expect(html).toContain('data-testid="assembly-product-preview-frame"');
    expect(html).not.toContain('data-testid="assembly-product-preview-caption"');
  });

  it("renders the Product map through the shared interactive workspace", () => {
    const html = renderToStaticMarkup(
      createElement(ProductPreview, {
        payload: payload(),
        junctions: [],
        testId: "product-workspace-preview",
      }),
    );
    expect(html).toContain('data-testid="product-workspace-preview-frame"');
    expect(html).toContain('class="assembly-workspace"');
    expect(html).toContain('data-testid="product-workspace-preview"');
    expect(html).toContain('data-testid="product-workspace-preview-canvas"');
    expect(html).toContain('data-testid="product-workspace-preview-fit"');
    expect(html).toContain('data-testid="product-workspace-preview-display-circular"');
    expect(html).toContain('data-testid="product-workspace-preview-display-horizontal"');
    expect(html).toContain('data-testid="product-workspace-preview-display-layers"');
    // The Product inspector owns the one tab strip; the embedded workspace
    // shares the Vector/Fragment title+toolbar strip without repeating tabs.
    expect(html).not.toContain('data-testid="product-workspace-preview-map"');
    expect(html).toContain('data-testid="product-workspace-preview-title"');
    expect(html).toContain("Proposed product · Inspected product · 80 bp · linear");
    // The payload facts keep their existing compatibility attributes on canvas.
    expect(html).toContain('data-product-length="80"');
    expect(html).toContain('data-preview-topology="linear"');
    expect(html).toContain('data-preview-length="80"');
    expect(html).toContain('data-preview-orientation="linear"');
    expect(html).toContain('data-preview-fill="false"');
    expect(html).toContain('data-free-ends="2"');
    expect(html).toContain('data-workspace-view="map"');
    expect(html).toContain('data-display-primers="true"');
  });
});

describe("product provenance reader", () => {
  it("lists a clipped feature with the product span it was clipped to", () => {
    const rows = productClippedRows([CLIPPED], RESIDUES.length);

    expect(rows).toEqual([
      {
        productFeatureId: PRODUCT_FEATURE_ID,
        name: "Insert",
        role: "insert",
        occurrenceId: "occ-1",
        reason: "crosses-junction",
        spans: [{ start: FEATURE_START, end: FEATURE_END }],
        label: "11–40",
      },
    ]);
  });

  it("joins each identity to the product feature carrying its product id", () => {
    const rows = productIdentityRows(
      [IDENTITY, { ...IDENTITY, occurrenceId: "occ-2", productFeatureId: "gibson:insert:occ-2:x" }],
      productFeatureRows(payload({ features: [{ ...feature(), id: PRODUCT_FEATURE_ID }] })),
    );

    expect(rows[0]).toMatchObject({ occurrenceId: "occ-1", featureLabel: "11–40" });
    expect(rows[1]).toMatchObject({ occurrenceId: "occ-2", featureLabel: null });
  });

  it("renders the clipped feature with its span and the identity with its occurrence", () => {
    const html = renderInspector(
      payload({ features: [{ ...feature(), id: PRODUCT_FEATURE_ID }] }),
      "provenance",
      createPlan(),
    );

    expect(html).toContain('data-testid="assembly-product-inspector-provenance"');
    expect(html).toContain('data-testid="assembly-product-inspector-clipped-0"');
    expect(html).toContain("clipped to 11–40");
    expect(html).toContain("crosses-junction");
    expect(html).toContain('data-testid="assembly-product-inspector-identity-0"');
    expect(html).toContain("occurrence occ-1");
    expect(html).toContain("on the product at 11–40");
  });

  it("states honestly that nothing was clipped or remapped", () => {
    const html = renderInspector(
      payload(),
      "provenance",
      createPlan({ clipped: [], identities: [] }),
    );

    expect(html).toContain('data-testid="assembly-product-inspector-provenance-empty"');
    expect(html).toContain("No clipped feature and no feature identity is recorded");
  });

  it("shows the same empty sentence when there is no create plan yet", () => {
    const html = renderInspector(payload(), "provenance", null);

    expect(html).toContain('data-testid="assembly-product-inspector-provenance-empty"');
  });
});

describe("product feature and primer rows", () => {
  it("reads feature spans and strands from the payload", () => {
    expect(productFeatureRows(payload())).toEqual([
      {
        id: "feature-insert",
        name: "Insert",
        type: "CDS",
        strand: "+",
        spans: [{ start: FEATURE_START, end: FEATURE_END }],
        label: "11–40",
      },
    ]);
  });

  it("publishes the adapter's drawn span for each primer", () => {
    const rows = productPrimerRows(payload());

    expect(rows.map((row) => [row.name, row.label, row.strand, row.span])).toEqual([
      ["insert_forward", "1–20", "+", { start: 0, end: 20 }],
      ["insert_reverse", "61–80", "-", { start: 60, end: 80 }],
    ]);
  });

  it("names a primer's refusal instead of inventing a position", () => {
    const unbound = primer("primer-unbound", "unbound", "ACGTACGTACGT", 0, 12, "forward");
    const rows = productPrimerRows(payload({ primers: [{ ...unbound, metadata: {} }] }));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.span).toBeNull();
    expect(rows[0]?.label).toBeNull();
    expect(rows[0]?.refusalCode).toBe("adapter.primer-binding-unavailable");
  });
});

describe("product sequence view", () => {
  it("draws the payload residues exactly through the product document", () => {
    // The sequence view draws `productPreviewDocument(payload)` through the
    // adapter's read-only surface, so its residues are the payload's residues
    // exactly, and the feature/primer lanes are the payload's own annotations.
    const document = productPreviewDocument(payload());

    expect(document.residues).toBe(RESIDUES);
    expect(document.features).toHaveLength(payload().features?.length ?? 0);
    expect(document.primers).toHaveLength(payload().primers?.length ?? 0);
  });

  it("keeps the create payload primer count on the Product map when a primer cannot project", () => {
    const unbound = primer("primer-unbound", "unbound_primer", "ACGTACGTACGT", 0, 12, "forward");
    const html = renderToStaticMarkup(
      createElement(ProductPreview, {
        payload: payload({ primers: [{ ...unbound, metadata: {} }] }),
        junctions: [],
      }),
    );

    expect(html).toContain('data-primer-count="1"');
    expect(html).not.toContain('data-primer-count="0"');
  });

  it("reports the selected row for the status line", () => {
    expect(productSelectionDetail(payload(), { kind: "feature", id: "feature-insert" })).toEqual({
      kind: "feature",
      name: "Insert",
      spanLabel: "11–40",
      strand: "+",
    });
    expect(productSelectionDetail(payload(), { kind: "primer", id: "primer-reverse" })).toEqual({
      kind: "primer",
      name: "insert_reverse",
      spanLabel: "61–80",
      strand: "-",
    });
    expect(productSelectionDetail(payload(), null)).toBeNull();
  });

  it("turns the selection into one highlight pass on the payload span for the map and the sequence rows", () => {
    expect(selectionHighlightGroups(payload(), { kind: "feature", id: "feature-insert" })).toEqual([
      {
        spans: [{ start: FEATURE_START, end: FEATURE_END }],
        token: "--og-color-accent",
        className: "product-inspector__selection-highlight",
      },
    ]);
    expect(
      selectionHighlightGroups(payload(), { kind: "primer", id: "primer-reverse" })[0]?.token,
    ).toBe("--og-color-success");
    expect(selectionHighlightGroups(payload(), null)).toEqual([]);
    expect(
      selectionHighlightGroups(payload(), { kind: "feature", id: "not-on-this-product" }),
    ).toEqual([]);
  });

  it("adds the selection pass to the product map's highlight groups", () => {
    const withoutSelection = renderToStaticMarkup(
      createElement(ProductPreview, { payload: payload(), junctions: [] }),
    );
    const withSelection = renderToStaticMarkup(
      createElement(ProductPreview, {
        payload: payload(),
        junctions: [],
        selectionHighlight: selectionHighlightGroups(payload(), {
          kind: "feature",
          id: "feature-insert",
        }),
      }),
    );

    expect(withoutSelection).toContain('data-group-count="0"');
    expect(withSelection).toContain('data-group-count="1"');
  });

  it("renders the sequence tab with the residues and both selectable row lists", () => {
    const html = renderInspector(payload(), "sequence");

    expect(html).toContain('data-testid="assembly-product-inspector-sequence"');
    // The sequence view is the adapter surface over the exact product document:
    // its wrapper publishes the drawn length and carries no selection pass yet.
    expect(html).toContain('data-testid="assembly-product-inspector-residues"');
    expect(html).toContain('data-preview-length="80"');
    expect(html).toContain('data-group-count="0"');
    expect(html).toContain("No feature or primer is selected");
    expect(html).toContain('data-testid="assembly-product-inspector-feature-0"');
    expect(html).toContain('data-testid="assembly-product-inspector-primer-0"');
    expect(html).toContain('aria-pressed="false"');
  });
});

describe("product enzyme lookup", () => {
  it("finds curated sites on the payload residues", () => {
    const rows = productEnzymeRows(payload());

    expect(rows).toContainEqual({
      enzyme: "EcoRI",
      siteStart: ECO_RI_START,
      cut: ECO_RI_START + 1,
      strand: "+",
    });
    expect(rows).toContainEqual({
      enzyme: "BamHI",
      siteStart: BAM_HI_START,
      cut: BAM_HI_START + 1,
      strand: "+",
    });
  });

  it("finds a circular site that spans the origin exactly once", () => {
    const circular = {
      ...payload(),
      topology: "circular" as const,
      residues: `TC${"CG".repeat(17)}GAAT`,
      features: [],
      primers: [],
    };
    const eco = productEnzymeRows(circular).filter((row) => row.enzyme === "EcoRI");

    expect(eco).toEqual([{ enzyme: "EcoRI", siteStart: 36, cut: 37, strand: "+" }]);
    // The same residues as a linear molecule do not contain the site.
    expect(
      productEnzymeRows({ ...circular, topology: "linear" }).filter(
        (row) => row.enzyme === "EcoRI",
      ),
    ).toEqual([]);
  });

  it("renders the site table with enzyme, position, strand and cut", () => {
    const html = renderInspector(payload(), "enzymes");

    expect(html).toContain('<th scope="col">Enzyme</th>');
    expect(html).toContain('<th scope="col">Cut</th>');
    expect(html).toContain("EcoRI");
    expect(html).toContain(String(ECO_RI_START + 1));
    expect(html).toContain('data-testid="assembly-product-inspector-enzyme-');
  });

  it("states that no curated enzyme recognizes a site-free product", () => {
    const html = renderInspector(
      payload({ residues: "A".repeat(40), features: [], primers: [] }),
      "enzymes",
    );

    expect(html).toContain('data-testid="assembly-product-inspector-enzymes-empty"');
  });

  it("selects an enzyme occurrence by stable key and coordinates, marking its map callout and legend state", () => {
    const value = payload();
    const rows = productEnzymeRows(value);
    const eco = rows.find((row) => row.enzyme === "EcoRI");
    expect(eco).toBeDefined();
    if (eco === undefined) return;
    const key = productEnzymeRowId(eco);
    expect(productEnzymeRowId(eco)).toBe(key);
    expect(productEnzymeSites(value).map((site) => site.key)).toContain(key);
    const site = productEnzymeSites(value).find((candidate) => candidate.key === key);
    expect(site).toMatchObject({
      key,
      enzyme: "EcoRI",
      position: eco.cut,
      coordinate: eco.cut + 1,
      label: `EcoRI · ${String(eco.cut + 1)}`,
    });

    const selection: ProductSelection = { kind: "enzyme", id: key };
    const enzymesHtml = renderInspector(value, "enzymes", null, { selection });
    expect(enzymesHtml).toContain(`data-site-key="${key}"`);
    expect(enzymesHtml).toContain('data-selected="true"');
    expect(enzymesHtml).toContain('aria-pressed="true"');
    expect(enzymesHtml).toContain('aria-current="true"');

    const mapHtml = renderInspector(value, "map", null, { selection });
    expect(mapHtml).toContain(`data-selected-sites="${key}"`);
    expect(mapHtml).toContain('data-site-marker-count="1"');
    expect(productSelectionDetail(value, selection)).toMatchObject({
      kind: "enzyme",
      name: "EcoRI",
      strand: "+",
    });
    expect(selectionHighlightGroups(value, selection)).toEqual([
      {
        spans: [{ start: eco.cut, end: eco.cut + 1 }],
        token: "--og-color-warning-text",
        className: "product-inspector__selection-highlight",
      },
    ]);
  });

  it("draws the selected junction marker and keeps the full title in the workspace strip", () => {
    const current: GibsonProductJunction = {
      id: "junction-0",
      index: 0,
      position: 30,
      positionLabel: "+30",
      overlapLength: null,
      tmCelsius: null,
      overlap: "",
      leftLabel: "Vector",
      rightLabel: "Insert",
      windows: [{ start: 10, end: 40 }],
      sequence: "ACGT",
    };
    const value = payload({
      name: "Very long product name that cannot fit in the 72.5 px ring title box",
    });
    const frame = renderToStaticMarkup(
      createElement(ProductPreview, {
        payload: value,
        junctions: [current],
        selectedMarkerIds: ["junction-0"],
        sites: productEnzymeSites(value),
      }),
    );
    // The preview frame carries the full identity, one junction marker and the
    // exact site count; the workspace title keeps the full product name.
    expect(frame).toContain(`data-site-count="${String(productEnzymeSites(value).length)}"`);
    expect(frame).toContain('data-site-marker-count="0"');
    expect(frame).toContain('data-marker-count="1"');
    expect(frame).toContain('data-marker-positions="30"');
    expect(frame).toContain("Very long product name");
    expect(value.name).toContain("Very long product name");
  });
});

describe("product primers panel", () => {
  it("lists each drawn primer's span and strand", () => {
    const html = renderInspector(payload(), "primers");

    expect(html).toContain("insert_forward");
    expect(html).toContain("1–20 · + strand");
    expect(html).toContain("insert_reverse");
    expect(html).toContain("61–80 · - strand");
  });

  it("states a refused binding by the primer's name and the adapter code", () => {
    const unbound = primer("primer-unbound", "unbound_primer", "ACGTACGTACGT", 0, 12, "forward");
    const html = renderInspector(payload({ primers: [{ ...unbound, metadata: {} }] }), "primers");

    expect(html).toContain("unbound_primer");
    expect(html).toContain("not drawn (adapter.primer-binding-unavailable)");
    expect(html).toContain('data-testid="assembly-product-inspector-primer-refusal"');
  });
});

describe("CU08 shared selection and Focus sequence", () => {
  function junction(overrides: Partial<GibsonProductJunction> = {}): GibsonProductJunction {
    return {
      id: "junction-0",
      index: 0,
      position: 30,
      positionLabel: "at 31",
      overlapLength: 40,
      tmCelsius: 52,
      overlap: "A".repeat(40),
      leftLabel: "Vector (forward)",
      rightLabel: "Insert (forward)",
      windows: [{ start: 20, end: 40 }],
      sequence: "ACGTACGT|ACGTACGT",
      ...overrides,
    };
  }

  const FEATURE_SELECTION: ProductSelection = { kind: "feature", id: "feature-insert" };
  const UNPINNED_JUNCTION = () => junction({ position: null, positionLabel: "" });

  it("gates Focus sequence on a valid product plus a published point or resolved region", () => {
    // No valid product: nothing to focus, honestly disabled.
    expect(
      sequenceFocusAvailability({
        productValid: false,
        junction: junction(),
        payload: payload(),
        selection: null,
      }),
    ).toEqual({ enabled: false, target: null });
    // The junction's published exact position is the point target.
    expect(
      sequenceFocusAvailability({
        productValid: true,
        junction: junction(),
        payload: payload(),
        selection: null,
      }),
    ).toEqual({ enabled: true, target: { kind: "point", position: 30 } });
    // A junction without a position falls through to the selected region's
    // resolved spans — the same spans the map and sequence already mark.
    expect(
      sequenceFocusAvailability({
        productValid: true,
        junction: UNPINNED_JUNCTION(),
        payload: payload(),
        selection: FEATURE_SELECTION,
      }),
    ).toEqual({
      enabled: true,
      target: { kind: "region", spans: [{ start: FEATURE_START, end: FEATURE_END }] },
    });
    // No position and no resolved region: disabled, never an invented span.
    expect(
      sequenceFocusAvailability({
        productValid: true,
        junction: UNPINNED_JUNCTION(),
        payload: payload(),
        selection: null,
      }),
    ).toEqual({ enabled: false, target: null });
    // A stale id resolves no spans, so the region gate stays closed.
    expect(
      sequenceFocusAvailability({
        productValid: true,
        junction: UNPINNED_JUNCTION(),
        payload: payload(),
        selection: { kind: "feature", id: "not-on-this-product" },
      }),
    ).toEqual({ enabled: false, target: null });
  });

  it("marks the current junction on the map and the sequence in one synchronized pass", () => {
    const current = junction();
    // The map carries the junction windows group; the current junction adds
    // one more pass over its own windows.
    const mapWithout = renderInspector(payload(), "map", null, { junctions: [current] });
    expect(mapWithout).toContain('data-group-count="1"');
    const mapWith = renderInspector(payload(), "map", null, {
      junctions: [current],
      currentJunction: current,
    });
    expect(mapWith).toContain('data-group-count="2"');
    // The sequence rows carry no pass before a current junction is named, then
    // the current junction's windows and published position mark them.
    const sequenceWithout = renderInspector(payload(), "sequence", null, {
      junctions: [current],
    });
    expect(sequenceWithout).toContain('data-group-count="0"');
    expect(sequenceWithout).toContain('data-marker-count="0"');
    const sequenceWith = renderInspector(payload(), "sequence", null, {
      junctions: [current],
      currentJunction: current,
    });
    expect(sequenceWith).toContain('data-group-count="1"');
    expect(sequenceWith).toContain('data-marker-count="1"');
    expect(sequenceWith).toContain('data-marker-positions="30"');
  });

  it("places the inspector tab strip inside the shared workspace strip on the Map tab", () => {
    const html = renderInspector(payload(), "map", null, { junctions: [junction()] });
    const strip = html.indexOf('class="assembly-workspace__strip"');
    const tabs = html.indexOf('data-testid="assembly-product-inspector-tab-map"');
    const title = html.indexOf('data-testid="assembly-product-preview-title"');
    expect(strip).toBeGreaterThan(-1);
    expect(tabs).toBeGreaterThan(strip);
    expect(title).toBeGreaterThan(tabs);
  });
});

describe("Product map layout parity", () => {
  function junction(overrides: Partial<GibsonProductJunction> = {}): GibsonProductJunction {
    return {
      id: "junction-0",
      index: 0,
      position: 30,
      positionLabel: "at 31",
      overlapLength: 40,
      tmCelsius: 52,
      overlap: "A".repeat(40),
      leftLabel: "Vector (forward)",
      rightLabel: "Insert (forward)",
      windows: [{ start: 20, end: 40 }],
      sequence: "ACGTACGT|ACGTACGT",
      ...overrides,
    };
  }

  it("keeps the map cell free of a caption/details block and shares the workspace strip", () => {
    const html = renderInspector(payload(), "map", null, {
      junctions: [junction()],
      onOpenJunction: () => {},
    });
    expect(html).not.toContain('data-testid="assembly-product-preview-caption"');
    expect(html).not.toContain('data-testid="assembly-product-preview-details"');
    expect(html.indexOf('data-testid="assembly-product-inspector-tab-map"')).toBeGreaterThan(
      html.indexOf('class="assembly-workspace__strip"'),
    );
    expect(html).toContain('data-testid="assembly-product-preview-canvas"');
  });

  it("keeps junction overlap facts and topology prose on the Provenance tab", () => {
    const html = renderInspector(payload(), "provenance", null, { junctions: [junction()] });
    expect(html).toContain('data-testid="assembly-product-inspector-junction-facts"');
    expect(html).toContain("Tm 52 °C");
    expect(html).toContain("product position 31");
    expect(html).toContain('data-testid="assembly-product-inspector-topology-source"');
    expect(html).toContain("verified joins");
  });

  it("renders the provenance junction facts even when no payload exists", () => {
    const html = renderToStaticMarkup(
      createElement(ProductInspector, {
        payload: null,
        junctions: [junction()],
        initialTab: "provenance",
        selection: null,
        onSelectionChange: () => {},
      }),
    );
    expect(html).toContain('data-testid="assembly-product-inspector-junction-facts"');
    expect(html).toContain('data-testid="assembly-product-inspector-topology-source"');
  });
});

describe("dense Product map primer identities", () => {
  function densePayload(topology: "linear" | "circular" = "circular"): CreateDocumentPayload {
    const extraFeatures: Feature[] = Array.from({ length: 5 }, (_, index) => ({
      ...feature(),
      id: `extra-${String(index)}`,
      name: `Extra ${String(index)}`,
      location: {
        kind: "single",
        segments: [{ start: 2 + index * 2, end: 8 + index * 2 }],
      },
    }));
    return payload({
      topology,
      features: [...(payload().features ?? []), ...extraFeatures],
    });
  }

  it("uses the shared workspace label profile for a dense map", () => {
    const html = renderInspector(densePayload(), "map");

    expect(html).not.toContain('data-primer-labels="hidden"');
  });

  it("leaves sparse circular and linear maps with the same label groups", () => {
    expect(renderInspector(payload({ topology: "circular" }), "map")).not.toContain(
      'data-primer-labels="hidden"',
    );
    expect(renderInspector(densePayload("linear"), "map")).not.toContain(
      'data-primer-labels="hidden"',
    );
  });
});

describe("one-based junction display across map, list and detail", () => {
  function junction(index: number, positionLabel: string): GibsonProductJunction {
    return {
      id: `junction-${String(index)}`,
      index,
      position: 30,
      positionLabel,
      overlapLength: 40,
      tmCelsius: 52,
      overlap: "A".repeat(40),
      leftLabel: "Vector (forward)",
      rightLabel: "Insert (forward)",
      windows: [{ start: 20, end: 40 }],
      sequence: "ACGTACGT|ACGTACGT",
    };
  }

  function renderSurface(
    selectedId: string | null,
    detailOpen: boolean,
    junctions: readonly GibsonProductJunction[],
  ): string {
    return renderToStaticMarkup(
      createElement(JunctionPanelSurface, {
        junctions,
        topology: "circular",
        productDocument: null,
        productLength: 400,
        testIdPrefix: "assembly",
        heading: null,
        cdsContext: null,
        schematic: null,
        selectedId,
        detailOpen,
        selectedItem: null,
        onOpenJunction: () => {},
        onBack: () => {},
        onStep: () => {},
        onSelectItem: () => {},
      }),
    );
  }

  it("keeps the 1-based junction number and qualified canonical offset on every surface", () => {
    const internal = junction(0, "+2686");
    const closure = junction(3, "+0");
    const expectedInternal = "Junction 1 at 2,687 (circular offset +2,686)";
    const expectedClosure = "Junction 4 at 1 (circular offset +0)";

    expect(junctionHeadingText(internal)).toBe(expectedInternal);
    expect(junctionHeadingText(closure)).toBe(expectedClosure);

    const list = renderSurface(null, false, [internal, closure]);
    expect(list).toContain(expectedInternal);
    expect(list).toContain(expectedClosure);

    const detail = renderSurface(closure.id, true, [internal, closure]);
    expect(detail).toContain(`data-testid="assembly-junction-detail-heading"`);
    expect(detail).toContain(expectedClosure);
  });

  it("keeps a linear junction 1-based as the existing authority words it", () => {
    expect(junctionHeadingText(junction(0, "at 2601"))).toBe("Junction 1 at 2601");
  });
});

describe("single-candidate product facts", () => {
  function product(): {
    readonly residues: string;
    readonly length: number;
    readonly topology: "circular";
    readonly composition: readonly {
      readonly part: number;
      readonly name: string;
      readonly orientation: "+";
    }[];
    readonly junctions: readonly { readonly position: number; readonly overhang: string }[];
  } {
    return {
      residues: RESIDUES,
      length: RESIDUES.length,
      topology: "circular",
      composition: [{ part: 0, name: "Vector", orientation: "+" }],
      junctions: [],
    };
  }

  it("keeps the sole candidate exact facts visible and removes the duplicate summary", () => {
    const html = renderToStaticMarkup(
      createElement(ProductsTable, {
        outcome: {
          ok: true,
          mode: "gibson",
          products: [product()],
          warnings: [],
        },
        selectedIndex: 0,
        label: "Gibson",
        operationName: "gibson assembly",
        onChoose: () => {},
      }),
    );

    expect(html).toContain('<p class="visually-hidden" data-testid="assembly-products-summary">');
    expect(html).toContain("offered 1 product");
    expect(html).toContain('data-testid="assembly-product-length-0"');
    expect(html).toContain(`${String(RESIDUES.length)} bp`);
    expect(html).toContain('data-testid="assembly-product-composition-0"');
    expect(html).not.toContain("assembly-product-select-0");
  });

  it("keeps the selected product length and join count accessible without repeating them", () => {
    const html = renderToStaticMarkup(
      createElement(SelectedProductPanel, {
        product: product(),
        isGoldenGate: false,
        isTerminalHomology: true,
        historyNodeName: "GIBSON ASSEMBLY",
        createError: null,
      }),
    );

    expect(html).toContain('data-testid="assembly-product-heading"');
    expect(html).toContain('class="visually-hidden"');
    expect(html).toContain('data-testid="assembly-product-length"');
    expect(html).toContain(`${String(RESIDUES.length)} bp · circular`);
    expect(html).toContain("Circular · 1 verified join");
  });
});
