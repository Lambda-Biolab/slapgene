import {
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  parseHistoryGraph,
  type HistoryGraph,
  type StableId,
  type Timestamp,
} from "@slapgene/core";
import { historyFingerprint as formatsHistoryFingerprint } from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import { historyFingerprint } from "../../src/shared/history-fingerprint";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;

function historyClock(author: string) {
  let counter = 0;
  return {
    now: () => NOW,
    nextId: (prefix: string): StableId => {
      counter += 1;
      return `${prefix}:${String(counter)}`;
    },
    author,
  };
}

function document() {
  return moleculeDocumentFromDraft({
    documentId: "doc-hv10",
    name: "pUC19 质粒 🧬",
    molecule: "dna",
    topology: "circular",
    residues: "GAATTCGGATCC",
  });
}

function rootHistory(): HistoryGraph {
  return createRootHistory(document(), historyClock("OpenGene 测试"));
}

function editedHistory(): HistoryGraph {
  const initial = document();
  const clock = historyClock("OpenGene 测试");
  const root = createRootHistory(initial, clock);
  return appendSnapshotEvent(root, {
    inputDocument: initial,
    outputDocument: { ...initial, revision: 1, name: "Édité · 质粒 🧬" },
    label: "Édition α · édition",
    parameters: { ζ: ["α", "🧬"], α: { clé: "valeur", β: 2 } },
    clock: historyClock("Auteur 李"),
  });
}

describe("shared History fingerprint", () => {
  it("matches Formats for absent History", () => {
    expect(historyFingerprint(null)).toBeNull();
    expect(formatsHistoryFingerprint(null)).toBeNull();
  });

  it("matches Formats for representative validated v2 graphs including Unicode", () => {
    const graphs = [rootHistory(), editedHistory()];
    for (const history of graphs) {
      expect(parseHistoryGraph(history).ok).toBe(true);
      const digest = historyFingerprint(history);
      expect(digest).toBe(formatsHistoryFingerprint(history));
      expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    }
  });

  it("refuses invalid graphs consistently with Formats", () => {
    const valid = rootHistory();
    const invalidInputs: readonly unknown[] = [
      { ...valid, schemaVersion: 1 },
      { ...valid, currentEventId: "missing-event" },
      { ...valid, unexpected: "not part of schema v2" },
    ];
    for (const invalid of invalidInputs) {
      expect(() => historyFingerprint(invalid as HistoryGraph)).toThrow(RangeError);
      expect(() => historyFingerprint(invalid as HistoryGraph)).toThrow(
        "History fingerprint requires a validated v2 History graph",
      );
      expect(() => formatsHistoryFingerprint(invalid as HistoryGraph)).toThrow(RangeError);
      expect(() => formatsHistoryFingerprint(invalid as HistoryGraph)).toThrow(
        "History fingerprint requires a validated v2 History graph",
      );
    }
  });
});
