import type { Feature, MoleculeDocument } from "@slapgene/core";
import { parseMoleculeDocument } from "@slapgene/core";
import { reverseComplement } from "@slapgene/science";
import type { AnyAction } from "redux";
import { describe, expect, it } from "vitest";

import {
  INERT_ACTIONS,
  SUPPORTED_MUTATION_ACTIONS,
  translateOveAction,
  type TranslationContext,
  type TranslationResult,
} from "../src/command-sink.js";
import { projectDocument } from "../src/projection.js";
import circularJson from "../../core/test/fixtures/annotated-circular.document.json";
import linearJson from "../../core/test/fixtures/annotated-linear.document.json";

function documentFromJson(input: unknown): MoleculeDocument {
  const parsed = parseMoleculeDocument(input);
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return parsed.value;
}

const circular = documentFromJson(circularJson);
const linear = documentFromJson(linearJson);

let counter = 0;

function contextFor(document: MoleculeDocument, surfaceId = "surface-a"): TranslationContext {
  return {
    document,
    documentId: document.documentId,
    surfaceId,
    commandId: `command-${String(++counter)}`,
    transactionId: `transaction-${String(++counter)}`,
    nextAnnotationId: (kind) => `generated-${kind}-${String(++counter)}`,
  };
}

function translate(action: AnyAction, document: MoleculeDocument = circular): TranslationResult {
  const result = translateOveAction(action, contextFor(document));
  if (result === null) {
    throw new Error(`Action ${String(action.type)} was not translated`);
  }
  return result;
}

function asCommand(result: TranslationResult): Extract<TranslationResult, { kind: "command" }> {
  if (result.kind !== "command") {
    throw new Error(`Expected a command, received ${result.code}: ${result.message}`);
  }
  return result;
}

function asUnsupported(
  result: TranslationResult,
): Extract<TranslationResult, { kind: "unsupported" }> {
  if (result.kind !== "unsupported") {
    throw new Error(`Expected a refusal, received ${result.command.operation.kind}`);
  }
  return result;
}

const removeFirstBase = (sequence: string): string => sequence.slice(1);

