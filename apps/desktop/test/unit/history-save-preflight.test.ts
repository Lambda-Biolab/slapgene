import { readFileSync } from "node:fs";

import {
  createRootHistory,
  moleculeDocumentFromDraft,
  type HistoryGraph,
  type MoleculeDocument,
  type Primer,
  type StableId,
  type Timestamp,
} from "@slapgene/core";
import {
  attachNativePreservationContext,
  createNativePreservationContext,
  NATIVE_PRESERVATION_METADATA_FIELD,
  parseSnapGeneDna,
} from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import { DOCUMENT_FORMAT_IDS } from "../../src/shared/ipc";
import {
  preflightNativeHistorySource,
  preflightNativeHistoryTarget,
} from "../../src/main/history-save-preflight";

const NOW = "2026-01-29T03:04:05.000Z" as Timestamp;
const HISTORY_FIXTURE = new Uint8Array(
  readFileSync(
    new URL("../../../../packages/formats/test/fixtures/history_annotated.dna", import.meta.url),
  ),
);
const PLAIN_FIXTURE = new Uint8Array(
  readFileSync(new URL("../../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url)),
);
const PRESERVATION_FIXTURE = new Uint8Array(
  readFileSync(
    new URL(
      "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
      import.meta.url,
    ),
  ),
);
const UNIQUE_RESIDUES = "ACGTTGCAAGTCCTGATCGATGCTAGCTAGGCTAACGTTCGATAGCATCG";

function historyClock(): {
  readonly now: () => Timestamp;
  readonly nextId: (prefix: string) => string;
  readonly author: string;
} {
  let counter = 0;
  return {
    now: () => NOW,
    nextId: (prefix: string): StableId => {
      counter += 1;
      return `${prefix}:${String(counter)}`;
    },
    author: "preflight-test",
  };
}

function plainDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "preflight-doc",
    name: "Preflight plasmid",
    molecule: "dna",
    topology: "circular",
    residues: "ACGTACGTACGT",
  });
}

function rootHistory(document: MoleculeDocument): HistoryGraph {
  return createRootHistory(document, historyClock());
}

function primerFor(name: string, sequence: string): Primer {
  return {
    id: `primer:${name}`,
    name,
    sequence,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata: {},
  };
}

function draftWithPrimer(length: number): MoleculeDocument {
  const sequence = UNIQUE_RESIDUES.slice(10, 10 + length);
  return moleculeDocumentFromDraft({
    documentId: `draft-primer-${String(length)}`,
    name: `draft primer ${String(length)}`,
    molecule: "dna",
    topology: "linear",
    residues: UNIQUE_RESIDUES,
    primers: [primerFor(`short-${String(length)}`, sequence)],
  });
}

function parsedPlainWithPrimer(length: number): MoleculeDocument {
  const parsed = parseSnapGeneDna(PLAIN_FIXTURE, {
    documentId: "existing-primer-doc",
    revision: 0,
    name: "Existing primer document",
  });
  if (!parsed.ok) throw new Error(parsed.diagnostics.map((entry) => entry.message).join("; "));
  const sequence = parsed.value.residues.slice(10, 10 + length);
  return {
    ...parsed.value,
    primers: [primerFor(`existing-${String(length)}`, sequence)],
  };
}

function withoutRetainedHistoryBlocks(document: MoleculeDocument): MoleculeDocument {
  const metadata = JSON.parse(JSON.stringify(document.metadata)) as Record<string, unknown>;
  const snapgene = metadata["snapgene"];
  if (typeof snapgene === "object" && snapgene !== null && !Array.isArray(snapgene)) {
    const record = snapgene as Record<string, unknown>;
    const blockOrder = record["blockOrder"];
    if (Array.isArray(blockOrder)) {
      record["blockOrder"] = blockOrder.filter((entry) => {
        if (typeof entry !== "object" || entry === null) return true;
        const type = (entry as { readonly type?: unknown }).type;
        return type !== 0x07 && type !== 0x0b;
      });
    }
  }
  return { ...document, metadata: metadata as MoleculeDocument["metadata"] };
}

