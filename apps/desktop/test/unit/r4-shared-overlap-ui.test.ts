/**
 * R4: requested versus achieved shared overlap must keep its own label at both
 * read points. The dialog is pre-design and states only the request; the Product
 * inspector states the request and the achieved junction separately, using the
 * frozen junction fact and never re-measuring DNA.
 *
 * The unit suite has no DOM, so both surfaces render to static markup and the
 * assertions read the stable testid hooks. The fixtures carry only the facts
 * each surface consumes: a committed primer choice and one published junction.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GibsonProductJunction } from "../../src/renderer/src/assembly-workspace-model";
import { OverlappingPrimerDialog } from "../../src/renderer/src/components/assembly/dialogs";
import type { PrimerChoice } from "../../src/renderer/src/components/assembly/assembly-helpers";
import { PreferencesDialog } from "../../src/renderer/src/components/PreferencesDialog";
import { ProductInspector } from "../../src/renderer/src/components/assembly/product-inspector";
import { ProductPreviewQuadrant } from "../../src/renderer/src/components/assembly/product-previews";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  DEFAULT_GOLDEN_GATE_SETTINGS,
  DEFAULT_HYBRIDIZATION_SETTINGS,
  type SettingsValues,
} from "../../src/shared/ipc";

/** Static-markup fragment inside one element with the given tag and testid. */
function elementHtml(html: string, tag: string, testId: string): string | null {
  const match = new RegExp(
    `<${tag}\\b[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)<\\/${tag}>`,
    "u",
  ).exec(html);
  return match?.[1] ?? null;
}

const regeneration = {
  forward: {
    ok: true as const,
    target: {
      primer: "forward" as const,
      enzyme: "EcoRI",
      label: "EcoRI",
      recognition: "GAATTC",
      cutOffset: 1,
    },
  },
  reverse: {
    ok: true as const,
    target: {
      primer: "reverse" as const,
      enzyme: "BamHI",
      label: "BamHI",
      recognition: "GGATCC",
      cutOffset: 1,
    },
  },
};

function junction(overlapLength: number | null): GibsonProductJunction {
  return {
    id: "junction-0",
    index: 0,
    position: 40,
    positionLabel: "at 41",
    overlapLength,
    tmCelsius: 52,
    overlap: "ACGTACGT",
    leftLabel: "Insert A",
    rightLabel: "Insert B",
    windows: [{ start: 40, end: 40 + (overlapLength ?? 0) }],
    sequence: "ACGT|ACGT",
  };
}

function renderInspector(args: {
  readonly overlapLength: number | null;
  readonly overlapSemantics?: "v1-arm" | "v2-shared";
  readonly requestedShared?: number | null;
}): string {
  const props = {
    payload: null,
    junctions: [junction(args.overlapLength)],
    initialTab: "provenance",
    selection: null,
    onSelectionChange: () => {},
    ...(args.overlapSemantics === undefined ? {} : { overlapSemantics: args.overlapSemantics }),
    ...(args.requestedShared === undefined ? {} : { requestedShared: args.requestedShared }),
  };
  return renderToStaticMarkup(
    createElement(ProductInspector, props as Parameters<typeof ProductInspector>[0]),
  );
}

function renderDialog(semantics: "v1-arm" | "v2-shared"): string {
  const choice: PrimerChoice = {
    overlapMode: "fixed40",
    fixedOverlapLength: 40,
    overlapSemantics: semantics,
    targetTmCelsius: 60,
    overlapTmTarget: 50,
    phosphorylate5Prime: false,
    amplifyVector: false,
  };
  return renderToStaticMarkup(
    createElement(OverlappingPrimerDialog, {
      vectorName: "Backbone",
      fragments: [{ name: "Insert A", region: "1..400" }],
      circularAssembly: false,
      regeneration,
      choice,
      onChoose: async () => ({ ok: true as const }),
      onClose: () => undefined,
    }),
  );
}

