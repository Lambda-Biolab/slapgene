/**
 * GX7 (Lane B) — the one OVE workspace and preparation-driven lower panel.
 *
 * The workspace must offer Map | Sequence | Enzymes | Primers plus Fit, a
 * circular/horizontal display toggle and a Display dropdown, all view-only:
 * choosing horizontal must not change the document's physical topology. The
 * lower-left panel shows preparation data rather than a second copy of the
 * source map, and a single insert must not show reorder clutter.
 *
 * Modules are loaded with `vi.importActual` and plain paths so
 * tsconfig.test.json, which has no JSX setting, does not compile the renderer
 * `.tsx`. The real code runs in every assertion.
 */
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";
import { beforeAll, describe, expect, it, vi } from "vitest";

interface Seq {
  readonly id: string;
  readonly circular: boolean;
  readonly size: number;
}
interface WorkspaceModule {
  workspaceDisplaySequenceData(
    data: Seq,
    view: "map" | "sequence",
    style: "circular" | "horizontal",
  ): Seq;
  workspaceLayerVisibility(
    view: "map" | "sequence",
    layer: "features-primers" | "features" | "primers" | "translations" | "none",
  ): Readonly<Record<string, boolean>>;
  SelectableWorkspace: (props: {
    readonly document: MoleculeDocument | null;
    readonly selection: null;
    readonly onSelectionChange: () => void;
    readonly onSelectionRefused: () => void;
    readonly sites: readonly never[];
    readonly sitesReason: string;
    readonly title: string;
    readonly testId: string;
  }) => ReactNode;
}
interface EditorModule {
  FragmentRowActions: (props: {
    readonly index: number;
    readonly rowCount: number;
    readonly onMove: () => void;
    readonly onReverse: () => void;
    readonly onRemove: () => void;
  }) => ReactNode;
}
interface FragmentModule {
  FragmentPreparationPanel: (props: {
    readonly mode: "template" | "direct";
    readonly hasDesign: boolean;
    readonly sourceLength: number | null;
    readonly preparedLength: number | null;
    readonly circular: boolean;
    readonly testId: string;
  }) => ReactNode;
}
interface VectorModule {
  VectorPreparationPanel: (props: {
    readonly facts: {
      readonly preparation: { readonly kind: string };
      readonly retainedLength: number;
      readonly mechanism: "none" | "restriction" | "pcr";
      readonly junction: { readonly position: number } | null;
      readonly digestEnds: readonly {
        readonly enzyme: string;
        readonly side: "left" | "right";
        readonly overhang: { readonly polarity: string; readonly length: number };
      }[];
    } | null;
    readonly requiresPcr: boolean;
    readonly hasDesign: boolean;
    readonly sourceLength: number | null;
    readonly testId: string;
  }) => ReactNode;
}

let workspace: WorkspaceModule;
let editor: EditorModule;
let fragments: FragmentModule;
let vector: VectorModule;

beforeAll(async () => {
  workspace = (await vi.importActual(
    "../../src/renderer/src/components/wizard/SelectableWorkspace",
  )) as unknown as WorkspaceModule;
  editor = (await vi.importActual(
    "../../src/renderer/src/components/assembly/fragment-row-editor",
  )) as unknown as EditorModule;
  fragments = (await vi.importActual(
    "../../src/renderer/src/components/assembly/fragments-step",
  )) as unknown as FragmentModule;
  vector = (await vi.importActual(
    "../../src/renderer/src/components/assembly/vector-step",
  )) as unknown as VectorModule;
});

describe("GX7 one OVE workspace, view-only display controls", () => {
  const DATA: Seq = { id: "vec", circular: true, size: 2427 };

  it("draws a circular plasmid horizontally without mutating the source topology", () => {
    const horizontal = workspace.workspaceDisplaySequenceData(DATA, "map", "horizontal");
    expect(horizontal.circular).toBe(false);
    expect(horizontal.size).toBe(DATA.size);
    expect(DATA.circular).toBe(true);
    expect(workspace.workspaceDisplaySequenceData(DATA, "map", "circular")).toBe(DATA);
  });

  it("always draws the sequence view as linear rows", () => {
    const rows = workspace.workspaceDisplaySequenceData(DATA, "sequence", "circular");
    expect(rows.circular).toBe(false);
  });

  it("lets the Display layers hide annotations and show translations on their own", () => {
    expect(workspace.workspaceLayerVisibility("map", "features-primers")).toMatchObject({
      features: true,
      primers: true,
      translations: false,
    });
    expect(workspace.workspaceLayerVisibility("map", "primers")).toMatchObject({
      features: false,
      primers: true,
    });
    expect(workspace.workspaceLayerVisibility("map", "translations")).toMatchObject({
      features: false,
      primers: false,
      translations: true,
    });
    expect(workspace.workspaceLayerVisibility("map", "none")).toMatchObject({
      features: false,
      primers: false,
      translations: false,
    });
  });

  it("offers the four views, Fit, the display toggle and Display in the toolbar", () => {
    const html = renderToStaticMarkup(
      createElement(workspace.SelectableWorkspace, {
        document: null,
        selection: null,
        onSelectionChange: (): void => undefined,
        onSelectionRefused: (): void => undefined,
        sites: [],
        sitesReason: "no enzyme selection",
        title: "Vector · no document",
        testId: "assembly-vector-workspace",
      }),
    );
    for (const label of ["Map", "Sequence", "Enzymes", "Primers"]) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect(html).toContain('data-testid="assembly-vector-workspace-fit"');
    expect(html).toContain('data-testid="assembly-vector-workspace-display-circular"');
    expect(html).toContain('data-testid="assembly-vector-workspace-display-horizontal"');
    expect(html).toContain('data-testid="assembly-vector-workspace-display-layers"');
    expect(html).toContain('data-display-style="circular"');
    expect(html).toContain('data-fit-count="0"');
  });

  it("shows a linear source horizontally and cannot claim a circular display", () => {
    // CU11: the Fragment captures showed `Circular` pressed while a linear 60 bp
    // source was drawn horizontally. The control now reflects the projection:
    // a linear source is always horizontal and the circular choice is disabled
    // with its reason, instead of contradicting the map.
    const linear = moleculeDocumentFromDraft({
      documentId: "linear-source",
      name: "linear fragment",
      molecule: "dna",
      topology: "linear",
      residues: "ACGT".repeat(15),
    });
    const html = renderToStaticMarkup(
      createElement(workspace.SelectableWorkspace, {
        document: linear,
        selection: null,
        onSelectionChange: (): void => undefined,
        onSelectionRefused: (): void => undefined,
        sites: [],
        sitesReason: "no enzyme selection",
        title: "Fragment · linear fragment",
        testId: "assembly-fragment-workspace",
      }),
    );
    expect(html).toContain('data-display-style="horizontal"');
    const circular = openingTagForTestId(html, "assembly-fragment-workspace-display-circular");
    const horizontal = openingTagForTestId(html, "assembly-fragment-workspace-display-horizontal");
    expect(circular).toContain("disabled");
    expect(circular).toContain('title="A linear source is drawn horizontally');
    expect(circular).toContain('aria-pressed="false"');
    expect(horizontal).not.toContain("disabled");
    expect(horizontal).toContain('aria-pressed="true"');
  });
});

