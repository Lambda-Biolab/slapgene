import { describe, expect, it } from "vitest";

import type { Span } from "@slapgene/core";

import type { FragmentRow } from "../../src/renderer/src/components/assembly/assembly-helpers";
import {
  newDocumentRow,
  newPastedRow,
  singleSlotReplacement,
} from "../../src/renderer/src/components/assembly/assembly-row-builders";

/**
 * The row builders that back the wizard's add paths.
 *
 * These are characterization tests for the extraction: the builders must stay
 * byte-identical to the row literals and single-slot shapes they replaced, so
 * every field and its order is pinned, including the pasted variant's empty
 * `documentId` and the `Number of Fragments…` growth's source-less row. The
 * builders take no vector input, so a document row naming the vector document
 * and one naming a fragment share the same shape; there is no hidden vector
 * branch to drift into.
 */

/** The field order every fresh row literal carries, pinned so a reordering
 * cannot slip through unnoticed. */
const FRESH_ROW_KEY_ORDER = [
  "rowKey",
  "kind",
  "documentId",
  "name",
  "pastedResidues",
  "region",
  "selection",
  "orientation",
  "sourceMode",
  "design",
] as const;

const SLOT: FragmentRow = {
  rowKey: "row-1",
  kind: "document",
  documentId: "doc-old",
  name: "Old source",
  pastedResidues: "",
  region: "whole",
  selection: null,
  orientation: "+",
  sourceMode: "direct",
  design: null,
};

describe("newDocumentRow", () => {
  it("builds the untouched document row the add paths append", () => {
    const row = newDocumentRow({ rowKey: "row-3", documentId: "doc-7", name: "Insert A" });
    expect(row).toEqual({
      rowKey: "row-3",
      kind: "document",
      documentId: "doc-7",
      name: "Insert A",
      pastedResidues: "",
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      design: null,
    });
    expect(Object.keys(row)).toEqual(FRESH_ROW_KEY_ORDER);
  });

  it("builds the source-less row the fragment-count growth appends", () => {
    // `applyFragmentCount` grows with an empty documentId and a position-like
    // name until a source is chosen; the rest of the shape is untouched.
    const row = newDocumentRow({ rowKey: "row-4", documentId: "", name: "Fragment 4" });
    expect(row).toEqual({
      rowKey: "row-4",
      kind: "document",
      documentId: "",
      name: "Fragment 4",
      pastedResidues: "",
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      design: null,
    });
  });

  it("takes no vector input: a vector document id shares the fragment row shape", () => {
    const asVector = newDocumentRow({ rowKey: "row-9", documentId: "vec-1", name: "Vector" });
    const asFragment = newDocumentRow({ rowKey: "row-10", documentId: "frag-1", name: "Insert" });
    // Only the caller's key, document id and name may differ; every default is
    // shared, so no vector-specific branch can hide in the builder.
    expect(asVector).toEqual({
      ...asFragment,
      rowKey: "row-9",
      documentId: "vec-1",
      name: "Vector",
    });
    expect(Object.keys(asVector)).toEqual(FRESH_ROW_KEY_ORDER);
  });
});

describe("newPastedRow", () => {
  it("builds the pasted row with the parser's key, name and residues", () => {
    const row = newPastedRow({
      rowKey: "row-2",
      name: "Pasted fragment",
      pastedResidues: "GATCGATCGATC",
    });
    expect(row).toEqual({
      rowKey: "row-2",
      kind: "pasted",
      documentId: "",
      name: "Pasted fragment",
      pastedResidues: "GATCGATCGATC",
      region: "whole",
      selection: null,
      orientation: "+",
      sourceMode: "direct",
      design: null,
    });
    expect(Object.keys(row)).toEqual(FRESH_ROW_KEY_ORDER);
  });
});

describe("singleSlotReplacement", () => {
  it("fills the one slot in place, keeping its key and the active row", () => {
    const replacement = singleSlotReplacement([SLOT], {
      kind: "document",
      documentId: "doc-new",
      name: "New source",
      pastedResidues: "",
    });
    expect(replacement.activeRowKey).toBe("row-1");
    expect(replacement.rows).toHaveLength(1);
    expect(replacement.rows[0]).toEqual({
      ...SLOT,
      documentId: "doc-new",
      name: "New source",
    });
    // The slot keeps its identity: the row key survives the source change.
    expect(replacement.rows[0]?.rowKey).toBe(SLOT.rowKey);
  });

  it("moves only the patched source fields, never the row's own region or design", () => {
    const selection: Span = { kind: "range", start: 5, end: 40 };
    const slot: FragmentRow = {
      ...SLOT,
      region: "selection",
      selection,
      orientation: "-",
      sourceMode: "template",
    };
    const replacement = singleSlotReplacement([slot], {
      kind: "pasted",
      documentId: "",
      name: "Pasted fragment",
      pastedResidues: "ATATAT",
    });
    expect(replacement.rows).toHaveLength(1);
    expect(replacement.rows[0]).toEqual({
      ...slot,
      kind: "pasted",
      documentId: "",
      name: "Pasted fragment",
      pastedResidues: "ATATAT",
    });
    expect(replacement.rows[0]?.selection).toBe(selection);
    expect(replacement.activeRowKey).toBe("row-1");
  });

  it("keeps the row order when a longer list is handed in, patching only the slot", () => {
    const second: FragmentRow = { ...SLOT, rowKey: "row-2", name: "Second" };
    const replacement = singleSlotReplacement([SLOT, second], {
      kind: "document",
      documentId: "doc-new",
      name: "New source",
      pastedResidues: "",
    });
    expect(replacement.rows.map((row) => row.rowKey)).toEqual(["row-1", "row-2"]);
    expect(replacement.rows[1]).toEqual(second);
    expect(replacement.activeRowKey).toBe("row-1");
  });

  it("reports a null active key for an empty list", () => {
    const replacement = singleSlotReplacement([], { name: "Orphan" });
    expect(replacement.rows).toEqual([]);
    expect(replacement.activeRowKey).toBeNull();
  });
});
