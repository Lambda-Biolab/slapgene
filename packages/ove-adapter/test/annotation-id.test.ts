import {
  DocumentAuthority,
  isMoleculeDocument,
  parseMoleculeDocument,
  type Document,
  type MoleculeDocument,
  type Timestamp,
} from "@slapgene/core";
import type { AnyAction } from "redux";
import { applyMiddleware, createStore } from "redux";
import { describe, expect, it } from "vitest";

// The project container module is imported directly so this test does not pull
// the codec index (and its pinned `@teselagen/*` resolution) into the adapter
// unit suite. `@slapgene/formats` is a workspace sibling, not an adapter runtime
// dependency.
import { createProjectFile, readProjectFile, writeProjectFile } from "../../formats/src/project.js";

import { createAuthorityMiddleware } from "../src/authority-policy.js";
import { OveCommandSink } from "../src/command-sink.js";
import { DocumentSession } from "../src/document-session.js";
import type { AdapterDiagnostic } from "../src/projection.js";
import circularJson from "../../core/test/fixtures/annotated-circular.document.json";

/**
 * R8i review regression: the bundle-wide `shortid` alias also replaces the id
 * OVE mints for a new annotation. Core must never adopt that view id, because
 * it would be persisted in a saved `.sdna` document (the R2a blocker).
 */

const NOW = "2026-03-04T05:06:07.000Z" as Timestamp;
const clock = { now: () => NOW };

function expectOk<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly diagnostics: unknown },
): T {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error("expected an ok result");
  }
  return result.value;
}

function moleculeDocumentOf(file: {
  readonly documents: readonly { readonly document?: Document }[];
}): MoleculeDocument {
  const candidate = file.documents[0]?.document;
  expect(candidate).toBeDefined();
  if (candidate === undefined || !isMoleculeDocument(candidate)) {
    throw new Error("expected a molecule document");
  }
  return candidate;
}

function documentFromJson(input: unknown): MoleculeDocument {
  const parsed = parseMoleculeDocument(input);
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return parsed.value;
}