function attachedContextDocument(bytes: Uint8Array, documentId: string): MoleculeDocument {
  const parsed = parseSnapGeneDna(bytes, {
    documentId,
    revision: 0,
    name: "Preserved fixture",
  });
  if (!parsed.ok) throw new Error(parsed.diagnostics.map((entry) => entry.message).join("; "));
  const context = createNativePreservationContext({ bytes, document: parsed.value });
  if (!context.ok) throw new Error(context.diagnostics.map((entry) => entry.message).join("; "));
  const attached = attachNativePreservationContext(parsed.value, context.value, null);
  if (!attached.ok) throw new Error(attached.diagnostics.map((entry) => entry.message).join("; "));
  return attached.value.document;
}

function withPreservationMetadata(document: MoleculeDocument, value: unknown): MoleculeDocument {
  return JSON.parse(
    JSON.stringify({
      ...document,
      metadata: { ...document.metadata, [NATIVE_PRESERVATION_METADATA_FIELD]: value },
    }),
  ) as MoleculeDocument;
}

function opaqueHistoryDocument(): MoleculeDocument {
  const parsed = parseSnapGeneDna(HISTORY_FIXTURE, {
    documentId: "opaque-history-doc",
    revision: 0,
    name: "Opaque History fixture",
  });
  if (!parsed.ok) throw new Error(parsed.diagnostics.map((entry) => entry.message).join("; "));
  return parsed.value;
}