/** The opening tag carrying `data-testid`, for attribute assertions. */
function openingTagForTestId(markup: string, testId: string): string {
  const at = markup.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const open = markup.lastIndexOf("<", at);
  const close = markup.indexOf(">", at);
  expect(close, `unterminated ${testId}`).toBeGreaterThan(open);
  return markup.slice(open, close + 1);
}

describe("GX7 compact fragment list and preparation-driven lower panel", () => {
  const actions = {
    index: 0,
    onMove: (): void => undefined,
    onReverse: (): void => undefined,
    onRemove: (): void => undefined,
  };

  it("shows no move controls when there is only one insert", () => {
    const single = renderToStaticMarkup(
      createElement(editor.FragmentRowActions, { ...actions, rowCount: 1 }),
    );
    expect(single).not.toContain('data-testid="assembly-row-up-0"');
    expect(single).not.toContain('data-testid="assembly-row-down-0"');

    const multi = renderToStaticMarkup(
      createElement(editor.FragmentRowActions, { ...actions, rowCount: 3 }),
    );
    expect(multi).toContain('data-testid="assembly-row-up-0"');
    expect(multi).toContain('data-testid="assembly-row-down-0"');
  });

  it("names source and prepared lengths apart and changes text by preparation", () => {
    const pcrPending = renderToStaticMarkup(
      createElement(fragments.FragmentPreparationPanel, {
        mode: "template",
        hasDesign: false,
        sourceLength: 2427,
        preparedLength: null,
        circular: true,
        testId: "assembly-fragment-prep-panel",
      }),
    );
    expect(pcrPending).toContain("Source 2,427 bp");
    expect(pcrPending).toContain("Pending primer design");
    expect(pcrPending).toContain('data-prep="pcr-pending"');

    const direct = renderToStaticMarkup(
      createElement(fragments.FragmentPreparationPanel, {
        mode: "direct",
        hasDesign: false,
        sourceLength: 600,
        preparedLength: 600,
        circular: false,
        testId: "assembly-fragment-prep-panel",
      }),
    );
    expect(direct).toContain("PCR not required");
    expect(direct).toContain('data-prep="direct"');
    expect(direct).not.toContain("Design primers");
  });
});

describe("GX7 lower-left vector panel reports physical ends", () => {
  it("shows both digest ends without a primer editor", () => {
    const facts = {
      preparation: { kind: "single-cut" },
      retainedLength: 2427,
      mechanism: "restriction" as const,
      junction: null,
      digestEnds: [
        { enzyme: "EcoRI", side: "left" as const, overhang: { polarity: "5'", length: 4 } },
        { enzyme: "EcoRI", side: "right" as const, overhang: { polarity: "5'", length: 4 } },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(vector.VectorPreparationPanel, {
        facts,
        requiresPcr: false,
        hasDesign: false,
        sourceLength: 2427,
        testId: "assembly-vector-prep-panel",
      }),
    );
    expect(html).toContain('data-preparation="single-cut"');
    // renderToStaticMarkup escapes the apostrophe in the 5' label.
    expect(html).toContain("EcoRI left 5&#x27; 4 nt");
    expect(html).toContain("EcoRI right 5&#x27; 4 nt");
    expect(html).not.toContain("No vector primers yet");
  });

  it("reports a direct prepared linear source with PCR not required", () => {
    const html = renderToStaticMarkup(
      createElement(vector.VectorPreparationPanel, {
        facts: {
          preparation: { kind: "direct-linear" },
          retainedLength: 600,
          mechanism: "none",
          junction: null,
          digestEnds: [],
        },
        requiresPcr: false,
        hasDesign: false,
        sourceLength: 600,
        testId: "assembly-vector-prep-panel",
      }),
    );
    expect(html).toContain('data-preparation="direct-linear"');
    expect(html).toContain("PCR not required");
    expect(html).toContain("Source 600 bp");
    expect(html).toContain("Prepared 600 bp");
  });
});
