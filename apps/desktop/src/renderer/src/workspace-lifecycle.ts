/**
 * The workspace lifecycle for the renderer document store.
 *
 * It owns the one core `DocumentAuthority` / adapter `DocumentWorkspace` pair,
 * the tab order, the per-document runtimes, the generation counter and the
 * pending multi-record inspection. The authority manages its documents
 * incrementally: `registerDocument` adds a newly opened record to the existing
 * authority and `removeDocument` drops it on close, so opening or closing one
 * document never rebuilds the pair and never discards another document's
 * undo/redo stack. A rebuild remains only for the first workspace creation.
 * Reopening a document id the workspace previously closed follows the same
 * incremental path: identity persists on the authority, a session does not, so
 * the id is registered again when it is absent and `open` starts a fresh
 * session for it.
 *
 * Two identifiers coexist at this boundary and are not interchangeable: the
 * core `documentId` addresses every workspace call, while `DocumentRuntime.token`
 * is the main-process session token and addresses every bridge call. A runtime
 * is keyed by its document id and stores its token; mixing the two is a silent
 * refusal, not an error.
 *
 * The store owns the bridge, the snapshot and the mounted surfaces. Everything
 * this module publishes, refreshes or resets is a hook called synchronously and
 * never cached.
 */
import {
  DocumentAuthority,
  type Diagnostic,
  type HistoryGraph,
  type MoleculeDocument,
} from "@slapgene/core";
import { DocumentWorkspace } from "@slapgene/ove-adapter";
import type { DocumentOpenResponse, RecordInspectionSuccess } from "../../shared/ipc";
import {
  type DocumentRuntime,
  type DocumentSeed,
  type DocumentShellSnapshot,
} from "./document-snapshot";

/**
 * Everything the lifecycle borrows from the store. Called synchronously from a
 * lifecycle method, never cached.
 */
interface WorkspaceLifecycleHooks {
  /** The current published snapshot; the base of the next lifecycle publish. */
  snapshot(): DocumentShellSnapshot;
  /** Publish one snapshot, stamped with this lifecycle's generation and inspection. */
  publish(next: DocumentShellSnapshot): void;
  /** Re-read the workspace and publish; a forced pass skips the change check. */
  refresh(force?: boolean): void;
  /** Forget the recorded selection observations before the first refresh. */
  resetObservations(): void;
  /** Point the commit observer at the workspace just installed. */
  workspaceRebuilt(): void;
}

/** The seed of one opened record, carrying its History when there is one. */
function seedOf(
  response: {
    readonly document: MoleculeDocument;
    readonly history: HistoryGraph | null;
  },
  preserveNullHistory = true,
): DocumentSeed {
  if (response.history === null && !preserveNullHistory) return { document: response.document };
  return { document: response.document, history: response.history };
}

/** The status-line text for a refused registration, with the diagnostic codes. */
function rejectionMessage(diagnostics: readonly Diagnostic[]): string {
  return `The core authority rejected the opened document: ${diagnostics
    .map((diagnostic) => diagnostic.code)
    .join(", ")}`;
}

export class WorkspaceLifecycle {
  private currentWorkspaceValue: DocumentWorkspace | null = null;
  private order: string[] = [];
  private readonly runtimesById = new Map<string, DocumentRuntime>();
  private generationValue = 0;
  private inspection: RecordInspectionSuccess | null = null;
  private readonly hooks: WorkspaceLifecycleHooks;

  constructor(hooks: WorkspaceLifecycleHooks) {
    this.hooks = hooks;
  }

  get workspace(): DocumentWorkspace | null {
    return this.currentWorkspaceValue;
  }

  get runtimes(): ReadonlyMap<string, DocumentRuntime> {
    return this.runtimesById;
  }

  /** Increments only in `rebuild`; consumers remount on a change. */
  get generation(): number {
    return this.generationValue;
  }

  /** The multi-record file the record chooser is showing, if any. */
  get currentInspection(): RecordInspectionSuccess | null {
    return this.inspection;
  }

