import type { DocumentAuthority, MoleculeDocument, Span } from "@slapgene/core";
import { DocumentAuthority as Authority, parseMoleculeDocument } from "@slapgene/core";
import { describe, expect, it, vi } from "vitest";

import { DocumentSession } from "../src/document-session.js";
import { DocumentWorkspace } from "../src/workspace.js";
import circularJson from "../../core/test/fixtures/annotated-circular.document.json";
import linearJson from "../../core/test/fixtures/annotated-linear.document.json";

/**
 * The commit observer channel.
 *
 * `DocumentSession.publish` skips the surface fan-out for a selection commit,
 * because re-projecting the document would echo the renderer's selection
 * fan-out into the panes it just wrote to. The observer channel exists so a
 * reader that renders nothing (the renderer store's snapshot) still hears that
 * commit. These tests pin both halves: the selection commit notifies without
 * rendering, and the mutation commit renders and then notifies.
 */

function documentFromJson(input: unknown): MoleculeDocument {
  const parsed = parseMoleculeDocument(input);
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return parsed.value;
}

const circular = documentFromJson(circularJson);
const linear = documentFromJson(linearJson);

const range = (start: number, end: number): Span => ({ kind: "range", start, end });
const caret = (position: number): Span => ({ kind: "caret", start: position, end: position });

function makeAuthority(): DocumentAuthority {
  const result = Authority.create([{ document: circular }, { document: linear }]);
  if (!result.ok) {
    throw new Error(result.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return result.value;
}

function makeWorkspace(openDocumentIds?: readonly string[]): DocumentWorkspace {
  const authority = makeAuthority();
  return DocumentWorkspace.create(
    openDocumentIds === undefined ? { authority } : { authority, openDocumentIds },
  );
}

/** One command envelope for a session, with the session's own ids. */
function command(
  session: DocumentSession,
  surfaceId: string,
  scope: "mutation" | "selection" | "query",
  operation: unknown,
  baseRevision = session.document().revision,
): unknown {
  return {
    schemaVersion: 1,
    commandId: session.nextCommandId(),
    documentId: session.documentId,
    surfaceId,
    transactionId: session.nextTransactionId(),
    baseRevision,
    scope,
    operation,
  };
}

function select(
  session: DocumentSession,
  surfaceId: string,
  spans: readonly Span[],
): ReturnType<DocumentSession["execute"]> {
  return session.execute(
    command(session, surfaceId, "selection", { kind: "set-selection", spans }),
    () => undefined,
  );
}

function insert(
  session: DocumentSession,
  surfaceId: string,
  baseRevision?: number,
): ReturnType<DocumentSession["execute"]> {
  return session.execute(
    command(
      session,
      surfaceId,
      "mutation",
      { kind: "insert", at: caret(0), residues: "GG" },
      baseRevision,
    ),
    () => undefined,
  );
}

describe("DocumentSession commit observer", () => {
  it("notifies a selection commit without re-rendering a surface", () => {
    const workspace = makeWorkspace();
    const session = workspace.session(circular.documentId);
    const rendered: MoleculeDocument[] = [];
    session.attach({ surfaceId: "surface-a", render: (document) => rendered.push(document) });
    const notified = vi.fn();
    session.onCommitted(notified);

    const result = select(session, "surface-a", [range(10, 20)]);

    expect(result.status).toBe("accepted");
    expect(notified).toHaveBeenCalledTimes(1);
    // The channel is not a wider broadcast: a selection commit still renders
    // nothing, so the surfaces the fan-out wrote to are not echoed.
    expect(rendered).toHaveLength(0);
  });

  it("notifies a mutation commit after the surface holds the new document", () => {
    const workspace = makeWorkspace();
    const session = workspace.session(circular.documentId);
    const rendered: MoleculeDocument[] = [];
    session.attach({ surfaceId: "surface-a", render: (document) => rendered.push(document) });
    let renderedWhenNotified = -1;
    session.onCommitted(() => {
      renderedWhenNotified = rendered.length;
    });

    const result = insert(session, "surface-a");

    expect(result.status).toBe("accepted");
    expect(rendered).toHaveLength(1);
    expect(renderedWhenNotified).toBe(1);
  });

  it("stays silent for a command that was not applied", () => {
    const workspace = makeWorkspace();
    const session = workspace.session(circular.documentId);
    const notified = vi.fn();
    session.onCommitted(notified);

    expect(insert(session, "surface-a").status).toBe("accepted");
    expect(notified).toHaveBeenCalledTimes(1);

    // The stale command carries the revision the document had before the
    // accepted insert, so the authority applies nothing.
    const stale = insert(session, "surface-a", circular.revision);
    expect(stale.status).not.toBe("accepted");
    expect(notified).toHaveBeenCalledTimes(1);
  });

  it("releases a listener idempotently", () => {
    const workspace = makeWorkspace();
    const session = workspace.session(circular.documentId);
    const notified = vi.fn();
    const release = session.onCommitted(notified);

    select(session, "surface-a", [range(1, 2)]);
    expect(notified).toHaveBeenCalledTimes(1);

    release();
    release();
    select(session, "surface-a", [range(3, 4)]);
    expect(notified).toHaveBeenCalledTimes(1);
  });

  it("forwards every hosted document through one workspace subscription", () => {
    const workspace = makeWorkspace([circular.documentId]);
    const notified = vi.fn();
    workspace.onCommitted(notified);

    workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(0),
      residues: "A",
    });
    expect(notified).toHaveBeenCalledTimes(1);

    // A document opened after the subscription is forwarded too: the workspace
    // attaches the channel when it creates the session.
    workspace.open(linear.documentId);
    workspace.selectRange(linear.documentId, "surface-b", [range(2, 6)]);
    expect(notified).toHaveBeenCalledTimes(2);

    const release = workspace.onCommitted(() => undefined);
    release();
    release();
  });
});