describe("native History save preflight", () => {
  it("allows non-.dna and History-free .dna saves without implying write support", () => {
    const document = plainDocument();
    const history = rootHistory(document);

    expect(
      preflightNativeHistorySource({
        formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
        document,
        history,
      }),
    ).toBeNull();
    expect(
      preflightNativeHistoryTarget({
        formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
        existingBytes: HISTORY_FIXTURE,
      }),
    ).toBeNull();
    expect(
      preflightNativeHistorySource({
        formatId: DOCUMENT_FORMAT_IDS.genbank,
        document,
        history,
      }),
    ).toBeNull();
    expect(
      preflightNativeHistorySource({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        document,
        history: null,
      }),
    ).toBeNull();
    expect(
      preflightNativeHistoryTarget({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        existingBytes: PLAIN_FIXTURE,
      }),
    ).toBeNull();
  });

  it("refuses readable History v2 on a native .dna target with the repository diagnostic", () => {
    const document = plainDocument();
    const history = rootHistory(document);
    const refusal = preflightNativeHistorySource({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      document,
      history,
    });

    expect(refusal).toMatchObject({
      ok: false,
      cause: "source-history-v2",
      reason: "unsupported",
    });
    expect(refusal?.diagnostics).toEqual([
      expect.objectContaining({
        code: "repository.history-v2-unsupported",
        path: "$.history",
        severity: "error",
      }),
    ]);
  });

  it("refuses opaque retained .dna History through the existing writer result", () => {
    const document = opaqueHistoryDocument();
    const refusal = preflightNativeHistorySource({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      document,
      history: null,
    });

    expect(refusal).toMatchObject({
      ok: false,
      cause: "source-history",
      reason: "unsupported",
    });
    expect(refusal?.diagnostics.map((entry) => entry.code)).toContain(
      "codec.dna.history-write-unsupported",
    );
  });

  it("refuses an existing .dna destination retaining History using Formats classification", () => {
    const refusal = preflightNativeHistoryTarget({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      existingBytes: HISTORY_FIXTURE,
    });

    expect(refusal).toMatchObject({
      ok: false,
      cause: "existing-target-history",
      reason: "unsupported",
    });
    expect(refusal?.diagnostics).toEqual([
      expect.objectContaining({
        code: "repository.history-target-unsupported",
        path: "$",
        severity: "error",
      }),
    ]);
    expect(
      preflightNativeHistoryTarget({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        existingBytes: PLAIN_FIXTURE,
      }),
    ).toBeNull();
    expect(
      preflightNativeHistoryTarget({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        existingBytes: new Uint8Array([1, 2, 3]),
      }),
    ).toBeNull();
  });

  it("refuses source History before target preflight and ignores non-.dna targets", () => {
    const document = opaqueHistoryDocument();
    const source = preflightNativeHistorySource({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      document,
      history: null,
    });

    expect(source).toMatchObject({ ok: false, cause: "source-history" });
    expect(
      preflightNativeHistoryTarget({
        formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
        existingBytes: HISTORY_FIXTURE,
      }),
    ).toBeNull();
  });

  it("refuses 7 and 11 nt primer binding sites on metadata-free drafts and existing .dna documents", () => {
    for (const length of [7, 11]) {
      const draft = preflightNativeHistorySource({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        document: draftWithPrimer(length),
        history: null,
      });
      expect(draft).toMatchObject({
        ok: false,
        cause: "source-primer-compatibility",
        reason: "unsupported",
      });
      expect(draft?.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: "codec.dna.primer-binding-too-short",
            path: "$.primers[0]",
            severity: "error",
          }),
        ]),
      );
      expect(
        draft?.diagnostics.some(
          (entry) =>
            entry.code === "codec.dna.primer-binding-too-short" &&
            entry.message.includes(String(length)),
        ),
      ).toBe(true);

      const existing = preflightNativeHistorySource({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        document: parsedPlainWithPrimer(length),
        history: null,
      });
      expect(existing).toMatchObject({
        ok: false,
        cause: "source-primer-compatibility",
        reason: "unsupported",
      });
      expect(existing?.diagnostics.map((entry) => entry.code)).toContain(
        "codec.dna.primer-binding-too-short",
      );
    }
  });

  it("allows the 12 nt primer binding-site boundary without a refusal notice", () => {
    expect(
      preflightNativeHistorySource({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        document: draftWithPrimer(12),
        history: null,
      }),
    ).toBeNull();
    expect(
      preflightNativeHistorySource({
        formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
        document: parsedPlainWithPrimer(12),
        history: null,
      }),
    ).toBeNull();
  });

  it("keeps the historic History v2 code ahead of primer compatibility", () => {
    const document = draftWithPrimer(7);
    const history = rootHistory(document);
    const refusal = preflightNativeHistorySource({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      document,
      history,
    });
    expect(refusal).toMatchObject({
      ok: false,
      cause: "source-history-v2",
      reason: "unsupported",
    });
    expect(refusal?.diagnostics.map((entry) => entry.code)).toEqual([
      "repository.history-v2-unsupported",
    ]);
  });

  it("refuses malformed persisted preservation context with the existing metadata refusal", () => {
    const document = withPreservationMetadata(plainDocument(), { schemaVersion: 999 });
    const refusal = preflightNativeHistorySource({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      document,
      history: null,
    });
    expect(refusal).toMatchObject({
      ok: false,
      cause: "source-preservation-context",
      reason: "invalid",
    });
    expect(refusal?.diagnostics.map((entry) => entry.code)).toContain(
      "native-preservation.metadata-invalid",
    );
  });

  it("surfaces stale persisted preservation context using stable native reason codes", () => {
    const document = attachedContextDocument(PLAIN_FIXTURE, "stale-context-doc");
    const changed: MoleculeDocument = { ...document, name: "Renamed after import" };
    const refusal = preflightNativeHistorySource({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      document: changed,
      history: null,
    });
    expect(refusal).toMatchObject({
      ok: false,
      cause: "source-preservation-context",
      reason: "invalid",
    });
    expect(refusal?.diagnostics.map((entry) => entry.code)).toEqual(
      expect.arrayContaining(["native.source.missing", "native.source.imported-mismatch"]),
    );
  });

  it("surfaces unsupported native History from the capability model when the writer does not refuse", () => {
    const document = attachedContextDocument(PRESERVATION_FIXTURE, "opaque-context-doc");
    const stripped = withoutRetainedHistoryBlocks(document);
    const refusal = preflightNativeHistorySource({
      formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
      document: stripped,
      history: null,
    });
    expect(refusal).toMatchObject({
      ok: false,
      cause: "source-native-history",
      reason: "unsupported",
    });
    const codes = refusal?.diagnostics.map((entry) => entry.code) ?? [];
    expect(codes).toContain("native.history.legacy-opaque");
    expect(codes).toContain("native.source.retained-metadata-mismatch");
  });
});