  /** The inspection record is set only by the open path and cleared on choice. */
  setInspection(record: RecordInspectionSuccess | null): void {
    this.inspection = record;
  }

  currentWorkspace(): DocumentWorkspace | null {
    return this.currentWorkspaceValue;
  }

  activeDocumentId(): string | null {
    return this.currentWorkspaceValue?.activeDocumentId() ?? null;
  }

  runtimeOf(documentId: string): DocumentRuntime | null {
    return this.runtimesById.get(documentId) ?? null;
  }

  activate(documentId: string): void {
    const workspace = this.currentWorkspaceValue;
    if (workspace === null || !workspace.isOpen(documentId)) return;
    workspace.activate(documentId);
    this.hooks.refresh(true);
  }

  /**
   * Drop one document's workspace state. The caller closes the bridge session
   * first and clears the addressed surface and refreshes after this returns:
   * the refresh must not see a closed document or a dead surface. The document
   * also leaves the authority, so closed documents do not accumulate in it or
   * in its checkpoint.
   */
  close(documentId: string): void {
    const workspace = this.currentWorkspaceValue;
    if (workspace === null) return;
    const wasOpen = workspace.isOpen(documentId);
    try {
      workspace.close(documentId);
    } catch (error) {
      // A surface teardown failure escapes after the workspace has already
      // deleted the session and marked the id closed. Finish this layer's
      // bookkeeping then too: keeping the authority record would make a later
      // reopen open that stale copy instead of registering the fresh document.
      // A close refused before changing anything leaves the state untouched.
      if (wasOpen && !workspace.isOpen(documentId)) {
        this.forgetClosedDocument(workspace, documentId);
      }
      throw error;
    }
    this.forgetClosedDocument(workspace, documentId);
  }

  /** Drop a document that the workspace has closed from the lifecycle state. */
  private forgetClosedDocument(workspace: DocumentWorkspace, documentId: string): void {
    workspace.authorityRef().removeDocument(documentId);
    this.runtimesById.delete(documentId);
    this.order = this.order.filter((candidate) => candidate !== documentId);
  }

  /**
   * Seed several opened records in one authority pass. Opening them one at a
   * time would rebuild the workspace per record and leave the last one active;
   * this keeps the first ticked record active and preserves the existing tabs.
   * With a workspace already in place the fresh records register on the
   * existing authority, so no tab is remounted and no undo stack is lost. A
   * record whose id the workspace previously closed re-registers here too:
   * `close` dropped it from the authority, and `open` starts it a fresh
   * session without a rebuild.
   */
  acceptOpenedRecords(responses: readonly Extract<DocumentOpenResponse, { ok: true }>[]): void {
    if (responses.length === 0) {
      this.hooks.refresh(true);
      return;
    }
    const workspace = this.currentWorkspaceValue;
    if (workspace === null) {
      // The single rebuild case: no workspace exists yet.
      this.acceptByRebuild(responses, workspace);
      return;
    }
    const fresh = responses
      .filter((response) => !workspace.isOpen(response.document.documentId))
      .map((response) => ({
        documentId: response.document.documentId,
        seed: seedOf(response),
      }));
    const diagnostics = this.registerAll(workspace.authorityRef(), fresh);
    if (diagnostics !== null) {
      this.publishRejection(diagnostics);
      return;
    }
    this.applyRuntimes(responses);
    const activeDocumentId = fresh[0]?.documentId ?? this.activeDocumentId();
    this.openRegistered(workspace, fresh, activeDocumentId);
    this.hooks.publish({ ...this.hooks.snapshot(), status: "idle", message: null });
    this.hooks.refresh(true);
  }

  /** Rebuild the pair and seed every opened record, keeping the first active. */
  private acceptByRebuild(
    responses: readonly Extract<DocumentOpenResponse, { ok: true }>[],
    workspace: DocumentWorkspace | null,
  ): void {
    const seeds = this.openSeeds(workspace);
    const opened = this.seedFreshRecords(responses, seeds, workspace);
    if (opened.length === 0) {
      this.hooks.refresh(true);
      return;
    }
    const activeDocumentId = opened[0] ?? this.order[0] ?? null;
    this.rebuild(seeds, [...this.order, ...opened], activeDocumentId, workspace, () => {
      this.applyRuntimes(responses);
    });
  }

