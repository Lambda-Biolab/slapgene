/**
 * The one-insert entry's single slot.
 *
 * The desktop unit suite runs in Node without jsdom, so the Fragment tab is
 * rendered to static markup and the assertions read the structure a user gets:
 * one insert slot, an editable empty row, the source controls inside the slot,
 * and no control that would add a second insert. The dialog's own state and the
 * replace-on-pick action belong to `AssemblyDialog.tsx`; these tests pin the
 * presentation that makes the slot and its sources discoverable.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { moleculeDocumentFromDraft } from "@slapgene/core";

import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  FragmentsStepPanel,
  type FragmentsStepProps,
} from "../../src/renderer/src/components/assembly/fragments-step";
import { wizardTabs } from "../../src/renderer/src/wizard-steps";

const noop = (): void => undefined;

function document(documentId: string, name: string): ReturnType<typeof moleculeDocumentFromDraft> {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology: "linear",
    residues: "ACGTACGTACGT",
  });
}

const DOCUMENTS = [document("vec", "Vector"), document("ins", "Insert donor")];

/** The row the single entry starts with: one editable insert, no source yet. */
function emptyInsertRow(name = "Insert"): FragmentRow {
  return {
    rowKey: "row-1",
    kind: "document",
    documentId: "",
    name,
    pastedResidues: "",
    region: "whole",
    selection: null,
    orientation: "+",
    sourceMode: "template",
    design: null,
  };
}

function baseProps(overrides: Partial<FragmentsStepProps> = {}): FragmentsStepProps {
  return {
    rows: [],
    planned: [],
    documents: DOCUMENTS,
    pastedDocument: null,
    offerOrder: DOCUMENTS,
    vectorDocumentId: "vec",
    activeRowKey: null,
    isGoldenGate: false,
    enzyme: "BsaI",
    entry: "single",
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

function render(props: FragmentsStepProps): string {
  return renderToStaticMarkup(createElement(FragmentsStepPanel, props));
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("one-insert slot", () => {
  it("renders the single slot with an editable empty insert and its sources", () => {
    const html = render(baseProps({ rows: [emptyInsertRow()] }));

    expect(html).toContain('data-testid="assembly-insert-slot"');
    expect(html).toContain('data-entry="single"');
    expect(html).toContain('data-testid="assembly-row-0"');
    // The empty row asks for a source instead of reporting "cannot be planned".
    expect(html).toContain('data-testid="assembly-row-pending-0"');
    expect(html).not.toContain('data-testid="assembly-row-error-0"');

    // The source ports live inside the slot, not in a secondary area.
    expect(html).toContain('data-testid="assembly-insert-source"');
    expect(html).toContain('data-testid="assembly-source-browse-fragments"');
    expect(html).toContain('data-testid="assembly-add-document"');
    expect(html).toContain('data-testid="assembly-add-paste"');
    expect(html).toContain("Use pasted sequence as the Insert");
    expect(html).toContain("Use an open document as the Insert");

    // One insert means one row: there is no "add another insert" control.
    expect(html).not.toContain('data-testid="assembly-fragments-more"');
    expect(html).not.toContain('data-testid="assembly-fragments-fewer"');
    expect(html).not.toContain('data-testid="assembly-fragments-count-open"');
    expect(html).not.toContain('data-testid="assembly-fragment-secondary"');
    expect(html).not.toContain("More fragments");
  });

  it("keeps the slot and its source controls when the entry opens with no row yet", () => {
    const html = render(baseProps({ rows: [] }));

    expect(html).toContain('data-testid="assembly-insert-slot"');
    expect(html).toContain('data-testid="assembly-fragments-empty"');
    expect(html).toContain('data-testid="assembly-insert-source"');
    expect(html).toContain('data-testid="assembly-source-browse-fragments"');
    expect(html).not.toContain('data-testid="assembly-row-0"');
    expect(html).not.toContain('data-testid="assembly-fragments-more"');
  });

  it("keeps exactly one editable row when the slot holds a chosen source", () => {
    const chosen: FragmentRow = {
      ...emptyInsertRow("Insert donor"),
      documentId: "ins",
    };
    const html = render(baseProps({ rows: [chosen] }));

    expect(occurrences(html, 'data-testid="assembly-row-0"')).toBe(1);
    expect(html).not.toContain('data-testid="assembly-row-1"');
    expect(html).toContain('data-testid="assembly-insert-replaces"');
    expect(html).not.toContain('data-testid="assembly-fragments-more"');
  });

  it("keeps the multi entry's add-row controls and plural section", () => {
    const html = render(
      baseProps({
        entry: "multi",
        rows: [
          { ...emptyInsertRow("Fragment 1"), rowKey: "row-1", sourceMode: "direct" },
          { ...emptyInsertRow("Fragment 2"), rowKey: "row-2", sourceMode: "direct" },
        ],
      }),
    );

    expect(html).toContain('data-testid="assembly-fragment-secondary"');
    expect(html).toContain('data-testid="assembly-fragments-more"');
    expect(html).toContain('data-testid="assembly-fragments-count-open"');
    expect(html).toContain("More fragments");
    expect(html).not.toContain('data-testid="assembly-insert-slot"');
    expect(html).not.toContain('data-testid="assembly-insert-source"');
  });

  it("keeps the entry's tab label singular", () => {
    expect(wizardTabs("single", 1)[1]).toEqual({ id: "fragments", label: "Fragment" });
    expect(wizardTabs("single", 3)[1]).toEqual({ id: "fragments", label: "Fragment" });
  });
});
