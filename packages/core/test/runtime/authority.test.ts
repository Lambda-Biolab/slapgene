import { describe, expect, it } from "vitest";

import {
  computeDirtyState,
  parseTransactionResult,
  validateHistoryGraph,
  type DocumentAuthority,
  type DocumentOperation,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type SavePoint,
} from "../../src/index.js";
import { at, expectValid } from "../helpers.js";
import {
  commandFor,
  contentText,
  createAuthority,
  expectAccepted,
  expectRejected,
  feature,
  fixtureDocument,
  fixtureHistory,
  makeDocument,
  sameContent,
  seed,
  translation,
} from "./helpers.js";

function current(authority: DocumentAuthority, documentId: string): MoleculeDocument {
  const document = authority.getDocument(documentId);
  if (document === null) {
    throw new Error(`Document ${documentId} is missing`);
  }
  return document;
}

function requireHistory(authority: DocumentAuthority, documentId: string): HistoryGraph {
  const history = authority.getHistory(documentId);
  if (history === null) {
    throw new Error(`History ${documentId} is missing`);
  }
  return history;
}

function requireEvent(history: HistoryGraph, eventId: string | null): HistoryEvent {
  const event = history.events.find((entry) => entry.id === eventId);
  if (event === undefined) {
    throw new Error(`History event ${String(eventId)} is missing`);
  }
  return event;
}

type AvailableSnapshotState = Extract<
  HistoryState,
  { readonly kind: "snapshot"; readonly availability: "available" }
>;

function requireAvailableSnapshotState(
  history: HistoryGraph,
  stateId: string,
): AvailableSnapshotState {
  const state = history.states.find((entry) => entry.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`Available snapshot state ${stateId} is missing`);
  }
  return state;
}

function command(
  document: MoleculeDocument,
  operation: Record<string, unknown>,
  overrides: Parameters<typeof commandFor>[2] = {},
): Record<string, unknown> {
  return commandFor(document, operation as unknown as DocumentOperation, overrides);
}