describe("R4 primer dialog request wording", () => {
  it("r4-dialog-v2-choice-shows-shared-wording-without-a-verified-prop", () => {
    const html = renderDialog("v2-shared");
    const semantics = elementHtml(html, "h3", "assembly-primer-overlap-semantics");
    const note = elementHtml(html, "p", "assembly-primer-overlap-semantics-note");
    const request = elementHtml(html, "p", "assembly-primer-overlap-request");

    expect(semantics).toContain("Shared overlap per junction");
    expect(semantics).not.toContain("Homology addition per primer");
    expect(note).toContain("asymmetric allocations are allowed");
    expect(note).toContain("achieved junction is reported separately");
    expect(request).not.toBeNull();
    expect(request).toMatch(/requested shared junction/iu);
    expect(request).toContain("40 bp");
    expect(request).not.toContain("achieved");
  });

  it("r4-dialog-v1-choice-keeps-per-primer-wording", () => {
    const html = renderDialog("v1-arm");
    const semantics = elementHtml(html, "h3", "assembly-primer-overlap-semantics");
    const note = elementHtml(html, "p", "assembly-primer-overlap-semantics-note");
    const request = elementHtml(html, "p", "assembly-primer-overlap-request");

    expect(semantics).toContain("Homology addition per primer");
    expect(semantics).not.toContain("Shared overlap per junction");
    expect(note).toContain("not a requested shared junction");
    expect(request).not.toBeNull();
    expect(request).toMatch(/homology arm added per primer/iu);
    expect(request).toContain("40 bp");
    expect(request).not.toContain("achieved");
  });
});

describe("R4 Product inspector requested versus achieved", () => {
  it("r4-inspector-v1-request-40-achieved-80-is-per-primer-only", () => {
    const html = renderInspector({
      overlapLength: 80,
      overlapSemantics: "v1-arm",
      requestedShared: 40,
    });
    const requested = elementHtml(html, "span", "assembly-product-inspector-junction-requested-0");
    const achieved = elementHtml(html, "span", "assembly-product-inspector-junction-achieved-0");

    expect(requested).toBe("40 bp added per primer");
    expect(requested).not.toContain("shared");
    expect(achieved).toBe("achieved 80 bp");
    expect(html).not.toContain("requested shared 40 bp");
  });

  it("r4-inspector-v2-request-40-achieved-40-uses-requested-shared-label", () => {
    const html = renderInspector({
      overlapLength: 40,
      overlapSemantics: "v2-shared",
      requestedShared: 40,
    });

    expect(elementHtml(html, "span", "assembly-product-inspector-junction-requested-0")).toBe(
      "requested shared 40 bp",
    );
    expect(elementHtml(html, "span", "assembly-product-inspector-junction-achieved-0")).toBe(
      "achieved 40 bp",
    );
  });

  it("r4-inspector-v2-native-over-target-reports-60-as-achieved", () => {
    const html = renderInspector({
      overlapLength: 60,
      overlapSemantics: "v2-shared",
      requestedShared: 40,
    });

    expect(elementHtml(html, "span", "assembly-product-inspector-junction-requested-0")).toBe(
      "requested shared 40 bp",
    );
    expect(elementHtml(html, "span", "assembly-product-inspector-junction-achieved-0")).toBe(
      "achieved 60 bp",
    );
    expect(html).not.toContain("achieved 40 bp");
  });

  it("r4-inspector-missing-requested-keeps-the-achieved-only-line", () => {
    const html = renderInspector({ overlapLength: 80 });

    expect(elementHtml(html, "span", "assembly-product-inspector-junction-requested-0")).toBeNull();
    expect(elementHtml(html, "span", "assembly-product-inspector-junction-achieved-0")).toBe(
      "achieved shared 80 bp",
    );
    expect(html).not.toContain("added per primer");
    expect(html).not.toContain("requested shared");
  });

  it("vf06e-inspector-v2-missing-science-length-is-not-fabricated-as-zero", () => {
    const html = renderInspector({
      overlapLength: null,
      overlapSemantics: "v2-shared",
      requestedShared: 40,
    });

    expect(elementHtml(html, "span", "assembly-product-inspector-junction-requested-0")).toBe(
      "requested shared 40 bp",
    );
    expect(elementHtml(html, "span", "assembly-product-inspector-junction-achieved-0")).toBe(
      "achieved unavailable",
    );
    expect(html).not.toContain("achieved 0 bp");
    // The requested shared target is never relabelled as the achieved value.
    expect(html).not.toContain("achieved 40 bp");
  });
});

