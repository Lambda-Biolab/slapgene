/**
 * GP4: the Vector/Fragment reading order and the compact multi-insert list.
 *
 * No DOM harness is available, so the panels render to static markup and the
 * authored stylesheet is read for the 1280x800 geometry contract. The tests pin
 * the hierarchy (source, method, range, summary, options), one selected
 * inspector instead of one full form per row, occurrence keys that survive a
 * reorder, long-name wrapping, and the keyboard focusability of the primary and
 * list controls.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft } from "@slapgene/core";

import type { PreparationReadiness } from "../../src/renderer/src/assembly-readiness";
import type { PartPlanOutcome, PlannedPart } from "../../src/renderer/src/assembly-wizard-model";
import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  FragmentRowEditor,
  type FragmentRowEditorProps,
} from "../../src/renderer/src/components/assembly/fragment-row-editor";
import {
  FragmentsStepPanel,
  type FragmentsStepProps,
} from "../../src/renderer/src/components/assembly/fragments-step";
import {
  VectorStepPanel,
  type VectorStepProps,
} from "../../src/renderer/src/components/assembly/vector-step";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const STYLES = readFileSync(path.resolve(TEST_DIR, "../../src/renderer/src/styles.css"), "utf8");

const noop = (): void => undefined;

// Long synthetic locus names used to assert wrapping; not credentials.
const VECTOR_NAME = "VECTOR_WITH_A_VERY_LONG_LOCUS_NAME_that_must_not_be_cut_off_in_the_panel"; // pragma: allowlist secret
const FRAGMENT_NAME =
  "INSERT_WITH_A_VERY_LONG_LOCUS_NAME_that_still_has_to_wrap_inside_the_compact_list"; // pragma: allowlist secret

function document(
  documentId: string,
  name: string,
  topology: "linear" | "circular" = "linear",
): ReturnType<typeof moleculeDocumentFromDraft> {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology,
    residues: "ACGT".repeat(5),
  });
}

function readyPreparation(): PreparationReadiness {
  return {
    sourceDocumentId: "vec",
    sourceRevision: 1,
    topology: "circular",
    removed: { kind: "range", start: 4, end: 10 },
    retainedLength: 14,
    requiresPcr: false,
    primerDesign: null,
    amplicon: null,
    ampliconIdentity: "not-required",
    overlaps: [],
  };
}

function vectorPlan(): PartPlanOutcome {
  return {
    ok: true,
    part: {
      rowKey: "vector",
      name: VECTOR_NAME,
      residues: "ACGT".repeat(5),
      topology: "linear",
      orientation: "+",
      origin: 0,
      length: 20,
    },
  };
}

function vectorProps(overrides: Partial<VectorStepProps> = {}): VectorStepProps {
  const source = document("vec", VECTOR_NAME, "circular");
  return {
    source,
    documentId: "vec",
    selection: { kind: "range", start: 4, end: 10 },
    range: { kind: "range", start: 4, end: 10 },
    sites: [],
    sitesReason: null,
    plan: vectorPlan(),
    facts: "The vector is planned",
    planFactsText: null,
    readiness: { phase: "ready", preparation: readyPreparation() },
    offerOrder: [source],
    recent: [],
    sourceBusy: false,
    sourceListOpen: null,
    isGoldenGate: false,
    enzyme: "",
    enzymeDetails: null,
    digest: "digest",
    digestChoices: [],
    digestProblem: null,
    regionText: null,
    isTerminalHomology: true,
    mode: "replace-region",
    cutEnzyme: "",
    cutEnzyme2: "",
    selectedSite: null,
    captureSites: [],
    pcrHint: "The vector is not opened by PCR",
    designingVector: false,
    primerDesign: null,
    primerError: null,
    orientation: "+",
    region: "whole",
    positionText: "0",
    linearise: false,
    workspaceNotice: null,
    onChangeSelection: noop,
    onSelectionRefused: noop,
    onChooseDocument: noop,
    onToggleSourceList: noop,
    onBrowse: noop,
    onChooseRecent: noop,
    onDropFile: noop,
    onEnzyme: noop,
    onDigest: noop,
    onChooseMode: noop,
    onMarkModeChosen: noop,
    onCutEnzyme: noop,
    onCutEnzyme2: noop,
    onSite: noop,
    onDesignVector: noop,
    onRegion: noop,
    onPositionText: noop,
    onLinearise: noop,
    onOrientation: noop,
    ...overrides,
  };
}

function part(name: string): PlannedPart {
  return {
    rowKey: name,
    name,
    residues: "ACGT".repeat(5),
    topology: "linear",
    orientation: "+",
    origin: 0,
    length: 20,
  };
}

function fragmentRow(rowKey: string, name = FRAGMENT_NAME): FragmentRow {
  return {
    rowKey,
    kind: "document",
    documentId: "ins",
    name,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "template",
    design: null,
  };
}

function editorProps(overrides: Partial<FragmentRowEditorProps> = {}): FragmentRowEditorProps {
  const row = fragmentRow("row-1");
  return {
    row,
    index: 0,
    rowCount: 1,
    part: part(row.name),
    error: null,
    lost: false,
    fragmentRange: null,
    report: null,
    isGoldenGate: false,
    isTerminalHomology: true,
    documents: [document("vec", VECTOR_NAME, "circular"), document("ins", FRAGMENT_NAME)],
    offerOrder: [document("ins", FRAGMENT_NAME)],
    vectorDocumentId: "vec",
    onDocument: noop,
    onName: noop,
    onRegion: noop,
    onRange: noop,
    sourceLength: 20,
    sourceTopology: "linear",
    onOrientation: noop,
    onSourceMode: noop,
    onMove: noop,
    onReverse: noop,
    onRemove: noop,
    ...overrides,
  };
}

function fragmentsProps(overrides: Partial<FragmentsStepProps> = {}): FragmentsStepProps {
  const documents = [document("vec", VECTOR_NAME, "circular"), document("ins", FRAGMENT_NAME)];
  return {
    rows: [
      fragmentRow("a", "Insert A"),
      fragmentRow("b", "Insert B"),
      fragmentRow("c", "Insert C"),
    ],
    planned: [],
    documents,
    pastedDocument: null,
    offerOrder: documents,
    vectorDocumentId: "vec",
    activeRowKey: "b",
    isGoldenGate: false,
    enzyme: "BsaI",
    entry: "multi",
    isTerminalHomology: true,
    canAddDocument: true,
    workspaceNotice: null,
    nestedOpenerRef: { current: null },
    selectionFor: () => null,
    fragmentReportFor: () => null,
    pasteText: "",
    setPasteText: noop,
    pasteError: null,
    addPastedFragment: noop,
    recent: [],
    sourceBusy: false,
    sourceListOpen: null,
    setSourceListOpen: noop,
    pickSource: async () => undefined,
    onSelectFile: async () => null,
    onOpenRecent: async () => null,
    onDropSource: async () => null,
    changeRowSelection: noop,
    noteWorkspaceRefusal: noop,
    addDocumentFragment: noop,
    removeRow: noop,
    moveRow: noop,
    updateRow: noop,
    setCountDialogOpen: noop,
    setOrderDialogOpen: noop,
    editPrimer: noop,
    setActiveRowKey: noop,
    ...overrides,
  };
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

function orderOf(html: string, hierarchy: string): number {
  return html.indexOf(`data-hierarchy="${hierarchy}"`);
}

function listKeys(html: string): readonly string[] {
  return [
    ...html.matchAll(/data-row-key="([^"]+)" data-testid="assembly-fragment-list-row-/gu),
  ].map((match) => match[1] ?? "");
}

function buttonMarkup(html: string, testId: string): string {
  const at = html.indexOf(`data-testid="${testId}"`);
  expect(at, `no ${testId}`).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<button", at);
  const end = html.indexOf(">", at);
  return html.slice(start, end);
}

function ruleBody(selector: string): string {
  const pattern = new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} \\{`, "mu");
  const match = pattern.exec(STYLES);
  expect(match, `no rule for ${selector}`).not.toBeNull();
  if (match === null) return "";
  const start = match.index + match[0].length;
  const end = STYLES.indexOf("\n}", start);
  expect(end, `unterminated rule for ${selector}`).toBeGreaterThan(start);
  return STYLES.slice(start, end);
}

describe("Vector reading order", () => {
  it("reads source, method, range, summary, then secondary options", () => {
    const html = renderToStaticMarkup(createElement(VectorStepPanel, vectorProps()));

    const source = orderOf(html, "source");
    const method = orderOf(html, "method");
    const range = orderOf(html, "range");
    const summary = orderOf(html, "summary");
    const options = orderOf(html, "options");
    expect(source).toBeGreaterThan(-1);
    expect(method).toBeGreaterThan(source);
    expect(range).toBeGreaterThan(method);
    expect(summary).toBeGreaterThan(range);
    expect(options).toBeGreaterThan(summary);
  });

  it("keeps the atomic range and its Apply action reachable in the range block", () => {
    const html = renderToStaticMarkup(createElement(VectorStepPanel, vectorProps()));

    expect(html).toContain('data-testid="assembly-vector-range-from"');
    expect(html).toContain('data-testid="assembly-vector-range-to"');
    expect(html).toContain('data-testid="assembly-vector-range-apply"');
    expect(html).toContain("Apply range");
  });
});

describe("Fragment row reading order", () => {
  it("reads source, method, range, summary, then the secondary options", () => {
    const html = renderToStaticMarkup(createElement(FragmentRowEditor, editorProps()));

    const source = orderOf(html, "source");
    const method = orderOf(html, "method");
    const range = orderOf(html, "range");
    const summary = orderOf(html, "summary");
    const options = orderOf(html, "options");
    expect(source).toBeGreaterThan(-1);
    expect(method).toBeGreaterThan(source);
    expect(range).toBeGreaterThan(method);
    expect(summary).toBeGreaterThan(range);
    expect(options).toBeGreaterThan(summary);
  });

  it("keeps the long name and the range Apply action in the editor", () => {
    const html = renderToStaticMarkup(createElement(FragmentRowEditor, editorProps()));

    expect(html).toContain(FRAGMENT_NAME);
    expect(html).toContain('data-testid="assembly-row-range-0-apply"');
    expect(html).toContain("Apply range");
  });
});

describe("multi-insert list and inspector", () => {
  it("renders one compact ordered list and only the selected row's editor", () => {
    const html = renderToStaticMarkup(createElement(FragmentsStepPanel, fragmentsProps()));

    expect(html).toContain('data-testid="assembly-fragment-list"');
    expect(occurrences(html, 'data-testid="assembly-fragment-list-row-')).toBe(3);
    expect(html).toContain('data-testid="assembly-fragment-inspector"');
    // Only the selected row (index 1) has a full editor.
    expect(html).toContain('data-testid="assembly-row-1"');
    expect(html).not.toContain('data-testid="assembly-row-0"');
    expect(html).not.toContain('data-testid="assembly-row-2"');
    // The list still exposes every row as a focusable button.
    expect(buttonMarkup(html, "assembly-row-activate-0")).toContain("<button");
    expect(buttonMarkup(html, "assembly-row-activate-2")).not.toContain("disabled");
  });

  it("keeps occurrence keys stable when the rows are reordered", () => {
    const first = renderToStaticMarkup(createElement(FragmentsStepPanel, fragmentsProps()));
    expect(listKeys(first)).toEqual(["a", "b", "c"]);

    const reordered = renderToStaticMarkup(
      createElement(
        FragmentsStepPanel,
        fragmentsProps({
          rows: [
            fragmentRow("c", "Insert C"),
            fragmentRow("a", "Insert A"),
            fragmentRow("b", "Insert B"),
          ],
          activeRowKey: "a",
        }),
      ),
    );
    expect(listKeys(reordered)).toEqual(["c", "a", "b"]);
    expect(reordered).toContain('data-testid="assembly-fragment-inspector" data-row-key="a"');
  });

  it("wraps a long fragment name instead of truncating it", () => {
    const html = renderToStaticMarkup(
      createElement(
        FragmentsStepPanel,
        fragmentsProps({ rows: [fragmentRow("a", FRAGMENT_NAME)] }),
      ),
    );

    expect(html).toContain(FRAGMENT_NAME);
    expect(ruleBody(".assembly-fragment-list__name")).toContain("overflow-wrap: anywhere");
  });

  it("keeps Browse and Recent as the source ports", () => {
    const html = renderToStaticMarkup(createElement(FragmentsStepPanel, fragmentsProps()));

    expect(html).toContain('data-testid="assembly-source-browse-fragments"');
    expect(html).toContain('data-testid="assembly-source-recent-fragments"');
  });
});

describe("1280x800 stylesheet contract", () => {
  it("does not nest a body scroller around the quadrant grid", () => {
    expect(ruleBody(".assembly-modal .modal__body")).toContain("overflow: hidden");
    expect(STYLES).toMatch(
      /@media \(max-width: 1099px\) \{[\s\S]*?\.assembly-modal \.modal__body \{\s*overflow-y: auto;/u,
    );
  });

  it("gives each config block a full-width, shrinkable row", () => {
    const body = ruleBody(".assembly-config__section");
    expect(body).toContain("flex: 1 1 100%");
    expect(body).toContain("min-width: 0");
  });

  it("keeps the selected inspector shrinkable", () => {
    expect(ruleBody(".assembly-fragment-inspector")).toContain("min-width: 0");
  });
});
