import { describe, expect, it } from "vitest";
import {
  INITIAL_LAYOUT,
  MAX_PANE_RATIO,
  MIN_PANE_RATIO,
  activePane,
  closePane,
  focusPane,
  isSplitShortcut,
  moveToOtherPane,
  paneFor,
  paneMounts,
  reconcileLayout,
  setPaneDocument,
  setPaneView,
  setRatio,
  splitPane,
  surfaceIdFor,
  surfaceVariantFor,
  toggleMultifile,
  type WorkspaceLayout,
} from "../../src/renderer/src/layout";

function withDocument(documentId: string): WorkspaceLayout {
  return reconcileLayout(INITIAL_LAYOUT, [documentId], documentId);
}

function splitWith(documents: readonly string[], orientation = "side-by-side" as const) {
  const active = documents[0] ?? null;
  return splitPane(reconcileLayout(INITIAL_LAYOUT, documents, active), orientation, documents);
}

describe("document pane layout", () => {
  it("keeps the R3c-2 surface id for a single copy and suffixes the second pane", () => {
    expect(surfaceIdFor("doc-a", "map")).toBe("doc-a::map");
    expect(surfaceIdFor("doc-a", "sequence", "primary")).toBe("doc-a::sequence");
    expect(surfaceIdFor("doc-a", "map", "secondary")).toBe("doc-a::map::secondary");
  });

  it("splits one document into two panes showing the same sequence", () => {
    const layout = splitWith(["doc-a"]);
    expect(layout.panes).toHaveLength(2);
    expect(layout.panes[0]?.documentId).toBe("doc-a");
    expect(layout.panes[1]?.documentId).toBe("doc-a");
    expect(surfaceVariantFor(layout, "primary", "doc-a")).toBe("primary");
    expect(surfaceVariantFor(layout, "secondary", "doc-a")).toBe("secondary");
    expect(layout.orientation).toBe("side-by-side");
  });

  it("splits two documents into separate panes and can change orientation", () => {
    const layout = splitWith(["doc-a", "doc-b"]);
    expect(layout.panes[1]?.documentId).toBe("doc-b");
    expect(layout.orientation).toBe("side-by-side");
    const vertical = splitPane(layout, "top-and-bottom", ["doc-a", "doc-b"]);
    expect(vertical.orientation).toBe("top-and-bottom");
    expect(vertical.panes).toHaveLength(2);
  });

  it("does not split without an open document", () => {
    expect(splitPane(INITIAL_LAYOUT, "side-by-side", [])).toBe(INITIAL_LAYOUT);
  });

  it("gives each pane its own view and last surface panel", () => {
    let layout = splitWith(["doc-a", "doc-b"]);
    layout = setPaneView(layout, "secondary", "sequence");
    expect(paneFor(layout, "secondary")?.view).toBe("sequence");
    expect(paneFor(layout, "secondary")?.panel).toBe("sequence");
    layout = setPaneView(layout, "secondary", "history");
    expect(paneFor(layout, "secondary")?.view).toBe("history");
    expect(paneFor(layout, "secondary")?.panel).toBe("sequence");
  });

  it("focuses a pane without changing documents", () => {
    const layout = focusPane(splitWith(["doc-a", "doc-b"]), "secondary");
    expect(activePane(layout).documentId).toBe("doc-b");
    expect(layout.panes.map((pane) => pane.documentId)).toEqual(["doc-a", "doc-b"]);
  });

  it("closes the secondary pane without closing the document", () => {
    const layout = closePane(splitWith(["doc-a", "doc-b"]), "secondary");
    expect(layout.panes).toHaveLength(1);
    expect(layout.panes[0]?.id).toBe("primary");
    expect(layout.panes[0]?.documentId).toBe("doc-a");
    expect(layout.activePaneId).toBe("primary");
  });

  it("promotes the remaining pane when the primary pane closes", () => {
    const layout = closePane(splitWith(["doc-a", "doc-b"]), "primary");
    expect(layout.panes).toHaveLength(1);
    expect(layout.panes[0]?.documentId).toBe("doc-b");
    expect(layout.activePaneId).toBe("primary");
  });

  it("does not close the only pane", () => {
    const single = withDocument("doc-a");
    expect(closePane(single, "primary")).toBe(single);
  });

  it("moves a document to the other pane by exchanging documents and views", () => {
    let layout = splitWith(["doc-a", "doc-b"]);
    layout = setPaneView(layout, "primary", "sequence");
    const moved = moveToOtherPane(layout);
    expect(moved.panes[0]?.documentId).toBe("doc-b");
    expect(moved.panes[1]?.documentId).toBe("doc-a");
    expect(moved.panes[1]?.view).toBe("sequence");
    expect(moved.activePaneId).toBe("secondary");
    // Each document is still shown once, so it keeps its primary surface id.
    expect(surfaceVariantFor(moved, "primary", "doc-b")).toBe("primary");
    expect(surfaceVariantFor(moved, "secondary", "doc-a")).toBe("primary");
  });

  it("refuses to move when both panes show the same document", () => {
    const layout = splitWith(["doc-a"]);
    expect(moveToOtherPane(layout)).toBe(layout);
  });

  it("clamps the divider ratio to the documented range", () => {
    expect(setRatio(INITIAL_LAYOUT, 5).ratio).toBe(MIN_PANE_RATIO);
    expect(setRatio(INITIAL_LAYOUT, 95).ratio).toBe(MAX_PANE_RATIO);
    expect(setRatio(INITIAL_LAYOUT, 50.4).ratio).toBe(50);
  });

  it("toggles the multifile summary without dropping the pane layout", () => {
    const layout = toggleMultifile(splitWith(["doc-a", "doc-b"]));
    expect(layout.multifile).toBe(true);
    expect(layout.panes).toHaveLength(2);
  });

  it("repairs panes after a document closes and follows the active document", () => {
    const layout = splitWith(["doc-a", "doc-b"]);
    const closed = reconcileLayout(layout, ["doc-b"], "doc-b");
    expect(closed.panes[0]?.documentId).toBe("doc-b");
    expect(closed.panes[1]?.documentId).toBe("doc-b");
    expect(activePane(closed).documentId).toBe("doc-b");

    const none = reconcileLayout(layout, [], null);
    expect(none.panes.every((pane) => pane.documentId === null)).toBe(true);
  });

  it("gives a closed document's pane the active document and leaves the other pane alone", () => {
    const layout = splitWith(["doc-a", "doc-b", "doc-c"]);
    expect(layout.panes[1]?.documentId).toBe("doc-b");
    const closed = reconcileLayout(layout, ["doc-a", "doc-c"], "doc-a");
    expect(closed.panes[0]?.documentId).toBe("doc-a");
    expect(closed.panes[1]?.documentId).toBe("doc-a");
  });

  it("mounts every document in a single pane so tab switches keep OVE view state", () => {
    const layout = withDocument("doc-a");
    const mounts = paneMounts(layout, ["doc-a", "doc-b"]);
    expect(mounts.get("primary")?.map((mount) => mount.documentId)).toEqual(["doc-a", "doc-b"]);
    expect(mounts.get("primary")?.map((mount) => mount.visible)).toEqual([true, false]);
  });

  it("mounts a distinct document once, in the pane that shows it", () => {
    const layout = splitWith(["doc-a", "doc-b"]);
    const mounts = paneMounts(layout, ["doc-a", "doc-b"]);
    expect(mounts.get("primary")?.map((mount) => mount.documentId)).toEqual(["doc-a"]);
    expect(mounts.get("secondary")?.map((mount) => mount.documentId)).toEqual(["doc-b"]);
    expect(mounts.get("secondary")?.[0]?.variant).toBe("primary");
  });

  it("never mounts a document the workspace no longer has open", () => {
    const layout = splitWith(["doc-a", "doc-b"]);
    const mounts = paneMounts(layout, ["doc-a"]);
    expect(mounts.get("primary")?.map((mount) => mount.documentId)).toEqual(["doc-a"]);
    expect(mounts.get("secondary")).toEqual([]);
  });

  it("mounts a duplicated document in both panes with distinct variants", () => {
    const layout = splitWith(["doc-a"]);
    const mounts = paneMounts(layout, ["doc-a"]);
    expect(mounts.get("primary")?.[0]).toMatchObject({
      documentId: "doc-a",
      variant: "primary",
      visible: true,
    });
    expect(mounts.get("secondary")?.[0]).toMatchObject({
      documentId: "doc-a",
      variant: "secondary",
      visible: true,
    });
  });

  it("sets a pane document explicitly without touching the other pane", () => {
    const layout = setPaneDocument(splitWith(["doc-a", "doc-b"]), "secondary", "doc-a");
    expect(layout.panes[0]?.documentId).toBe("doc-a");
    expect(layout.panes[1]?.documentId).toBe("doc-a");
  });

  it("recognises only the documented split shortcut", () => {
    expect(isSplitShortcut("/", true, false, false)).toBe(true);
    expect(isSplitShortcut("/", false, true, false)).toBe(true);
    expect(isSplitShortcut("/", true, false, true)).toBe(false);
    expect(isSplitShortcut("?", true, false, false)).toBe(false);
    expect(isSplitShortcut("/", false, false, false)).toBe(false);
  });
});