function primer(id: string, sequence = "ACGT"): Record<string, unknown> {
  return {
    id,
    name: id,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function caret(position: number): { kind: "caret"; start: number; end: number } {
  return { kind: "caret", start: position, end: position };
}

function range(start: number, end: number): { kind: "range"; start: number; end: number } {
  return { kind: "range", start, end };
}

let customIdCounter = 0;

function idCounter(): number {
  customIdCounter += 1;
  return customIdCounter;
}

describe("authority: atomic mutations", () => {
  it("commits one canonical snapshot, revision and validating history event", () => {
    const document = fixtureDocument("annotated-linear.document.json");
    const authority = createAuthority([seed(document)]);
    const result = expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(document.residues.length), residues: "GG" },
          { transactionId: "tx-insert" },
        ),
      ),
    );

    expect(result.baseRevision).toBe(5);
    expect(result.revision).toBe(6);
    expect(result.scope).toBe("mutation");
    expect(result.historyEventId).not.toBeNull();
    expect(result.document.residues.endsWith("GG")).toBe(true);
    expect(result.document.documentId).toBe("doc-annotated-linear");
    expect(authority.getDocument(document.documentId)).toEqual(result.document);

    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected history");
    }
    expect(history.events).toHaveLength(2);
    expect(validateHistoryGraph(history)).toEqual([]);
    expect(history.currentEventId).toBe(result.historyEventId);
    const event = at(history.events, 1);
    expect(event.parents).toEqual([at(history.events, 0).id]);
    expect(event.revision).toBe(6);
    expect(event.outputStateIds).toHaveLength(1);
    const outputState = requireAvailableSnapshotState(history, at(event.outputStateIds, 0));
    expect(outputState.document).toEqual(result.document);
    expect(authority.canUndo(document.documentId)).toBe(true);

    const text = JSON.stringify(result);
    const reparsed = expectValid(parseTransactionResult(JSON.parse(text) as unknown));
    expect(reparsed).toEqual(result);
    expect(JSON.stringify(reparsed)).toBe(text);
  });

  it("routes query and selection through the same result envelope without biology changes", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const rootHistory = authority.getHistory(document.documentId);

    const selected = expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "set-selection", spans: [range(0, 2)] },
          { surfaceId: "surface-a", transactionId: "tx-select" },
        ),
      ),
    );
    expect(selected.scope).toBe("selection");
    expect(selected.revision).toBe(0);
    expect(selected.historyEventId).toBeNull();
    expect(authority.getSelection(document.documentId, "surface-a").spans).toEqual([range(0, 2)]);

    const caretResult = expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "set-caret", position: 3 },
          { surfaceId: "surface-b", transactionId: "tx-caret" },
        ),
      ),
    );
    expect(caretResult.historyEventId).toBeNull();
    expect(authority.getSelection(document.documentId, "surface-a")).toEqual({
      documentId: document.documentId,
      surfaceId: "surface-a",
      spans: [range(0, 2)],
      caret: null,
    });
    expect(authority.getSelection(document.documentId, "surface-b")).toEqual({
      documentId: document.documentId,
      surfaceId: "surface-b",
      spans: [],
      caret: 3,
    });

    const queried = expectAccepted(
      authority.execute(command(document, { kind: "get-document" }, { transactionId: "tx-query" })),
    );
    expect(queried.revision).toBe(0);
    expect(queried.historyEventId).toBeNull();
    expect(queried.document).toEqual(document);
    expect(authority.getHistory(document.documentId)).toEqual(rootHistory);
    expect(authority.canUndo(document.documentId)).toBe(false);
  });

  it("rejects stale commands with the current state and does not consume their transaction ID", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const before = contentText(current(authority, document.documentId));

    const stale = expectRejected(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(4), residues: "A" },
          { transactionId: "tx-retry", baseRevision: 99 },
        ),
      ),
      "stale",
      "authority.stale",
    );
    expect(stale.currentRevision).toBe(0);
    expect(stale.currentDocument).toEqual(document);
    expect(contentText(current(authority, document.documentId))).toBe(before);
    expect(authority.getHistory(document.documentId)?.events).toHaveLength(1);
    expect(authority.canUndo(document.documentId)).toBe(false);

    const retried = expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(4), residues: "A" },
          { transactionId: "tx-retry" },
        ),
      ),
    );
    expect(retried.revision).toBe(1);
  });

  it("rejects a replayed transaction ID without touching state or history", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const operation = { kind: "insert", at: caret(4), residues: "A" };
    expectAccepted(authority.execute(command(document, operation, { transactionId: "tx-once" })));
    const committed = current(authority, document.documentId);
    const history = authority.getHistory(document.documentId);

    expectRejected(
      authority.execute(command(document, operation, { transactionId: "tx-once" })),
      "forbidden",
      "authority.replayed-transaction",
    );
    expect(current(authority, document.documentId)).toBe(committed);
    expect(authority.getHistory(document.documentId)).toBe(history);
  });

  it("rejects invalid mutations, unknown documents and forbidden protein reverse complements without effects", () => {
    const document = makeDocument({
      residues: "ACGT",
      features: [feature("keep", 0, 2)],
    });
    const authority = createAuthority([seed(document)]);
    const before = contentText(current(authority, document.documentId));
    const history = authority.getHistory(document.documentId);

    expectRejected(
      authority.execute(
        command(document, {
          kind: "update-feature",
          featureId: "missing",
          feature: feature("missing", 0, 1),
        }),
      ),
      "invalid",
      "command.feature-not-found",
    );
    expectRejected(
      authority.execute(command(document, { kind: "insert", at: caret(9), residues: "A" })),
      "invalid",
      "span.caret-out-of-bounds",
    );
    expectRejected(
      authority.execute(
        command(makeDocument({ documentId: "doc-other" }), { kind: "get-document" }),
      ),
      "forbidden",
      "authority.unknown-document",
    );

    const protein = makeDocument({
      molecule: "protein",
      strandedness: "single",
      residues: "ACD",
    });
    const proteinAuthority = createAuthority([seed(protein)]);
    expectRejected(
      proteinAuthority.execute(
        command(protein, { kind: "reverse-complement", target: { kind: "whole" } }),
      ),
      "invalid",
      "command.reverse-complement-protein",
    );

    expect(contentText(current(authority, document.documentId))).toBe(before);
    expect(authority.getHistory(document.documentId)).toBe(history);
    expect(authority.canUndo(document.documentId)).toBe(false);
  });

  it("rolls a compound back atomically when any later edit is invalid", () => {
    const document = makeDocument({
      residues: "ACGT",
      features: [feature("keep", 0, 2)],
    });
    const authority = createAuthority([seed(document)]);
    const before = contentText(current(authority, document.documentId));
    const history = authority.getHistory(document.documentId);

    expectRejected(
      authority.execute(
        command(document, {
          kind: "compound",
          edits: [
            { kind: "insert", at: caret(4), residues: "GG" },
            { kind: "add-feature", feature: feature("keep", 0, 2) },
          ],
        }),
      ),
      "invalid",
      "command.feature-id-exists",
    );
    expect(contentText(current(authority, document.documentId))).toBe(before);
    expect(authority.getHistory(document.documentId)).toBe(history);
    expect(authority.canUndo(document.documentId)).toBe(false);

    const circular = makeDocument({ residues: "ACGT", topology: "circular" });
    const circularAuthority = createAuthority([seed(circular)]);
    expectRejected(
      circularAuthority.execute(
        command(circular, {
          kind: "compound",
          edits: [{ kind: "delete", span: range(0, 4) }],
        }),
      ),
      "invalid",
      "document.empty-circular",
    );
    expect(circularAuthority.getDocument(circular.documentId)).toEqual(circular);
  });

  it("applies a valid compound in order in one revision and one history event", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const result = expectAccepted(
      authority.execute(
        command(document, {
          kind: "compound",
          edits: [
            { kind: "insert", at: caret(4), residues: "AA" },
            { kind: "add-feature", feature: feature("new", 0, 2) },
            {
              kind: "set-methylation",
              flags: { dam: true, dcm: false, ecoki: false },
            },
            { kind: "add-primer", primer: primer("primer-1") },
          ],
        }),
      ),
    );

    expect(result.revision).toBe(1);
    expect(result.baseRevision).toBe(0);
    expect(result.document.residues).toBe("ACGTAA");
    expect(result.document.features.map((item) => item.id)).toEqual(["new"]);
    expect(result.document.primers.map((item) => item.id)).toEqual(["primer-1"]);
    expect(result.document.methylation).toEqual({
      dam: true,
      dcm: false,
      ecoki: false,
    });
    expect(authority.getHistory(document.documentId)?.events).toHaveLength(2);
  });

  it("preserves annotation order, stable IDs and ordered qualifiers across add/update/remove", () => {
    const document = makeDocument({
      residues: "A".repeat(20),
      features: [
        feature("f1", 0, 2, {
          qualifiers: [
            { key: "note", value: "a" },
            { key: "note", value: "b" },
          ],
        }),
        feature("f2", 2, 4),
        feature("f3", 4, 6),
      ],
    });
    const authority = createAuthority([seed(document)]);
    const result = expectAccepted(
      authority.execute(
        command(document, {
          kind: "compound",
          edits: [
            {
              kind: "add-feature",
              feature: feature("f4", 6, 8, {
                qualifiers: [{ key: "label", value: "four" }],
              }),
            },
            {
              kind: "update-feature",
              featureId: "f2",
              feature: feature("f2", 8, 10, {
                name: "updated",
                qualifiers: [{ key: "note", value: "new" }],
                metadata: { changed: true },
              }),
            },
            { kind: "remove-feature", featureId: "f3" },
          ],
        }),
      ),
    );

    expect(result.document.features.map((item) => item.id)).toEqual(["f1", "f2", "f4"]);
    expect(at(result.document.features, 0).qualifiers).toEqual([
      { key: "note", value: "a" },
      { key: "note", value: "b" },
    ]);
    expect(at(result.document.features, 1)).toEqual(
      feature("f2", 8, 10, {
        name: "updated",
        qualifiers: [{ key: "note", value: "new" }],
        metadata: { changed: true },
      }),
    );
  });

  it("removes several features in one compound while keeping the surviving stable IDs and order", () => {
    const document = makeDocument({
      residues: "A".repeat(20),
      features: [
        feature("f1", 0, 2),
        feature("f2", 2, 4),
        feature("f3", 4, 6),
        feature("f4", 6, 8),
      ],
    });
    const authority = createAuthority([seed(document)]);
    const result = expectAccepted(
      authority.execute(
        command(document, {
          kind: "compound",
          edits: [
            { kind: "remove-feature", featureId: "f2" },
            { kind: "remove-feature", featureId: "f4" },
          ],
        }),
      ),
    );
    expect(result.document.features.map((item) => item.id)).toEqual(["f1", "f3"]);
    expect(result.document.features.map((item) => item.name)).toEqual(["f1", "f3"]);
  });

  it("adds, updates and removes primers as complete canonical values", () => {
    const document = makeDocument({ residues: "A".repeat(10) });
    const authority = createAuthority([seed(document)]);

    expectAccepted(
      authority.execute(command(document, { kind: "add-primer", primer: primer("p1") })),
    );
    const afterAdd = current(authority, document.documentId);
    const updated = {
      ...primer("p1", "TGCA"),
      notes: "updated notes",
      color: "#123456",
      phosphorylated5Prime: true,
      dateAdded: "2026-01-02T00:00:00Z",
    };
    expectAccepted(
      authority.execute(
        command(afterAdd, {
          kind: "update-primer",
          primerId: "p1",
          primer: updated,
        }),
      ),
    );
    const afterUpdate = current(authority, document.documentId);
    expect(at(afterUpdate.primers, 0)).toEqual(updated);

    expectAccepted(
      authority.execute(command(afterUpdate, { kind: "remove-primer", primerId: "p1" })),
    );
    expect(current(authority, document.documentId).primers).toEqual([]);
  });

  it("restores topology, methylation, metadata and provenance through undo", () => {
    const document = fixtureDocument("annotated-linear.document.json");
    const authority = createAuthority([seed(document)]);
    const result = expectAccepted(
      authority.execute(
        command(document, {
          kind: "compound",
          edits: [
            { kind: "set-topology", topology: "circular", origin: 0 },
            {
              kind: "set-methylation",
              flags: { dam: false, dcm: true, ecoki: true },
            },
            { kind: "add-feature", feature: feature("extra", 0, 10) },
          ],
        }),
      ),
    );
    expect(result.document.topology).toBe("circular");
    expect(result.document.methylation).toEqual({
      dam: false,
      dcm: true,
      ecoki: true,
    });
    expect(result.diagnostics).toEqual([]);

    const undone = expectAccepted(authority.undo(document.documentId));
    expect(undone.revision).toBe(7);
    expect(sameContent(undone.document, document)).toBe(true);
    expect(undone.document.topology).toBe("linear");
    expect(undone.document.metadata).toEqual(document.metadata);
    expect(undone.document.provenance).toEqual(document.provenance);
  });

  it("rejects nonzero circular origin atomically and keeps origin zero and linear null supported", () => {
    const document = makeDocument({
      residues: "ACGT",
      features: [feature("keep", 0, 2)],
    });
    const authority = createAuthority([seed(document)]);
    const before = contentText(current(authority, document.documentId));
    const history = authority.getHistory(document.documentId);

    expectRejected(
      authority.execute(
        command(document, {
          kind: "set-topology",
          topology: "circular",
          origin: 2,
        }),
      ),
      "forbidden",
      "authority.origin-unsupported",
    );
    expectRejected(
      authority.execute(
        command(document, {
          kind: "compound",
          edits: [
            { kind: "insert", at: caret(4), residues: "A" },
            { kind: "set-topology", topology: "circular", origin: 2 },
          ],
        }),
      ),
      "forbidden",
      "authority.origin-unsupported",
    );
    expect(contentText(current(authority, document.documentId))).toBe(before);
    expect(authority.getHistory(document.documentId)).toBe(history);
    expect(authority.canUndo(document.documentId)).toBe(false);

    const circular = expectAccepted(
      authority.execute(
        command(document, {
          kind: "set-topology",
          topology: "circular",
          origin: 0,
        }),
      ),
    );
    expect(circular.document.topology).toBe("circular");
    expect(circular.diagnostics).toEqual([]);

    const linear = expectAccepted(
      authority.execute(
        command(circular.document, {
          kind: "set-topology",
          topology: "linear",
          origin: null,
        }),
      ),
    );
    expect(linear.document.topology).toBe("linear");
    expect(linear.diagnostics).toEqual([]);
  });

  it("supports repeated sequence insertion at an explicit caret anchor", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const first = expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(2), residues: "A" },
          { transactionId: "tx-repeat-1" },
        ),
      ),
    );
    expect(first.document.residues).toBe("ACAGT");

    const second = expectAccepted(
      authority.execute(
        command(
          first.document,
          { kind: "insert", at: caret(2), residues: "A" },
          { transactionId: "tx-repeat-2" },
        ),
      ),
    );
    expect(second.document.residues).toBe("ACAAGT");
    expect(second.document.editMarkers).toEqual([
      { kind: "insertion", span: range(3, 4) },
      { kind: "insertion", span: range(2, 3) },
    ]);
  });
});

