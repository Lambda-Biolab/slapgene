/**
 * One core document authority shared by every OVE surface of a document.
 *
 * R1c mounted each surface against a private snapshot. R2a introduces the
 * single owner: the merged core `DocumentAuthority`. A session owns exactly one
 * document, hands out stable command/transaction identities to its surfaces,
 * executes every command through the authority, and re-projects the accepting
 * or authoritative snapshot to all attached surfaces.
 *
 * The session is transport- and UI-agnostic. It never renders, never imports
 * OVE and never stores a second document or revision counter.
 */
import type {
  Diagnostic,
  DocumentAuthority,
  HistoryGraph,
  MoleculeDocument,
  SelectionState,
  TransactionResult,
} from "@slapgene/core";

import {
  prepareDocumentProjection,
  type AdapterDiagnostic,
  type DocumentProjectionSnapshot,
} from "./projection.js";
import { fnv1a } from "./store.js";

export type SessionReport = (diagnostic: AdapterDiagnostic) => void;

export type SessionDisposedErrorCode = "adapter.session-closed";

/** A disposed session belongs to a closed document and cannot be operated. */
export class SessionDisposedError extends Error {
  readonly code: SessionDisposedErrorCode = "adapter.session-closed";

  constructor(documentId: string, operation: string) {
    super(`Document ${documentId} is closed; ${operation} is not allowed`);
    this.name = "SessionDisposedError";
  }
}

export interface SessionSurface {
  readonly surfaceId: string;
  /** Render a validated canonical document. `projectDocument` owns validation. */
  readonly render: (document: MoleculeDocument) => void;
}

export interface DocumentSessionOptions {
  readonly authority: DocumentAuthority;
  readonly documentId: string;
}

function stableToken(prefix: string, value: string): string {
  return `${fnv1a(value)}-${prefix}`;
}

/**
 * A per-session nonce keeps minted command/transaction IDs unique across a
 * checkpoint restore. The authority rejects a replayed transaction ID, so a
 * restarted session must not re-mint an ID a previous session already used.
 */
function sessionNonce(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID().replace(/-/gu, "").slice(0, 12);
  }
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
}

/**
 * Convert a core diagnostic into an adapter diagnostic without inventing a
 * severity or a message. `path` is optional in the adapter contract.
 */
export function adapterDiagnostic(
  documentId: string,
  diagnostic: Diagnostic,
  surfaceId?: string,
): AdapterDiagnostic {
  const base: AdapterDiagnostic = {
    code: diagnostic.code,
    severity: diagnostic.severity,
    message: diagnostic.message,
    documentId,
    path: diagnostic.path,
  };
  return surfaceId === undefined ? base : { ...base, surfaceId };
}

export class DocumentSession {
  readonly documentId: string;

  private readonly authority: DocumentAuthority;
  private readonly surfaces = new Map<string, SessionSurface>();
  private readonly committedListeners = new Set<() => void>();
  private readonly idPrefix: string;
  private sequence = 0;
  private disposed = false;
  /**
   * The primer the viewer selected, shared by every surface of this document.
   *
   * Selection is view state: it re-projects the surfaces so the primer carries
   * its emphasis class, and writes nothing to the authority. A base range or
   * caret change clears it.
   */
  private primerSelection: string | null = null;
  private readonly viewListeners = new Set<() => void>();
  /**
   * Shared parsed/binding pass for the current immutable document object.
   *
   * It is refreshed when `document()` returns a different core document (any
   * commit, undo/redo or reopened session creates a new frozen object), never
   * keyed by id or revision, and released with the session. Selection-only
   * changes keep the snapshot because binding hashes only document content.
   */
  private projectionSnapshot: DocumentProjectionSnapshot | null = null;

  constructor(options: DocumentSessionOptions) {
    if (options.authority.getDocument(options.documentId) === null) {
      throw new Error(`DocumentSession requires an authority that manages ${options.documentId}`);
    }
    this.authority = options.authority;
    this.documentId = options.documentId;
    this.idPrefix = `${stableToken("svc", options.documentId)}-${sessionNonce()}`;
  }

  document(): MoleculeDocument {
    this.assertOpen("document");
    const document = this.authority.getDocument(this.documentId);
    if (document === null) {
      throw new Error(`Document ${this.documentId} is no longer in the authority`);
    }
    return document;
  }

  /**
   * The document's canonical History graph, or null when the authority holds
   * the document without History. Omitted seed History is materialized by the
   * authority; the session never invents or replaces a graph.
   */
  history(): HistoryGraph | null {
    this.assertOpen("history");
    return this.authority.getHistory(this.documentId);
  }

  /**
   * The shared parsed/binding snapshot for this document's current content.
   *
   * Every mounted surface, the sequence overview and a static preview of the
   * same document can pass this to `projectDocument` so the expensive binding
   * pass runs once. The snapshot is valid only for the exact document object it
   * was built from; a changed document or preview receives a new object and a
   * fresh snapshot.
   */
  projectionSnapshotForCurrentDocument(): DocumentProjectionSnapshot {
    this.assertOpen("projectionSnapshotForCurrentDocument");
    const document = this.document();
    const current = this.projectionSnapshot;
    if (current !== null && current.source === document) {
      return current;
    }
    const prepared = prepareDocumentProjection(document);
    this.projectionSnapshot = prepared;
    return prepared;
  }