  /**
   * Record the runtimes of an opened batch. Called only after a batch
   * registered, so a refusal never leaves a runtime behind; already-open
   * records still refresh their token.
   */
  private applyRuntimes(responses: readonly Extract<DocumentOpenResponse, { ok: true }>[]): void {
    for (const response of responses) {
      this.runtimesById.set(response.document.documentId, {
        token: response.documentId,
        formatId: response.formatId,
        savedRevision: response.savedRevision,
        savedHistoryFingerprint: response.savedHistoryFingerprint,
      });
    }
  }

  /** Open every registered record in place, activate one, and extend the tab order. */
  private openRegistered(
    workspace: DocumentWorkspace,
    fresh: readonly { readonly documentId: string }[],
    activeDocumentId: string | null,
  ): void {
    for (const entry of fresh) {
      workspace.open(entry.documentId);
    }
    if (activeDocumentId !== null) {
      workspace.activate(activeDocumentId);
    }
    const added = fresh
      .map((entry) => entry.documentId)
      .filter((documentId) => !this.order.includes(documentId));
    this.order = [...this.order, ...added];
  }

  /** Publish a refusal with the authority's diagnostic codes. */
  private publishRejection(diagnostics: readonly Diagnostic[]): void {
    this.hooks.publish({
      ...this.hooks.snapshot(),
      status: "error",
      message: rejectionMessage(diagnostics),
    });
  }

  /** One opened record becomes its own tab, active, with its runtime recorded. */
  acceptOpenedDocument(
    response: Extract<DocumentOpenResponse, { ok: true }>,
    preserveNullHistory = true,
  ): void {
    const documentId = response.document.documentId;
    const runtime: DocumentRuntime = {
      token: response.documentId,
      formatId: response.formatId,
      savedRevision: response.savedRevision,
      savedHistoryFingerprint: response.savedHistoryFingerprint,
      hybridizationPolicy: response.hybridizationPolicy ?? null,
    };
    const existingWorkspace = this.currentWorkspaceValue;
    if (existingWorkspace !== null && existingWorkspace.isOpen(documentId)) {
      this.runtimesById.set(documentId, runtime);
      existingWorkspace.activate(documentId);
      // Reopening a file that is already open changes nothing the user can see
      // beyond the active tab, so say what happened.
      this.hooks.publish({
        ...this.hooks.snapshot(),
        busy: false,
        message: `Focused ${response.document.name}`,
      });
      this.hooks.refresh(true);
      return;
    }
    if (existingWorkspace === null) {
      // The single rebuild case: no workspace exists yet.
      const seeds: DocumentSeed[] = this.openSeeds(null);
      seeds.push(seedOf(response, preserveNullHistory));

      const nextOrder = [...this.order, documentId];
      // The runtime is written once the replacement pair exists and before its
      // refresh: the refresh derives `savedRevision` and `dirty` from it, and a
      // missing entry would publish a freshly opened document as dirty for one
      // tick. A refused create writes nothing.
      this.rebuild(seeds, nextOrder, documentId, null, () => {
        this.runtimesById.set(documentId, runtime);
      });
      return;
    }

    // Incremental path, including an id this workspace previously closed:
    // register on the existing authority when it is not already managed
    // (`close` dropped it), then open the fresh session in place. Identity
    // persists on the authority, a session does not. No generation bump, no
    // observation reset and no surface remount, because the workspace object
    // never changes.
    const authority = existingWorkspace.authorityRef();
    if (authority.getDocument(documentId) === null) {
      const result = authority.registerDocument(seedOf(response, preserveNullHistory));
      if (!result.ok) {
        this.publishRejection(result.diagnostics);
        return;
      }
    }
    // The runtime must exist only after the registration succeeded, so a
    // refused open never leaves a runtime behind. A re-registered document
    // gets a fresh runtime from this response, never the closed one.
    this.runtimesById.set(documentId, runtime);
    existingWorkspace.open(documentId);
    this.order = [...this.order, documentId];
    this.hooks.publish({ ...this.hooks.snapshot(), status: "idle", message: null });
    this.hooks.refresh(true);
  }