describe("authority: undo, redo and History", () => {
  it("restores complete biological state and branches from the current event after a new edit", () => {
    const document = makeDocument({
      residues: "ACGT",
      features: [feature("f1", 0, 2)],
      metadata: { keep: true },
    });
    const authority = createAuthority([seed(document)]);

    const edit1 = expectAccepted(
      authority.execute(command(document, { kind: "insert", at: caret(4), residues: "GG" })),
    );
    const edit2 = expectAccepted(
      authority.execute(
        command(edit1.document, {
          kind: "add-feature",
          feature: feature("f2", 0, 3),
        }),
      ),
    );
    const edit3 = expectAccepted(
      authority.execute(
        command(edit2.document, {
          kind: "set-methylation",
          flags: { dam: true, dcm: true, ecoki: false },
        }),
      ),
    );

    const undo1 = expectAccepted(authority.undo(document.documentId));
    expect(sameContent(undo1.document, edit2.document)).toBe(true);
    expect(authority.canRedo(document.documentId)).toBe(true);

    const undo2 = expectAccepted(authority.undo(document.documentId));
    expect(sameContent(undo2.document, edit1.document)).toBe(true);
    const undo3 = expectAccepted(authority.undo(document.documentId));
    expect(sameContent(undo3.document, document)).toBe(true);
    expectRejected(authority.undo(document.documentId), "forbidden", "authority.undo-empty");

    expect(
      sameContent(expectAccepted(authority.redo(document.documentId)).document, edit1.document),
    ).toBe(true);
    expect(
      sameContent(expectAccepted(authority.redo(document.documentId)).document, edit2.document),
    ).toBe(true);
    expect(
      sameContent(expectAccepted(authority.redo(document.documentId)).document, edit3.document),
    ).toBe(true);
    expectRejected(authority.redo(document.documentId), "forbidden", "authority.redo-empty");

    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected history");
    }
    expect(validateHistoryGraph(history)).toEqual([]);
    expect(history.events).toHaveLength(10);

    // An invalid command between undo and a new edit must not disturb stacks.
    const undoBeforeBranch = expectAccepted(authority.undo(document.documentId));
    expectRejected(
      authority.execute(
        command(undoBeforeBranch.document, {
          kind: "remove-feature",
          featureId: "missing",
        }),
      ),
      "invalid",
    );
    expect(authority.canRedo(document.documentId)).toBe(true);

    const branch = expectAccepted(
      authority.execute(
        command(undoBeforeBranch.document, {
          kind: "add-primer",
          primer: primer("branch-primer"),
        }),
      ),
    );
    expect(authority.canRedo(document.documentId)).toBe(false);
    const branchedHistory = authority.getHistory(document.documentId);
    if (branchedHistory === null) {
      throw new Error("Expected history");
    }
    expect(validateHistoryGraph(branchedHistory)).toEqual([]);
    expect(branchedHistory.currentEventId).toBe(branch.historyEventId);
    const branchEvent = at(
      branchedHistory.events,
      branchedHistory.events.findIndex((event) => event.id === branch.historyEventId),
    );
    expect(branchEvent.parents).toEqual([undoBeforeBranch.historyEventId]);
    expect(branchedHistory.events.some((event) => event.id === edit3.historyEventId)).toBe(true);
  });

  it("preserves other History branches while committing and undoing on the current branch", () => {
    const document = fixtureDocument("annotated-linear.document.json");
    const history = fixtureHistory("history-graph.json");
    const authority = createAuthority([{ document, history }]);

    const initial = authority.getHistory(document.documentId);
    if (initial === null) {
      throw new Error("Expected seeded history");
    }
    expect(initial.branches.map((branch) => branch.id)).toEqual(["branch-main", "branch-alt"]);

    const edit = expectAccepted(
      authority.execute(
        command(document, {
          kind: "insert",
          at: caret(document.residues.length),
          residues: "GG",
        }),
      ),
    );
    const afterEdit = authority.getHistory(document.documentId);
    if (afterEdit === null) {
      throw new Error("Expected history");
    }
    expect(afterEdit.currentBranchId).toBe("branch-main");
    expect(at(afterEdit.branches, 0).headEventId).toBe(edit.historyEventId);
    expect(at(afterEdit.branches, 1)).toEqual(at(initial.branches, 1));
    expect(afterEdit.events.some((event) => event.id === "hist-alt-insert")).toBe(true);
    expect(validateHistoryGraph(afterEdit)).toEqual([]);

    const undone = expectAccepted(authority.undo(document.documentId));
    const afterUndo = authority.getHistory(document.documentId);
    if (afterUndo === null) {
      throw new Error("Expected history");
    }
    expect(at(afterUndo.branches, 0).headEventId).toBe(undone.historyEventId);
    expect(at(afterUndo.branches, 1)).toEqual(at(initial.branches, 1));
    expect(afterUndo.events.some((event) => event.id === "hist-alt-insert")).toBe(true);
    expect(validateHistoryGraph(afterUndo)).toEqual([]);
  });

  it("preserves unrelated document and surface state while undoing one document", () => {
    const linear = fixtureDocument("annotated-linear.document.json");
    const circular = fixtureDocument("annotated-circular.document.json");
    const authority = createAuthority([seed(linear), seed(circular)]);

    expectAccepted(
      authority.execute(
        command(
          linear,
          { kind: "set-selection", spans: [range(0, 2)] },
          { surfaceId: "surface-a" },
        ),
      ),
    );
    const circularEdit = expectAccepted(
      authority.execute(
        command(circular, {
          kind: "insert",
          at: caret(circular.residues.length),
          residues: "A",
        }),
      ),
    );
    expectAccepted(
      authority.execute(
        command(linear, { kind: "set-caret", position: 4 }, { surfaceId: "surface-b" }),
      ),
    );
    expectAccepted(
      authority.execute(
        command(linear, {
          kind: "insert",
          at: caret(linear.residues.length),
          residues: "GG",
        }),
      ),
    );
    const linearUndo = expectAccepted(authority.undo(linear.documentId));

    expect(sameContent(current(authority, linear.documentId), linear)).toBe(true);
    expect(sameContent(current(authority, circular.documentId), circularEdit.document)).toBe(true);
    expect(authority.getSelection(linear.documentId, "surface-a")).toEqual({
      documentId: linear.documentId,
      surfaceId: "surface-a",
      spans: [range(0, 2)],
      caret: null,
    });
    expect(authority.getSelection(linear.documentId, "surface-b")).toEqual({
      documentId: linear.documentId,
      surfaceId: "surface-b",
      spans: [],
      caret: 4,
    });
    expect(authority.getSelection(circular.documentId, "surface-a").spans).toEqual([]);

    const linearHistory = authority.getHistory(linear.documentId);
    const circularHistory = authority.getHistory(circular.documentId);
    if (linearHistory === null || circularHistory === null) {
      throw new Error("Expected histories");
    }
    expect(linearHistory.events).toHaveLength(3);
    expect(circularHistory.events).toHaveLength(2);
    expect(linearHistory.currentEventId).toBe(linearUndo.historyEventId);
    expect(circularHistory.currentEventId).toBe(circularEdit.historyEventId);
  });

  it("restores primers, translations, circular wrap, methylation and markers as one state", () => {
    const document = fixtureDocument("annotated-circular.document.json");
    const authority = createAuthority([seed(document)]);
    const edited = expectAccepted(
      authority.execute(
        command(document, {
          kind: "compound",
          edits: [
            {
              kind: "insert",
              at: caret(document.residues.length),
              residues: "GG",
            },
            {
              kind: "add-feature",
              feature: feature("extra", 0, 5, {
                qualifiers: [{ key: "label", value: "extra" }],
              }),
            },
            {
              kind: "update-primer",
              primerId: "primer-fwd",
              primer: {
                ...at(document.primers, 0),
                notes: "edited",
                phosphorylated5Prime: false,
              },
            },
            {
              kind: "set-methylation",
              flags: { dam: false, dcm: false, ecoki: true },
            },
          ],
        }),
      ),
    );

    expect(edited.document.editMarkers).toHaveLength(1);
    expect(edited.document.topology).toBe("circular");
    expect(at(edited.document.features, 1).location.kind).toBe("circular-wrap");

    const undone = expectAccepted(authority.undo(document.documentId));
    expect(sameContent(undone.document, document)).toBe(true);
    expect(undone.document.editMarkers).toEqual([]);
    expect(undone.document.primers).toEqual(document.primers);
    expect(undone.document.translations).toEqual(document.translations);
    expect(undone.document.methylation).toEqual(document.methylation);

    const redone = expectAccepted(authority.redo(document.documentId));
    expect(sameContent(redone.document, edited.document)).toBe(true);
  });

  it("documents the revision-only savepoint rule after undo", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const edit1 = expectAccepted(
      authority.execute(command(document, { kind: "insert", at: caret(4), residues: "A" })),
    );
    const savePoint: SavePoint = {
      documentId: document.documentId,
      revision: edit1.document.revision,
      historyFingerprint: "a".repeat(64),
      savedAt: "2026-02-01T00:00:00Z",
      formatId: "json",
    };
    expectAccepted(
      authority.execute(command(edit1.document, { kind: "insert", at: caret(5), residues: "C" })),
    );
    const undone = expectAccepted(authority.undo(document.documentId));

    expect(sameContent(undone.document, edit1.document)).toBe(true);
    const dirty = computeDirtyState(undone.document, savePoint, savePoint.historyFingerprint);
    expect(dirty.dirty).toBe(true);
    expect(dirty.reason).toBe("revision-changed");
    expect(dirty.revision).toBeGreaterThan(savePoint.revision);
  });

  it("publishes immutable documents and history graphs", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const committed = current(authority, document.documentId);
    const history = authority.getHistory(document.documentId);

    expect(Object.isFrozen(committed)).toBe(true);
    expect(Object.isFrozen(committed.features)).toBe(true);
    expect(history).not.toBeNull();
    if (history !== null) {
      expect(Object.isFrozen(history)).toBe(true);
    }
    expect(Reflect.set(committed, "residues", "TTTT")).toBe(false);
    expect(committed.residues).toBe("ACGT");
  });

  it("records explicit root, mutation and undo/redo events with stable source identity", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const initial = requireHistory(authority, document.documentId);
    const rootEvent = at(initial.events, 0);
    expect(rootEvent.operation.execution).toEqual({ kind: "root" });
    expect(rootEvent.inputs).toEqual([]);
    expect(rootEvent.outputStateIds).toHaveLength(1);
    const rootStateId = at(rootEvent.outputStateIds, 0);
    const rootState = requireAvailableSnapshotState(initial, rootStateId);
    const operation = { kind: "insert" as const, at: caret(4), residues: "GG" };

    const edited = expectAccepted(
      authority.execute(command(document, operation, { transactionId: "tx-identity" })),
    );
    const afterEdit = requireHistory(authority, document.documentId);
    const mutationEvent = requireEvent(afterEdit, edited.historyEventId);
    expect(mutationEvent.operation.execution).toEqual({ kind: "mutation", operation });
    expect(mutationEvent.operation.operationId).not.toBe(rootEvent.operation.operationId);
    expect(mutationEvent.inputs).toHaveLength(1);
    const input = at(mutationEvent.inputs, 0);
    expect(input.stateId).toBe(rootStateId);
    expect(input.sourceId).toBe(rootState.sourceId);
    expect(input.revision).toBe(rootState.revision);
    expect(input.contribution).toBeNull();
    expect(input.occurrenceId).toBeTruthy();
    const outputStateId = at(mutationEvent.outputStateIds, 0);
    const outputState = requireAvailableSnapshotState(afterEdit, outputStateId);
    expect(outputState.stateId).not.toBe(rootStateId);
    expect(outputState.sourceId).toBe(rootState.sourceId);
    expect(outputState.revision).toBe(edited.revision);
    expect(outputState.document).toEqual(edited.document);

    const undone = expectAccepted(authority.undo(document.documentId));
    const afterUndo = requireHistory(authority, document.documentId);
    const undoEvent = requireEvent(afterUndo, undone.historyEventId);
    expect(undoEvent.operation.label).toBe("Undo");
    expect(undoEvent.operation.execution).toEqual({ kind: "unavailable", reason: null });
    expect(undoEvent.inputs).toHaveLength(1);
    expect(at(undoEvent.inputs, 0).stateId).toBe(outputStateId);
    expect(at(undoEvent.inputs, 0).sourceId).toBe(rootState.sourceId);
    expect(at(undoEvent.inputs, 0).revision).toBe(edited.revision);
    expect(undoEvent.revision).toBe(edited.revision + 1);
    expect(undone.revision).toBe(edited.revision + 1);
    const undoOutputId = at(undoEvent.outputStateIds, 0);
    const undoOutput = requireAvailableSnapshotState(afterUndo, undoOutputId);
    expect(undoOutput.sourceId).toBe(rootState.sourceId);
    expect(undoOutput.document).toEqual(undone.document);
    expect(afterUndo.events.some((event) => event.id === edited.historyEventId)).toBe(true);

    const redone = expectAccepted(authority.redo(document.documentId));
    const afterRedo = requireHistory(authority, document.documentId);
    const redoEvent = requireEvent(afterRedo, redone.historyEventId);
    expect(redoEvent.operation.label).toBe("Redo");
    expect(redoEvent.operation.execution).toEqual({ kind: "unavailable", reason: null });
    expect(redoEvent.revision).toBe(undone.revision + 1);
    expect(redone.revision).toBe(undone.revision + 1);
    expect(at(redoEvent.inputs, 0).stateId).toBe(undoOutputId);
    expect(at(redoEvent.inputs, 0).sourceId).toBe(rootState.sourceId);
    const redoOutputId = at(redoEvent.outputStateIds, 0);
    const redoOutput = requireAvailableSnapshotState(afterRedo, redoOutputId);
    expect(redoOutput.sourceId).toBe(rootState.sourceId);
    expect(redoOutput.document).toEqual(redone.document);
    expect(rootEvent.revision).toBeLessThan(mutationEvent.revision);
    expect(mutationEvent.revision).toBeLessThan(undoEvent.revision);
    expect(undoEvent.revision).toBeLessThan(redoEvent.revision);
    expect(validateHistoryGraph(afterRedo)).toEqual([]);
  });

  it("leaves document, history, stacks and applied transactions unchanged on validation failure", () => {
    const document = makeDocument({ residues: "ACGT" });
    let invalidClock = false;
    const authority = createAuthority([seed(document)], {
      now: () => (invalidClock ? "not-a-timestamp" : "2026-02-01T00:00:00Z"),
    });
    const first = expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(4), residues: "A" },
          { transactionId: "tx-one" },
        ),
      ),
    );
    const beforeDocument = current(authority, document.documentId);
    const beforeHistory = authority.getHistory(document.documentId);
    const beforeCheckpoint = authority.toCheckpoint();
    expect(authority.canUndo(document.documentId)).toBe(true);
    expect(authority.canRedo(document.documentId)).toBe(false);

    invalidClock = true;
    expectRejected(
      authority.execute(
        command(
          first.document,
          { kind: "insert", at: caret(5), residues: "C" },
          { transactionId: "tx-bad-clock" },
        ),
      ),
      "invalid",
    );
    expect(current(authority, document.documentId)).toEqual(beforeDocument);
    expect(authority.getHistory(document.documentId)).toEqual(beforeHistory);
    expect(authority.canUndo(document.documentId)).toBe(true);
    expect(authority.canRedo(document.documentId)).toBe(false);
    expect(authority.toCheckpoint().appliedTransactionIds).toEqual(
      beforeCheckpoint.appliedTransactionIds,
    );
  });

  it("leaves document, history, stacks and applied transactions unchanged on append failure", () => {
    const document = makeDocument({ residues: "ACGT" });
    let fixedId: string | null = null;
    const authority = createAuthority([seed(document)], {
      idFactory: (prefix: string) => fixedId ?? `${prefix}-${String(idCounter())}`,
    });
    const first = expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(4), residues: "A" },
          { transactionId: "tx-one" },
        ),
      ),
    );
    const beforeDocument = current(authority, document.documentId);
    const beforeHistory = authority.getHistory(document.documentId);
    if (beforeHistory === null) throw new Error("Expected history");
    fixedId = at(beforeHistory.events, 0).id;
    const beforeCheckpoint = authority.toCheckpoint();

    expectRejected(
      authority.execute(
        command(
          first.document,
          { kind: "insert", at: caret(5), residues: "C" },
          { transactionId: "tx-append-failure" },
        ),
      ),
      "forbidden",
      "authority.history-commit",
    );
    expect(current(authority, document.documentId)).toEqual(beforeDocument);
    expect(authority.getHistory(document.documentId)).toBe(beforeHistory);
    expect(authority.canUndo(document.documentId)).toBe(true);
    expect(authority.canRedo(document.documentId)).toBe(false);
    expect(authority.toCheckpoint().appliedTransactionIds).toEqual(
      beforeCheckpoint.appliedTransactionIds,
    );
    fixedId = null;
    const undone = expectAccepted(authority.undo(document.documentId));
    expect(sameContent(undone.document, document)).toBe(true);
  });

  it("exposes translation-bearing snapshots through the frozen graph validator", () => {
    const document = makeDocument({
      residues: "ACGTACGT",
      translations: [translation("t", 0, 6, { residues: "M" })],
    });
    const authority = createAuthority([seed(document)]);
    expectAccepted(
      authority.execute(command(document, { kind: "insert", at: caret(8), residues: "A" })),
    );
    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected history");
    }
    expect(validateHistoryGraph(history)).toEqual([]);
    const currentEvent = at(
      history.events,
      history.events.findIndex((event) => event.id === history.currentEventId),
    );
    const output = requireAvailableSnapshotState(history, at(currentEvent.outputStateIds, 0));
    expect(output.document.translations).toHaveLength(1);
  });
});
