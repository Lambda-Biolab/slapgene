/**
 * One app-level multi-document workspace over a single `DocumentAuthority`.
 *
 * The workspace is the only addressing layer between the application shell and
 * the core authority. It owns one `DocumentSession` per open document, keeps a
 * stable active-document identity, routes selection, undo and redo to the
 * addressed document and disposes that document's surfaces on close.
 *
 * Invariants:
 * - there is exactly one `DocumentAuthority`; the workspace never constructs a
 *   second document store, revision counter or undo stack;
 * - every document read and write goes through the authority-backed session;
 * - an unknown or not-open document is an explicit `WorkspaceError`, never a
 *   silent no-op, and a closed document stays closed for every addressing call
 *   except `open`: reopening drops the closed marker and starts a fresh
 *   session, exactly as the never-opened path does;
 * - closing a document disposes its surfaces and disposes its session, so a
 *   retained handle cannot operate on the closed document afterwards. Identity
 *   persists on the authority; a session does not.
 */
import type {
  DocumentAuthority,
  DocumentOperation,
  HistoryGraph,
  MoleculeDocument,
  SelectionState,
  Span,
  TransactionResult,
} from "@slapgene/core";
import { commandScopeForOperation } from "@slapgene/core";

import { DocumentSession, type SessionReport } from "./document-session.js";
import type { AdapterDiagnostic } from "./projection.js";

export type WorkspaceErrorCode =
  | "workspace.disposed"
  | "workspace.unknown-document"
  | "workspace.document-not-open"
  | "workspace.closed-document"
  | "workspace.unknown-surface"
  | "workspace.surface-conflict";

export class WorkspaceError extends Error {
  readonly code: WorkspaceErrorCode;