describe("OVE action translation", () => {
  it("exposes the supported and inert action sets without overlap", () => {
    for (const type of SUPPORTED_MUTATION_ACTIONS) {
      expect(INERT_ACTIONS.has(type)).toBe(false);
    }
  });

  it("builds one envelope with stable document, surface and revision identity", () => {
    const result = asCommand(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: removeFirstBase(circular.residues) },
        meta: {
          openGeneMutation: {
            operation: "delete_bases",
            payload: { start: 0, end: 1 },
          },
        },
      }),
    );

    expect(result.command.scope).toBe("mutation");
    expect(result.command.schemaVersion).toBe(1);
    expect(result.command.documentId).toBe(circular.documentId);
    expect(result.command.surfaceId).toBe("surface-a");
    expect(result.command.baseRevision).toBe(circular.revision);
    expect(result.command.transactionId).not.toBe(result.command.commandId);
    expect(result.command.operation).toEqual({
      kind: "delete",
      span: { kind: "range", start: 0, end: 1 },
    });
  });

  it("translates an insert at a caret, including the end-of-molecule caret on a circle", () => {
    const atZero = asCommand(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: `GG${circular.residues}` },
        meta: {
          openGeneMutation: {
            operation: "insert_bases",
            payload: { position: 0, residues: "GG" },
          },
        },
      }),
    );
    expect(atZero.command.operation).toEqual({
      kind: "insert",
      at: { kind: "caret", start: 0, end: 0 },
      residues: "GG",
    });

    const atEnd = asCommand(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: `${circular.residues}TT` },
        meta: {
          openGeneMutation: {
            operation: "insert_bases",
            payload: { position: circular.residues.length, residues: "TT" },
          },
        },
      }),
    );
    expect(atEnd.command.operation).toEqual({
      kind: "insert",
      at: { kind: "caret", start: 240, end: 240 },
      residues: "TT",
    });
  });

  it("translates an explicit replace with half-open residue coordinates", () => {
    const replacement = "ACGT";
    const next = `${circular.residues.slice(0, 10)}${replacement}${circular.residues.slice(20)}`;
    const result = asCommand(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: next },
        meta: {
          openGeneMutation: {
            operation: "replace_bases",
            payload: { start: 10, end: 20, replacement },
          },
        },
      }),
    );
    expect(result.command.operation).toEqual({
      kind: "replace",
      span: { kind: "range", start: 10, end: 20 },
      residues: replacement,
    });
  });

  it("refuses a gesture that does not reproduce the local sequence", () => {
    const result = asUnsupported(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: removeFirstBase(circular.residues) },
        meta: {
          openGeneMutation: {
            operation: "delete_bases",
            payload: { start: 5, end: 6 },
          },
        },
      }),
    );
    expect(result.code).toBe("adapter.gesture-sequence-mismatch");
  });

  it("refuses wrapped and compound gestures by name", () => {
    const wrapped = asUnsupported(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: circular.residues },
        meta: {
          openGeneMutation: {
            operation: "delete_bases",
            payload: { start: 230, end: 10 },
            wraps: true,
          },
        },
      }),
    );
    expect(wrapped.code).toBe("adapter.wrapped-edit-unsupported");

    const compound = asUnsupported(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: circular.residues },
        meta: {
          openGeneMutation: { compound: true, reason: "partial reverse complement" },
        },
      }),
    );
    expect(compound.code).toBe("adapter.compound-gesture-unsupported");
  });

  it("refuses annotated fragments instead of applying them silently", () => {
    const result = asUnsupported(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: `GG${circular.residues}` },
        meta: {
          openGeneMutation: {
            operation: "insert_bases",
            payload: { position: 0, residues: "GG" },
            features: [{ id: "fragment-feature" }],
          },
        },
      }),
    );
    expect(result.code).toBe("adapter.fragment-annotations-unsupported");
  });

  it("routes an unannotated whole reverse complement to the core operation", () => {
    const reverse = (sequence: string): string => {
      const table: Record<string, string> = { A: "T", C: "G", G: "C", T: "A", N: "N" };
      return [...sequence]
        .reverse()
        .map((base) => table[base] ?? base)
        .join("");
    };
    const result = asCommand(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: { sequence: reverse(circular.residues) },
      }),
    );
    expect(result.command.operation).toEqual({
      kind: "reverse-complement",
      target: { kind: "whole" },
    });
  });

  it("refuses an ambiguous diff, a complement and a bare rotation", () => {
    const repeated = documentFromJson({
      ...circular,
      residues: "AAAAAA",
      features: [],
      primers: [],
      translations: [],
      editMarkers: [],
      documentId: "doc-repeated",
    });
    const ambiguous = asUnsupported(
      translate(
        {
          type: "SEQUENCE_DATA_UPDATE",
          payload: { sequence: "AAAAA" },
        },
        repeated,
      ),
    );
    expect(ambiguous.code).toBe("adapter.ambiguous-snapshot");

    const complement = asUnsupported(
      translate({
        type: "SEQUENCE_DATA_UPDATE",
        payload: {
          sequence: circular.residues
            .split("")
            .map((base) => ({ A: "T", C: "G", G: "C", T: "A" })[base] ?? base)
            .join(""),
        },
      }),
    );
    expect(complement.code).toBe("adapter.complement-unsupported");
  });

  it("maps an OVE feature payload to half-open core coordinates and preserves its ID", () => {
    const existing = circular.features[0] as Feature;
    const result = asCommand(
      translate({
        type: "UPSERT_FEATURE",
        payload: {
          id: existing.id,
          name: "renamed feature",
          type: "CDS",
          start: 10,
          end: 19,
          strand: -1,
          color: "#123456",
          notes: { gene: ["abc"], note: ["first", "second"] },
        },
      }),
    );
    if (result.command.operation.kind !== "update-feature") {
      throw new Error("Expected update-feature");
    }
    const feature = result.command.operation.feature;
    expect(result.command.operation.featureId).toBe(existing.id);
    expect(feature.location).toEqual({
      kind: "single",
      segments: [{ start: 10, end: 20 }],
    });
    expect(feature.strand).toBe("reverse");
    expect(feature.qualifiers).toEqual([
      { key: "gene", value: "abc" },
      { key: "note", value: "first" },
      { key: "note", value: "second" },
    ]);
    expect(feature.metadata).toEqual(existing.metadata);
  });

  it("adds a new feature with a generated stable ID", () => {
    const result = asCommand(
      translate({
        type: "UPSERT_FEATURE",
        payload: { name: "new feature", type: "misc_feature", start: 3, end: 8, strand: 1 },
      }),
    );
    if (result.command.operation.kind !== "add-feature") {
      throw new Error("Expected add-feature");
    }
    expect(result.command.operation.feature.id).toMatch(/^generated-feature-/u);
    expect(result.command.operation.feature.location).toEqual({
      kind: "single",
      segments: [{ start: 3, end: 9 }],
    });
  });

  it("keeps joined and circular-wrap locations explicit", () => {
    const result = asCommand(
      translate({
        type: "UPSERT_FEATURE",
        payload: {
          id: "feat-origin-spanner",
          name: "origin spanner",
          type: "misc_feature",
          start: 200,
          end: 39,
          strand: 1,
          locations: [
            { start: 200, end: 239 },
            { start: 0, end: 39 },
          ],
        },
      }),
    );
    if (result.command.operation.kind !== "update-feature") {
      throw new Error("Expected update-feature");
    }
    expect(result.command.operation.feature.location).toEqual({
      kind: "circular-wrap",
      segments: [
        { start: 200, end: 240 },
        { start: 0, end: 40 },
      ],
    });
  });

  it("refuses a joined feature whose members overlap because it cannot be projected back", () => {
    const result = asUnsupported(
      translate({
        type: "UPSERT_FEATURE",
        payload: {
          name: "overlapping join",
          type: "misc_feature",
          start: 0,
          end: 29,
          strand: 1,
          locations: [
            { start: 0, end: 19 },
            { start: 10, end: 29 },
          ],
        },
      }),
    );
    expect(result.code).toBe("ove.conversion.joined-shape");
  });

  it("maps an OVE reverse translation to a reverse core translation", () => {
    const result = asCommand(
      translate({
        type: "UPSERT_TRANSLATION",
        payload: { residues: "MK", start: 0, end: 5, forward: false },
      }),
    );
    if (result.command.operation.kind !== "add-translation") {
      throw new Error("Expected add-translation");
    }
    expect(result.command.operation.translation.sourceStrand).toBe("reverse");
    expect(result.command.operation.translation.frame).toBe(-1);
  });

  it("translates a multi-feature delete as one compound command", () => {
    const result = asCommand(
      translate({
        type: "DELETE_FEATURE",
        payload: ["feat-cds-circular", { id: "feat-origin-spanner" }],
      }),
    );
    expect(result.command.operation).toEqual({
      kind: "compound",
      edits: [
        { kind: "remove-feature", featureId: "feat-cds-circular" },
        { kind: "remove-feature", featureId: "feat-origin-spanner" },
      ],
    });
  });

  it("translates primer upserts with the explicit core binding record", () => {
    const result = asCommand(
      translate({
        type: "UPSERT_PRIMER",
        payload: {
          id: "primer-fwd",
          name: "Fwd primer",
          bases: "ACGTACGT",
          start: 10,
          end: 19,
          strand: 1,
          color: "#00AA00",
        },
      }),
    );
    if (result.command.operation.kind !== "update-primer") {
      throw new Error("Expected update-primer");
    }
    expect(result.command.operation.primer.sequence).toBe("ACGTACGT");
    expect(result.command.operation.primer.metadata["binding"]).toEqual({
      start: 10,
      end: 20,
      strand: "forward",
    });
  });

  it("keeps an existing snapgene binding in step with an OVE binding edit", () => {
    const source = circular.primers[0];
    if (source === undefined) throw new Error("fixture has no primer");
    // A genuine bottom-strand primer over 100..120, so the projection can
    // verify the span the sink writes instead of re-deriving it.
    const movedBases = reverseComplement(circular.residues.slice(100, 120));
    const withSnapgene: MoleculeDocument = {
      ...circular,
      primers: [
        {
          ...source,
          metadata: {
            snapgene: {
              bindingSite: { location: "10-29", boundStrand: "0" },
              bindingSites: [{ location: "10-29" }],
              rawXml: '<Primer name="stale"/>',
              parsedName: source.name,
              parsedSequence: source.sequence,
            },
          },
        },
      ],
    };
    const result = asCommand(
      translate(
        {
          type: "UPSERT_PRIMER",
          payload: {
            id: "primer-fwd",
            name: "Moved primer",
            bases: movedBases,
            start: 100,
            end: 119,
            strand: -1,
          },
        },
        withSnapgene,
      ),
    );
    if (result.command.operation.kind !== "update-primer") {
      throw new Error("Expected update-primer");
    }
    const primer = result.command.operation.primer;
    expect(primer.metadata["snapgene"]).toMatchObject({
      bindingSite: { location: "100-119", boundStrand: "1" },
      parsedName: "Moved primer",
      parsedSequence: movedBases,
    });
    expect(primer.metadata["snapgene"]).not.toHaveProperty("bindingSites");
    expect(primer.metadata["snapgene"]).not.toHaveProperty("rawXml");
    // The read side prefers snapgene.bindingSite, so it must draw the edited
    // span rather than the stale stored one, and it verifies rather than heals.
    const projected = projectDocument(
      { ...withSnapgene, primers: [primer] },
      { surfaceId: "surface-a" },
    );
    expect(projected.diagnostics).toEqual([]);
    expect(projected.sequenceData.primers[0]).toMatchObject({
      id: "primer-fwd",
      start: 100,
      end: 119,
      strand: -1,
    });
  });

  it("refuses a primer without a usable sequence or a wrapped binding", () => {
    const missing = asUnsupported(
      translate({
        type: "UPSERT_PRIMER",
        payload: { id: "primer-new", name: "p", start: 1, end: 4, strand: 1 },
      }),
    );
    expect(missing.code).toBe("adapter.primer-sequence-missing");

    const wrapped = asUnsupported(
      translate({
        type: "UPSERT_PRIMER",
        payload: { id: "primer-new", name: "p", bases: "ACGT", start: 230, end: 10, strand: 1 },
      }),
    );
    expect(wrapped.code).toBe("adapter.wrapped-primer-unsupported");
  });

  it("translates topology and origin actions, leaving unsupported origins to core", () => {
    const linearize = asCommand(translate({ type: "UPDATE_CIRCULAR", payload: false }));
    expect(linearize.command.operation).toEqual({
      kind: "set-topology",
      topology: "linear",
      origin: null,
    });

    const rotate = asCommand(translate({ type: "SET_ORIGIN", payload: { new_origin: 30 } }));
    expect(rotate.command.operation).toEqual({
      kind: "set-topology",
      topology: "circular",
      origin: 30,
    });

    const truncation = asUnsupported(
      translate({
        type: "UPDATE_CIRCULAR",
        payload: false,
        meta: { openGeneTruncation: { features: [], primers: [] } },
      }),
    );
    expect(truncation.code).toBe("adapter.topology-truncation-unsupported");
  });

  it("refuses an origin rotation on a linear document", () => {
    const result = asUnsupported(
      translate({ type: "ROTATE_ORIGIN", payload: { new_origin: 4 } }, linear),
    );
    expect(result.code).toBe("adapter.origin-requires-circular");
  });

  it("translates the fork's synthetic ADD_BPS and REPLACE_BPS actions", () => {
    const insert = asCommand(
      translate({ type: "ADD_BPS", payload: { position: 2, residues: "GG" } }),
    );
    expect(insert.command.operation).toEqual({
      kind: "insert",
      at: { kind: "caret", start: 2, end: 2 },
      residues: "GG",
    });

    const replace = asCommand(
      translate({ type: "REPLACE_BPS", payload: { start: 0, end: 4, replacement: "TTTT" } }),
    );
    expect(replace.command.operation).toEqual({
      kind: "replace",
      span: { kind: "range", start: 0, end: 4 },
      residues: "TTTT",
    });
  });

  it("returns null for actions the sink does not own", () => {
    const context = contextFor(circular);
    expect(translateOveAction({ type: "PANELS_SHOWN_UPDATE" }, context)).toBeNull();
    expect(translateOveAction({ type: "SELECTION_LAYER_UPDATE", payload: {} }, context)).toBeNull();
  });
});