function settingsWithAssembly(assembly: SettingsValues["assembly"]): SettingsValues {
  return {
    general: { openFilesFullScreen: false },
    display: {
      showInfoPanel: true,
      showFeatureLabels: true,
      showCutsiteLabels: true,
      showReverseStrand: true,
      appearance: "system",
    },
    enzymeSets: { userSets: [] },
    hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    assembly,
    goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
  };
}

function renderPreferences(assembly: SettingsValues["assembly"]): string {
  return renderToStaticMarkup(
    createElement(PreferencesDialog, {
      settings: settingsWithAssembly(assembly),
      settingsError: null,
      onSave: async () => null,
      onClose: () => undefined,
    }),
  );
}

function checkboxMarkup(html: string, testId: string): string {
  const at = html.indexOf(`data-testid="${testId}"`);
  expect(at, testId).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<input", at), html.indexOf(">", at) + 1);
}

describe("VF06E Preferences v2 shared-overlap opt-in", () => {
  it("vf06e-preferences-shows-unchecked-default-and-preserves-legacy-absence", () => {
    const legacy = { ...DEFAULT_ASSEMBLY_SETTINGS };
    expect(Object.hasOwn(legacy, "overlapSemantics")).toBe(false);
    const html = renderPreferences(legacy);

    expect(html).toContain('data-testid="preference-assembly-keep-open"');
    expect(html).toContain('data-testid="preference-assembly-v2-shared"');
    expect(html).toContain("Use shared overlap per junction (v2)");
    expect(html).toContain("Off by default: keeps legacy per-primer homology arms");
    expect(checkboxMarkup(html, "preference-assembly-v2-shared")).not.toMatch(/checked=""/u);
    // Rendering never rewrites the legacy object it read.
    expect(Object.hasOwn(legacy, "overlapSemantics")).toBe(false);
  });

  it("vf06e-preferences-shows-v2-checked-when-stored-explicitly", () => {
    const html = renderPreferences({
      ...DEFAULT_ASSEMBLY_SETTINGS,
      overlapSemantics: "v2-shared",
    });
    expect(checkboxMarkup(html, "preference-assembly-v2-shared")).toMatch(/checked=""/u);
  });
});

describe("VF06E Product previews requested-versus-achieved forwarding", () => {
  it("vf06e-preview-quadrant-forwards-v2-semantics-and-request-to-inspector", () => {
    const html = renderToStaticMarkup(
      createElement(ProductPreviewQuadrant, {
        selectedProduct: {
          residues: "A".repeat(80),
          length: 80,
          topology: "circular",
          composition: [
            { part: 0, name: "Vector", orientation: "+" },
            { part: 1, name: "Insert", orientation: "+" },
          ],
          junctions: [],
          terminalJunctions: [],
        },
        junctions: [junction(60)],
        previewPayload: null,
        initialTab: "provenance",
        overlapSemantics: "v2-shared",
        requestedShared: 40,
        selection: null,
        onSelectionChange: () => undefined,
      }),
    );

    expect(elementHtml(html, "span", "assembly-product-inspector-junction-requested-0")).toBe(
      "requested shared 40 bp",
    );
    expect(elementHtml(html, "span", "assembly-product-inspector-junction-achieved-0")).toBe(
      "achieved 60 bp",
    );
  });
});