  constructor(code: WorkspaceErrorCode, message: string) {
    super(message);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export interface WorkspaceSurfaceBinding {
  readonly documentId: string;
  readonly surfaceId: string;
  /**
   * Called exactly once when the document closes. A caller that detaches the
   * binding itself owns unmounting the surface.
   */
  readonly dispose: () => void;
}

export interface WorkspaceOptions {
  readonly authority: DocumentAuthority;
  /** Documents to open at construction. Defaults to every authority document. */
  readonly openDocumentIds?: readonly string[];
  /** Active document after construction. Defaults to the first open document. */
  readonly initialActiveDocumentId?: string;
  readonly onDiagnostic?: (diagnostic: AdapterDiagnostic) => void;
}

export interface WorkspaceDocumentSummary {
  readonly documentId: string;
  readonly open: boolean;
  readonly active: boolean;
  /** Core revision; the workspace has no counter of its own. */
  readonly revision: number;
  /** Number of History events, or null when the document has no History graph. */
  readonly historyEvents: number | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly residueLength: number;
  readonly surfaceIds: readonly string[];
}

export interface WorkspaceSnapshot {
  readonly activeDocumentId: string | null;
  readonly closedDocumentIds: readonly string[];
  readonly documents: readonly WorkspaceDocumentSummary[];
}

interface SurfaceEntry {
  readonly documentId: string;
  readonly dispose: () => void;
}

export class DocumentWorkspace {
  private readonly authority: DocumentAuthority;
  private readonly openDocuments = new Map<string, DocumentSession>();
  private readonly closedDocuments = new Set<string>();
  private readonly surfaces = new Map<string, SurfaceEntry>();
  private readonly commitListeners = new Set<() => void>();
  private readonly viewChangeListeners = new Set<() => void>();
  private readonly report: SessionReport;
  private readonly onDiagnostic: ((diagnostic: AdapterDiagnostic) => void) | null;
  private active: string | null = null;
  private disposed = false;

  private constructor(options: WorkspaceOptions) {
    this.authority = options.authority;
    this.onDiagnostic = options.onDiagnostic ?? null;
    this.report = (diagnostic) => {
      this.onDiagnostic?.(diagnostic);
    };
  }

  /**
   * Build a workspace over an existing authority. Every document listed in
   * `openDocumentIds` must already be managed by that authority. Documents
   * opened later are added to the authority with `registerDocument` and then
   * opened with `open`; the workspace, its sessions and its mounted surfaces
   * stay in place while that happens. A document closed here can be reopened
   * with `open`, which drops the closed marker and starts a fresh session;
   * the workspace and its other documents are never rebuilt for it.
   */
  static create(options: WorkspaceOptions): DocumentWorkspace {
    const workspace = new DocumentWorkspace(options);
    const authorityIds = options.authority.listDocumentIds();
    const requested = options.openDocumentIds ?? authorityIds;
    const unique = new Set<string>();
    for (const documentId of requested) {
      if (!authorityIds.includes(documentId)) {
        throw new WorkspaceError(
          "workspace.unknown-document",
          `Document ${documentId} is not managed by this authority`,
        );
      }
      if (unique.has(documentId)) {
        throw new WorkspaceError(
          "workspace.unknown-document",
          `Document ${documentId} is listed twice in openDocumentIds`,
        );
      }
      unique.add(documentId);
    }
    for (const documentId of unique) {
      workspace.openSession(documentId);
    }
    const initial = options.initialActiveDocumentId ?? requested[0] ?? null;
    if (initial !== null && !unique.has(initial)) {
      throw new WorkspaceError(
        "workspace.unknown-document",
        `Active document ${initial} is not open in this workspace`,
      );
    }
    workspace.active = initial;
    return workspace;
  }

  authorityRef(): DocumentAuthority {
    return this.authority;
  }

  activeDocumentId(): string | null {
    this.assertUsable();
    return this.active;
  }

  isOpen(documentId: string): boolean {
    return this.openDocuments.has(documentId) && !this.closedDocuments.has(documentId);
  }

  listDocuments(): readonly string[] {
    this.assertUsable();
    return [...this.openDocuments.keys()];
  }

  snapshot(): WorkspaceSnapshot {
    this.assertUsable();
    const documents = [...this.openDocuments.entries()].map(
      ([documentId, session]): WorkspaceDocumentSummary => ({
        documentId,
        open: true,
        active: documentId === this.active,
        revision: this.requireDocument(documentId).revision,
        historyEvents: session.history()?.events.length ?? null,
        canUndo: session.canUndo(),
        canRedo: session.canRedo(),
        residueLength: this.requireDocument(documentId).residues.length,
        surfaceIds: this.surfaceIds(documentId),
      }),
    );
    return {
      activeDocumentId: this.active,
      closedDocumentIds: [...this.closedDocuments],
      documents,
    };
  }

  open(documentId: string): DocumentSession {
    this.assertUsable();
    const existing = this.openDocuments.get(documentId);
    if (existing !== undefined) {
      if (this.active === null) {
        this.active = documentId;
      }
      return existing;
    }
    if (this.authority.getDocument(documentId) === null) {
      throw new WorkspaceError(
        "workspace.unknown-document",
        `Document ${documentId} is not managed by this authority`,
      );
    }
    // An id this workspace closed reopens here: drop the marker and start a
    // fresh session exactly as the never-opened path does. The closed
    // session was disposed and its surfaces unbound at close, so handles
    // captured before the close stay inert.
    this.closedDocuments.delete(documentId);
    const session = this.openSession(documentId);
    this.active = documentId;
    return session;
  }

  activate(documentId: string): DocumentSession {
    const session = this.requireSession(documentId);
    this.active = documentId;
    return session;
  }

  close(documentId: string): void {
    this.assertUsable();
    if (this.closedDocuments.has(documentId)) {
      throw new WorkspaceError(
        "workspace.closed-document",
        `Document ${documentId} is already closed`,
      );
    }
    const session = this.requireOpenSession(documentId);
    const failure = this.disposeBoundSurfaces(documentId);
    this.openDocuments.delete(documentId);
    this.closedDocuments.add(documentId);
    session.dispose();
    if (this.active === documentId) {
      const next = this.openDocuments.keys().next();
      this.active = next.done === true ? null : next.value;
    }
    if (failure !== null) {
      throw failure instanceof Error
        ? failure
        : new Error("A document surface failed to dispose", { cause: failure });
    }
  }

  private requireOpenSession(documentId: string): DocumentSession {
    const session = this.openDocuments.get(documentId);
    if (session !== undefined) {
      return session;
    }
    if (this.authority.getDocument(documentId) === null) {
      throw new WorkspaceError(
        "workspace.unknown-document",
        `Document ${documentId} is not managed by this authority`,
      );
    }
    throw new WorkspaceError(
      "workspace.document-not-open",
      `Document ${documentId} is not open in this workspace`,
    );
  }

  /** Unbind every surface of one document and return the first dispose failure. */
  private disposeBoundSurfaces(documentId: string): unknown {
    const bindings = [...this.surfaces.values()].filter((entry) => entry.documentId === documentId);
    for (const [surfaceId, entry] of [...this.surfaces.entries()]) {
      if (entry.documentId === documentId) {
        this.surfaces.delete(surfaceId);
      }
    }
    let failure: unknown = null;
    for (const entry of bindings) {
      try {
        entry.dispose();
      } catch (error) {
        failure ??= error;
      }
    }
    return failure;
  }

  session(documentId: string): DocumentSession {
    return this.requireSession(documentId);
  }

  document(documentId: string): MoleculeDocument {
    return this.requireSession(documentId).document();
  }

  history(documentId: string): HistoryGraph | null {
    return this.requireSession(documentId).history();
  }

  revision(documentId: string): number {
    return this.requireDocument(documentId).revision;
  }

  canUndo(documentId: string): boolean {
    return this.requireSession(documentId).canUndo();
  }

  canRedo(documentId: string): boolean {
    return this.requireSession(documentId).canRedo();
  }

  /**
   * Observe every commit of every hosted document, mutation or selection.
   *
   * One forwarding subscription covers the sessions the shell renders, including
   * a document opened after this call, and is released when the workspace is
   * disposed. It is the same channel `DocumentSession.onCommitted` exposes and
   * is deliberately separate from the surface fan-out: a selection commit never
   * re-renders a surface. The unsubscribe is idempotent.
   */
  onCommitted(listener: () => void): () => void {
    this.assertUsable();
    this.commitListeners.add(listener);
    return (): void => {
      this.commitListeners.delete(listener);
    };
  }

  private notifyCommitted(): void {
    // Copy: a listener may unsubscribe itself from inside the callback.
    for (const listener of [...this.commitListeners]) listener();
  }

  /**
   * Observe a view-only change in the addressed sessions, such as the primer
   * the viewer has selected. Nothing was committed; the shell republishes its
   * snapshot so Copy availability follows the view.
   */
  onViewChanged(listener: () => void): () => void {
    this.assertUsable();
    this.viewChangeListeners.add(listener);
    return (): void => {
      this.viewChangeListeners.delete(listener);
    };
  }

  private notifyViewChanged(): void {
    for (const listener of [...this.viewChangeListeners]) listener();
  }

  /** Undo the addressed document only. */
  undo(documentId: string): TransactionResult {
    return this.requireSession(documentId).undo(this.report);
  }

  /** Redo the addressed document only. */
  redo(documentId: string): TransactionResult {
    return this.requireSession(documentId).redo(this.report);
  }

  submitOperation(
    documentId: string,
    surfaceId: string,
    operation: DocumentOperation,
  ): TransactionResult {
    const session = this.requireSession(documentId);
    if (!surfaceId.trim()) {
      throw new WorkspaceError(
        "workspace.unknown-surface",
        "A workspace operation requires a non-empty surfaceId",
      );
    }
    const document = session.document();
    return session.execute(
      {
        schemaVersion: 1,
        commandId: session.nextCommandId(),
        documentId,
        surfaceId,
        transactionId: session.nextTransactionId(),
        baseRevision: document.revision,
        scope: commandScopeForOperation(operation),
        operation,
      },
      this.report,
    );
  }

  selection(documentId: string, surfaceId: string): SelectionState {
    return this.requireSession(documentId).selection(surfaceId);
  }

  /** Resolve a surface to its document and read the core-owned selection. */
  selectionForSurface(surfaceId: string): SelectionState {
    const entry = this.surfaceEntry(surfaceId);
    return this.requireSession(entry.documentId).selection(surfaceId);
  }

  selectRange(documentId: string, surfaceId: string, spans: readonly Span[]): TransactionResult {
    return this.submitOperation(documentId, surfaceId, {
      kind: "set-selection",
      spans,
    });
  }

  setCaret(documentId: string, surfaceId: string, position: number): TransactionResult {
    return this.submitOperation(documentId, surfaceId, {
      kind: "set-caret",
      position,
    });
  }

  clearSelection(documentId: string, surfaceId: string): TransactionResult {
    return this.submitOperation(documentId, surfaceId, {
      kind: "clear-selection",
    });
  }

  /**
   * Register a mounted surface. Closing the document disposes it exactly once,
   * before the session is disposed.
   */
  attachSurface(binding: WorkspaceSurfaceBinding): () => void {
    this.requireSession(binding.documentId);
    if (!binding.surfaceId.trim()) {
      throw new WorkspaceError(
        "workspace.unknown-surface",
        "A surface binding requires a non-empty surfaceId",
      );
    }
    const existing = this.surfaces.get(binding.surfaceId);
    if (existing !== undefined) {
      throw new WorkspaceError(
        "workspace.surface-conflict",
        `Surface ${binding.surfaceId} is already attached to ${existing.documentId}`,
      );
    }
    this.surfaces.set(binding.surfaceId, {
      documentId: binding.documentId,
      dispose: binding.dispose,
    });
    return (): void => {
      const current = this.surfaces.get(binding.surfaceId);
      if (current !== undefined && current.documentId === binding.documentId) {
        this.surfaces.delete(binding.surfaceId);
      }
    };
  }

  detachSurface(documentId: string, surfaceId: string): boolean {
    const entry = this.surfaces.get(surfaceId);
    if (entry === undefined || entry.documentId !== documentId) {
      return false;
    }
    this.surfaces.delete(surfaceId);
    return true;
  }

  surfaceIds(documentId: string): readonly string[] {
    this.requireSession(documentId);
    return [...this.surfaces.entries()]
      .filter(([, entry]) => entry.documentId === documentId)
      .map(([surfaceId]) => surfaceId);
  }

  documentForSurface(surfaceId: string): string {
    return this.surfaceEntry(surfaceId).documentId;
  }

  /** Dispose every surface and session; the workspace cannot be used again. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    for (const documentId of [...this.openDocuments.keys()]) {
      try {
        this.close(documentId);
      } catch {
        // A surface teardown failure must not prevent the remaining cleanup.
      }
    }
    this.surfaces.clear();
    this.commitListeners.clear();
    this.viewChangeListeners.clear();
    this.disposed = true;
  }

  private openSession(documentId: string): DocumentSession {
    const session = new DocumentSession({ authority: this.authority, documentId });
    // The session owns the channel and releases it on dispose; the workspace
    // only forwards it so one subscription covers every hosted document.
    session.onCommitted(() => {
      this.notifyCommitted();
    });
    session.onViewChanged(() => {
      this.notifyViewChanged();
    });
    this.openDocuments.set(documentId, session);
    return session;
  }

  private assertUsable(): void {
    if (this.disposed) {
      throw new WorkspaceError("workspace.disposed", "The workspace has been disposed");
    }
  }

  private requireDocument(documentId: string): MoleculeDocument {
    const document = this.requireSession(documentId).document();
    return document;
  }

  private requireSession(documentId: string): DocumentSession {
    this.assertUsable();
    if (this.closedDocuments.has(documentId)) {
      throw new WorkspaceError("workspace.closed-document", `Document ${documentId} is closed`);
    }
    const session = this.openDocuments.get(documentId);
    if (session === undefined) {
      if (this.authority.getDocument(documentId) === null) {
        throw new WorkspaceError(
          "workspace.unknown-document",
          `Document ${documentId} is not managed by this authority`,
        );
      }
      throw new WorkspaceError(
        "workspace.document-not-open",
        `Document ${documentId} is not open in this workspace`,
      );
    }
    return session;
  }

  private surfaceEntry(surfaceId: string): SurfaceEntry {
    this.assertUsable();
    const entry = this.surfaces.get(surfaceId);
    if (entry === undefined) {
      throw new WorkspaceError(
        "workspace.unknown-surface",
        `Surface ${surfaceId} is not attached to this workspace`,
      );
    }
    if (this.closedDocuments.has(entry.documentId)) {
      throw new WorkspaceError(
        "workspace.closed-document",
        `Surface ${surfaceId} belongs to closed document ${entry.documentId}`,
      );
    }
    return entry;
  }
}
