import { describe, expect, it } from "vitest";

import {
  DEFAULT_HISTORY_DISPLAY_MODE,
  INITIAL_LAYOUT,
  closePane,
  paneFor,
  reconcileLayout,
  setPaneHistoryMode,
  splitPane,
  type WorkspaceLayout,
} from "../../src/renderer/src/layout";

function split(): WorkspaceLayout {
  const layout = reconcileLayout(INITIAL_LAYOUT, ["doc-a", "doc-b"], "doc-a");
  return splitPane(layout, "side-by-side", ["doc-a", "doc-b"]);
}

describe("per-pane History display mode", () => {
  it("starts in table mode so existing History tables keep rendering", () => {
    expect(DEFAULT_HISTORY_DISPLAY_MODE).toBe("table");
    expect(paneFor(INITIAL_LAYOUT, "primary")?.historyMode).toBe("table");
  });

  it("changes one pane without touching the other", () => {
    const layout = setPaneHistoryMode(split(), "secondary", "graph");
    expect(paneFor(layout, "primary")?.historyMode).toBe("table");
    expect(paneFor(layout, "secondary")?.historyMode).toBe("graph");
  });

  it("is a no-op when the pane already has the requested mode", () => {
    const layout = split();
    expect(setPaneHistoryMode(layout, "primary", "table")).toBe(layout);
    expect(
      paneFor(setPaneHistoryMode(layout, "secondary", "graph"), "secondary")?.historyMode,
    ).toBe("graph");
  });

  it("starts a new split at the table default and keeps the surviving pane's mode when panes close", () => {
    const graph = setPaneHistoryMode(INITIAL_LAYOUT, "primary", "graph");
    const layout = splitPane(reconcileLayout(graph, ["doc-a", "doc-b"], "doc-a"), "side-by-side", [
      "doc-a",
      "doc-b",
    ]);
    expect(paneFor(layout, "primary")?.historyMode).toBe("graph");
    expect(paneFor(layout, "secondary")?.historyMode).toBe("table");

    // Closing the graph pane keeps the table mode that belongs to the survivor.
    expect(paneFor(closePane(layout, "primary"), "primary")?.historyMode).toBe("table");
    // Closing the table pane keeps the graph mode that belongs to the survivor.
    expect(paneFor(closePane(layout, "secondary"), "primary")?.historyMode).toBe("graph");
  });
});