function makeHarness(): {
  readonly session: DocumentSession;
  readonly sink: OveCommandSink;
  readonly diagnostics: AdapterDiagnostic[];
  readonly blocked: string[];
} {
  const document = documentFromJson(circularJson);
  const created = DocumentAuthority.create([{ document }]);
  if (!created.ok) {
    throw new Error(created.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  const session = new DocumentSession({
    authority: created.value,
    documentId: document.documentId,
  });
  const diagnostics: AdapterDiagnostic[] = [];
  const blocked: string[] = [];
  const sink = new OveCommandSink({
    session,
    surfaceId: "surface-a",
    report: (diagnostic) => diagnostics.push(diagnostic),
    blocked,
  });
  return { session, sink, diagnostics, blocked };
}

describe("OVE create ids are re-minted at the authority boundary", () => {
  it("ignores OVE ids on create, keeps core ids on update and remaps metadata references", () => {
    const { session, sink, diagnostics } = makeHarness();
    const oveFeatureId = "ove-mwdmp2h7-40";

    expect(
      sink.outcome({
        type: "UPSERT_FEATURE",
        payload: {
          id: oveFeatureId,
          name: "Created one",
          type: "misc_feature",
          start: 3,
          end: 8,
          strand: 1,
          metadata: {
            parentId: oveFeatureId,
            lineage: [oveFeatureId, "literal"],
            nested: { childId: oveFeatureId },
          },
        },
      }),
    ).toBe("handled");

    const first = session.document().features.find((feature) => feature.name === "Created one");
    expect(first).toBeDefined();
    const firstId = first?.id ?? "";
    expect(firstId).not.toMatch(/^ove-/u);
    expect(firstId).toMatch(/-feature-\d+$/u);
    expect(first?.metadata).toEqual({
      parentId: firstId,
      lineage: [firstId, "literal"],
      nested: { childId: firstId },
    });

    // A second create in the same session gets a different durable id.
    expect(
      sink.outcome({
        type: "UPSERT_FEATURE",
        payload: {
          id: "ove-second-create",
          name: "Created two",
          type: "misc_feature",
          start: 12,
          end: 18,
          strand: 1,
        },
      }),
    ).toBe("handled");
    const created = session
      .document()
      .features.filter((feature) => feature.name.startsWith("Created"));
    expect(created).toHaveLength(2);
    expect(created[0]?.id).not.toBe(created[1]?.id);

    // Updating the existing core entity keeps its core id.
    expect(
      sink.outcome({
        type: "UPSERT_FEATURE",
        payload: {
          id: firstId,
          name: "Renamed by core id",
          type: "misc_feature",
          start: 4,
          end: 9,
          strand: 1,
        },
      }),
    ).toBe("handled");
    const renamed = session
      .document()
      .features.find((feature) => feature.name === "Renamed by core id");
    expect(renamed?.id).toBe(firstId);
    expect(session.document().features.filter((feature) => feature.id === firstId)).toHaveLength(1);

    // A stale OVE id resolves to the same core entity instead of re-minting.
    expect(
      sink.outcome({
        type: "UPSERT_FEATURE",
        payload: {
          id: oveFeatureId,
          name: "Renamed by stale OVE id",
          type: "misc_feature",
          start: 5,
          end: 10,
          strand: 1,
        },
      }),
    ).toBe("handled");
    const staleUpdate = session
      .document()
      .features.find((feature) => feature.name === "Renamed by stale OVE id");
    expect(staleUpdate?.id).toBe(firstId);
    expect(session.document().features.filter((feature) => feature.id === firstId)).toHaveLength(1);
    expect(diagnostics).toEqual([]);
  });

  it("resolves an in-flight annotation selection to the core id", () => {
    const { session, sink } = makeHarness();
    const oveId = "ove-selection-create";
    expect(
      sink.outcome({
        type: "UPSERT_FEATURE",
        payload: {
          id: oveId,
          name: "Selected feature",
          type: "misc_feature",
          start: 1,
          end: 4,
          strand: 1,
        },
      }),
    ).toBe("handled");
    const coreId = session
      .document()
      .features.find((feature) => feature.name === "Selected feature")?.id;
    expect(coreId).toBeDefined();

    let forwarded: AnyAction | null = null;
    const store = createStore(
      (state: number = 0, action: AnyAction) => {
        if (action.type === "VE_ANNOTATION_SELECT") {
          forwarded = action;
        }
        return state;
      },
      applyMiddleware(
        createAuthorityMiddleware({
          documentId: session.documentId,
          surfaceId: "surface-a",
          editorName: "editor-a",
          getSink: () => sink,
        }),
      ),
    );
    store.dispatch({
      type: "VE_ANNOTATION_SELECT",
      payload: { id: oveId, name: "Selected feature" },
    });
    expect((forwarded as AnyAction | null)?.payload).toEqual({
      id: coreId,
      name: "Selected feature",
    });
  });

  it("re-mints primer and translation creates and preserves them through a project save/reload", () => {
    const { session, sink } = makeHarness();

    expect(
      sink.outcome({
        type: "UPSERT_PRIMER",
        payload: {
          id: "ove-primer-create",
          name: "Created primer",
          bases: "ACGTACGT",
          start: 10,
          end: 17,
          strand: 1,
          metadata: { parentId: "ove-primer-create" },
        },
      }),
    ).toBe("handled");
    expect(
      sink.outcome({
        type: "UPSERT_TRANSLATION",
        payload: {
          id: "ove-translation-create",
          residues: "MK",
          start: 0,
          end: 5,
          forward: true,
          metadata: { linkedId: "ove-translation-create" },
        },
      }),
    ).toBe("handled");

    const document = session.document();
    const primer = document.primers.find((entry) => entry.name === "Created primer");
    const translation = document.translations.find(
      (entry) => entry.residues === "MK" && entry.source.start === 0,
    );
    expect(primer).toBeDefined();
    expect(translation).toBeDefined();
    const primerId = primer?.id ?? "";
    const translationId = translation?.id ?? "";
    expect(primerId).not.toMatch(/^ove-/u);
    expect(translationId).not.toMatch(/^ove-/u);
    expect(primer?.metadata).toMatchObject({ parentId: primerId });
    expect(translation?.metadata).toMatchObject({ linkedId: translationId });

    const created = expectOk(
      createProjectFile(
        {
          projectId: "r8i-annotation-id",
          documents: [{ document }],
        },
        clock,
      ),
    );
    const written = expectOk(writeProjectFile(created, clock));
    const loaded = expectOk(readProjectFile(written));
    const reloaded = moleculeDocumentOf(loaded);
    expect(reloaded.primers.find((entry) => entry.id === primerId)).toBeDefined();
    expect(reloaded.translations.find((entry) => entry.id === translationId)).toBeDefined();
    const serialized = JSON.stringify(reloaded);
    expect(serialized).not.toContain("ove-primer-create");
    expect(serialized).not.toContain("ove-translation-create");
  });
});
