import { moleculeDocumentFromDraft } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import {
  WORKSPACE_SELECTION_EMPTY_DOCUMENT,
  WORKSPACE_SELECTION_INVALID_CARET,
  WORKSPACE_SELECTION_WRAPS_ORIGIN,
  describeWorkspaceSelection,
  selectionFromOve,
  siteRow,
  workspaceRows,
} from "../../src/renderer/src/assembly-workspace-model";
import { projectDocument } from "@slapgene/ove-adapter";

describe("selectionFromOve", () => {
  it("converts an inclusive selection layer to a half-open span", () => {
    const outcome = selectionFromOve(
      { selectionLayer: { start: 60, end: 65 }, caretPosition: -1 },
      200,
      "circular",
    );
    expect(outcome).toEqual({ ok: true, span: { kind: "range", start: 60, end: 66 } });
  });

  it("keeps a one-base selection as one base", () => {
    const outcome = selectionFromOve({ selectionLayer: { start: 7, end: 7 } }, 20, "linear");
    expect(outcome).toEqual({ ok: true, span: { kind: "range", start: 7, end: 8 } });
  });

  it("prefers a caret and reports it as an insertion point", () => {
    const outcome = selectionFromOve(
      { selectionLayer: { start: 1, end: 3 }, caretPosition: 12 },
      20,
      "linear",
    );
    expect(outcome).toEqual({ ok: true, span: { kind: "caret", start: 12, end: 12 } });
  });

  it("wraps the origin insertion point of a circular molecule", () => {
    const outcome = selectionFromOve({ caretPosition: 44 }, 44, "circular");
    expect(outcome).toEqual({ ok: true, span: { kind: "caret", start: 0, end: 0 } });
  });

  it("accepts the end insertion point of a linear molecule", () => {
    const outcome = selectionFromOve({ caretPosition: 44 }, 44, "linear");
    expect(outcome).toEqual({ ok: true, span: { kind: "caret", start: 44, end: 44 } });
  });

  it("refuses a caret past a linear molecule's last base", () => {
    const outcome = selectionFromOve({ caretPosition: 45 }, 44, "linear");
    expect(outcome).toMatchObject({ ok: false, code: WORKSPACE_SELECTION_INVALID_CARET });
  });

  it("returns no span for the fork's cleared selection", () => {
    expect(
      selectionFromOve({ selectionLayer: { start: -1, end: -1 }, caretPosition: -1 }, 20, "linear"),
    ).toEqual({ ok: true, span: null });
  });

  it("refuses a selection that crosses the origin instead of splitting it", () => {
    const outcome = selectionFromOve({ selectionLayer: { start: 195, end: 5 } }, 200, "circular");
    expect(outcome).toMatchObject({ ok: false, code: WORKSPACE_SELECTION_WRAPS_ORIGIN });
    if (!outcome.ok) expect(outcome.message).toContain("crosses the origin");
  });

  it("clamps a selection layer that overruns the molecule", () => {
    const outcome = selectionFromOve({ selectionLayer: { start: 18, end: 40 } }, 20, "linear");
    expect(outcome).toEqual({ ok: true, span: { kind: "range", start: 18, end: 20 } });
  });

  it("refuses a gesture on an empty document", () => {
    const outcome = selectionFromOve({ caretPosition: 0 }, 0, "linear");
    expect(outcome).toMatchObject({ ok: false, code: WORKSPACE_SELECTION_EMPTY_DOCUMENT });
  });
});

describe("describeWorkspaceSelection", () => {
  it("labels a range 1-based and a caret as an insertion point", () => {
    expect(describeWorkspaceSelection({ kind: "range", start: 60, end: 66 })).toBe(
      "residues 61–66",
    );
    expect(describeWorkspaceSelection({ kind: "caret", start: 63, end: 63 })).toBe(
      "insertion point 64",
    );
    expect(describeWorkspaceSelection(null)).toBe("no selection");
  });
});

describe("workspaceRows", () => {
  it("lists the document's primers with half-open spans", () => {
    const document = moleculeDocumentFromDraft({
      documentId: "workspace-primers",
      name: "workspace",
      molecule: "dna",
      topology: "circular",
      residues: `AC${"ACGTTGCAAG"}TGCAAGTCCTAGGCTAACCGGTTACGATCGTAGCTAGCTAGGCTA`,
      primers: [
        {
          id: "primer-1",
          name: "forward primer",
          sequence: "ACGTTGCAAG",
          notes: "",
          color: null,
          phosphorylated5Prime: false,
          dateAdded: "2026-01-01T00:00:00.000Z",
          metadata: { binding: { start: 2, end: 12, strand: "forward" } },
        },
      ],
    });
    const projected = projectDocument(document, { surfaceId: "workspace-test" });
    const rows = workspaceRows(projected.sequenceData);
    expect(rows.primers).toHaveLength(1);
    expect(rows.primers[0]?.label).toBe("forward primer");
    expect(rows.primers[0]?.span).toEqual({ start: 2, end: 12 });
    expect(rows.primers[0]?.detail).toContain("forward");
    expect(workspaceRows(null)).toEqual({ enzymes: [], primers: [] });
  });
});

describe("siteRow", () => {
  it("marks the science recognition start and names the cut", () => {
    const row = siteRow({
      key: "SmaI:63",
      label: "SmaI (64)",
      siteStart: 60,
      cut: 63,
      strand: 1,
    });
    expect(row).toEqual({
      key: "SmaI:63",
      label: "SmaI (64)",
      span: { start: 60, end: 61 },
      detail: "cut 64 · forward",
    });
  });
});