  /** The primer the viewer has selected, or null. */
  selectedPrimer(): string | null {
    this.assertOpen("selectedPrimer");
    return this.primerSelection;
  }

  /**
   * Select one primer, or clear the selection with null.
   *
   * This is a view change only: it re-projects every attached surface, creates
   * no revision or History entry, and is dropped with the session.
   */
  selectPrimer(primerId: string | null): void {
    this.assertOpen("selectPrimer");
    if (this.primerSelection === primerId) return;
    this.primerSelection = primerId;
    this.renderAll();
    this.notifyViewChanged();
  }

  /**
   * Observe a view-only change (today: the selected primer).
   *
   * The shell republishes its snapshot from here so menu and toolbar Copy
   * availability follow the viewer, without pretending a command was applied.
   */
  onViewChanged(listener: () => void): () => void {
    this.assertOpen("onViewChanged");
    this.viewListeners.add(listener);
    return (): void => {
      this.viewListeners.delete(listener);
    };
  }

  private notifyViewChanged(): void {
    for (const listener of [...this.viewListeners]) listener();
  }

  selection(surfaceId: string): SelectionState {
    this.assertOpen("selection");
    return this.authority.getSelection(this.documentId, surfaceId);
  }

  canUndo(): boolean {
    this.assertOpen("canUndo");
    return this.authority.canUndo(this.documentId);
  }

  canRedo(): boolean {
    this.assertOpen("canRedo");
    return this.authority.canRedo(this.documentId);
  }

  /** Stable and unique within this authority; the core contract requires it. */
  nextCommandId(): string {
    this.sequence += 1;
    return `${this.idPrefix}-cmd-${String(this.sequence)}`;
  }

  nextTransactionId(): string {
    this.sequence += 1;
    return `${this.idPrefix}-txn-${String(this.sequence)}`;
  }

  nextAnnotationId(kind: "feature" | "primer" | "translation"): string {
    this.sequence += 1;
    return `${this.idPrefix}-${kind}-${String(this.sequence)}`;
  }

  attach(surface: SessionSurface): () => void {
    this.assertOpen("attach");
    if (this.surfaces.has(surface.surfaceId)) {
      throw new Error(`Surface ${surface.surfaceId} is already attached to ${this.documentId}`);
    }
    this.surfaces.set(surface.surfaceId, surface);
    return (): void => {
      this.surfaces.delete(surface.surfaceId);
    };
  }

  /** Re-project the authoritative snapshot to every attached surface. */
  renderAll(): void {
    this.assertOpen("renderAll");
    this.broadcast(this.document());
  }

  /**
   * Observe every commit this session applies, mutation or selection.
   *
   * This is a channel of its own, not a wider `broadcast`. `broadcast` skips a
   * selection commit on purpose: re-projecting the surfaces would echo the
   * selection fan-out into the panes it just wrote to. A listener here renders
   * nothing and writes nothing; it reads the session after the commit has been
   * applied (and after any surface has been re-projected), which is what lets
   * the renderer store republish its snapshot without polling. The returned
   * unsubscribe is idempotent, and disposing the session releases every
   * listener.
   */
  onCommitted(listener: () => void): () => void {
    this.assertOpen("onCommitted");
    this.committedListeners.add(listener);
    return (): void => {
      this.committedListeners.delete(listener);
    };
  }

  execute(command: unknown, report: SessionReport): TransactionResult {
    this.assertOpen("execute");
    const result = this.authority.execute(command);
    this.publish(result, report);
    return result;
  }

  undo(report: SessionReport): TransactionResult {
    this.assertOpen("undo");
    const result = this.authority.undo(this.documentId);
    this.publish(result, report);
    return result;
  }

  redo(report: SessionReport): TransactionResult {
    this.assertOpen("redo");
    const result = this.authority.redo(this.documentId);
    this.publish(result, report);
    return result;
  }

  /**
   * Close the document session. Surfaces are detached without rendering and
   * every later operation throws `SessionDisposedError`. The core authority is
   * not asked to forget the document: the workspace owns app-level lifecycle.
   */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.surfaces.clear();
    this.committedListeners.clear();
    this.projectionSnapshot = null;
  }

  private assertOpen(operation: string): void {
    if (this.disposed) {
      throw new SessionDisposedError(this.documentId, operation);
    }
  }

  private publish(result: TransactionResult, report: SessionReport): void {
    for (const diagnostic of result.diagnostics) {
      report(adapterDiagnostic(this.documentId, diagnostic));
    }
    if (result.status === "accepted") {
      // Selection and query results share the biological revision and must not
      // re-render the document; only an accepted mutation advances the view.
      if (result.scope === "mutation") {
        this.broadcast(result.document);
      }
      this.notifyCommitted();
      return;
    }
    // Rejected, stale or forbidden: never apply the rejected payload. Re-project
    // the authoritative snapshot so a stale surface catches up instead of
    // overwriting the newer document. Nothing was committed, so the observer
    // channel stays silent.
    this.broadcast(result.currentDocument ?? this.document());
  }

  private notifyCommitted(): void {
    // Copy: a listener may unsubscribe itself from inside the callback.
    for (const listener of [...this.committedListeners]) listener();
  }

  private broadcast(document: MoleculeDocument): void {
    for (const surface of this.surfaces.values()) {
      surface.render(document);
    }
  }
}