  /**
   * Register every seed the authority does not already manage, in order. An id
   * the authority still manages (a closed id is dropped on close, but a
   * defensively guarded path may see it) is skipped: `open` starts its session
   * on the managed document. The registrations are batch-atomic: on the first
   * refusal every registration in the call is rolled back and the refusal's
   * diagnostics are returned, leaving the authority exactly as it was. `null`
   * means all seeds registered or were already managed.
   */
  private registerAll(
    authority: DocumentAuthority,
    seeds: readonly { readonly documentId: string; readonly seed: DocumentSeed }[],
  ): readonly Diagnostic[] | null {
    const registered: string[] = [];
    for (const entry of seeds) {
      if (authority.getDocument(entry.documentId) !== null) continue;
      const result = authority.registerDocument(entry.seed);
      if (!result.ok) {
        for (const documentId of registered) {
          authority.removeDocument(documentId);
        }
        return result.diagnostics;
      }
      registered.push(entry.documentId);
    }
    return null;
  }

  /** The seeds of every document already open, in tab order. */
  private openSeeds(workspace: DocumentWorkspace | null): DocumentSeed[] {
    const seeds: DocumentSeed[] = [];
    if (workspace === null) return seeds;
    for (const openId of this.order) {
      if (!workspace.isOpen(openId)) continue;
      seeds.push({
        document: workspace.document(openId),
        history: workspace.history(openId),
      });
    }
    return seeds;
  }

  /** Seed every record not already open, appending its id to the opened list. */
  private seedFreshRecords(
    responses: readonly Extract<DocumentOpenResponse, { ok: true }>[],
    seeds: DocumentSeed[],
    existingWorkspace: DocumentWorkspace | null,
  ): string[] {
    const opened: string[] = [];
    for (const response of responses) {
      const documentId = response.document.documentId;
      if (existingWorkspace !== null && existingWorkspace.isOpen(documentId)) continue;
      seeds.push(seedOf(response));
      opened.push(documentId);
    }
    return opened;
  }

  /**
   * Create the new authority and workspace, then swap them in.
   *
   * The seeds are plain document and History values captured before this call,
   * so disposing the previous workspace after the new authority is created is
   * safe. A rejected create replaces nothing: the runtime is written only after
   * the replacement pair exists, and a failed open must not also lose the
   * workspace it still has.
   */
  private rebuild(
    seeds: readonly DocumentSeed[],
    order: readonly string[],
    activeDocumentId: string | null,
    previous: DocumentWorkspace | null,
    onReady?: () => void,
  ): void {
    const result = DocumentAuthority.create(seeds);
    if (!result.ok) {
      this.hooks.publish({
        ...this.hooks.snapshot(),
        status: "error",
        message: rejectionMessage(result.diagnostics),
      });
      return;
    }
    const authority = result.value;
    const workspace = DocumentWorkspace.create({
      authority,
      openDocumentIds: order,
      ...(activeDocumentId === null ? {} : { initialActiveDocumentId: activeDocumentId }),
      onDiagnostic: (diagnostic) => {
        if (diagnostic.severity === "error") {
          this.hooks.publish({ ...this.hooks.snapshot(), message: diagnostic.message });
        }
      },
    });
    onReady?.();
    previous?.dispose();
    this.currentWorkspaceValue = workspace;
    this.order = [...order];
    this.generationValue += 1;
    // The rebuilt workspace remounts every surface with an empty core
    // selection. Reset after the swap and before the refresh: otherwise the new
    // authority's empty selections are adopted as a user clear.
    this.hooks.resetObservations();
    this.hooks.workspaceRebuilt();
    this.hooks.publish({ ...this.hooks.snapshot(), status: "idle", message: null });
    this.hooks.refresh(true);
  }
}
