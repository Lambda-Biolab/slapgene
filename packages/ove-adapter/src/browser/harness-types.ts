import type { MoleculeDocument } from "@slapgene/core";

import type { AdapterSelection } from "../coordinates.js";
import type { OveHighlightLayer } from "../highlight-layers.js";
import type { AdapterDiagnostic } from "../projection.js";
import type { CoreSelectionReadout } from "../readout.js";
import type { ReadOnlyAnnotationGesture } from "../read-only-gestures.js";
import type { ReadOnlySurfaceUpdate } from "../read-only-surface.js";
import type { ShortcutCommand, ShortcutPlatform, ShortcutRefusalReason } from "../shortcuts.js";
import type { OvePanel, SurfaceState } from "../surface.js";
import type { MapDisplayOptions, MapOrientation } from "../view-config.js";
import type { WorkspaceSnapshot } from "../workspace.js";

export type HarnessFixture = "circular" | "linear";

export interface FixtureProvenance {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface HarnessProvenance {
  readonly ovePin: string;
  readonly oveRemote: string;
  readonly fixtures: Readonly<Record<HarnessFixture, FixtureProvenance>>;
  readonly primerFixture: FixtureProvenance;
  readonly coreFixtures: Readonly<Record<HarnessFixture, FixtureProvenance>>;
  readonly reactVersion: string;
}

export interface HarnessMountRequest {
  readonly containerId: string;
  readonly fixture: HarnessFixture;
  readonly panel: OvePanel;
  readonly documentId: string;
  readonly surfaceId: string;
}

export interface HarnessMountResult {
  readonly containerId: string;
  readonly documentId: string;
  readonly surfaceId: string;
  readonly editorName: string;
  readonly panel: OvePanel;
  readonly revision: number;
  readonly fixture: HarnessFixture;
  readonly fixtureSha256: string;
}

export interface HarnessAnnotationGeometry {
  readonly features: readonly {
    readonly id: string;
    readonly name: string;
    readonly type: string;
    readonly start: number;
    readonly end: number;
    readonly forward: boolean;
    readonly strand: 1 | -1;
    readonly locations: readonly { readonly start: number; readonly end: number }[] | null;
  }[];
  readonly primers: readonly {
    readonly id: string;
    readonly name: string;
    readonly start: number;
    readonly end: number;
    readonly forward: boolean;
    readonly strand: 1 | -1;
  }[];
  readonly translations: readonly {
    readonly id: string;
    readonly start: number;
    readonly end: number;
    readonly forward: boolean;
    readonly strand: 1 | -1;
    /** OVE amino-acid slots: one per base of the coding window. */
    readonly aminoAcidSlots: number;
    /** Complete codons in the rendered lane. */
    readonly codonCount: number;
  }[];
}

export interface HarnessStoreSnapshot {
  readonly containerId: string;
  readonly sequence: string;
  readonly size: number;
  readonly circular: boolean;
  readonly featureIds: readonly string[];
  readonly primerIds: readonly string[];
  /** OVE's own undo stack. It must stay empty; core owns undo. */
  readonly historyPast: number;
  readonly historyFuture: number;
  readonly selection: AdapterSelection | null;
  readonly coreRevision: number;
  /** Number of History events, or null when the document has no History graph. */
  readonly coreHistoryEvents: number | null;
  readonly coreCanUndo: boolean;
  readonly coreCanRedo: boolean;
  readonly blockedMutations: readonly string[];
}

export interface HarnessCoreHistory {
  readonly documentId: string;
  readonly revision: number;
  /** False when the document has no History graph. */
  readonly hasHistory: boolean;
  readonly eventCount: number;
  readonly branchCount: number;
  readonly currentEventId: string | null;
  readonly currentBranchId: string | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface HarnessDisposedProbe {
  readonly error: string | null;
  readonly code: string | null;
  readonly message: string | null;
}

export type HarnessDisposedOperation =
  | "project"
  | "setViewSelection"
  | "getState"
  | "submitCommand"
  | "undo";

export interface HarnessShortcutRecord {
  readonly key: string;
  readonly platform: ShortcutPlatform;
  readonly kind: "command" | "refused";
  readonly command: ShortcutCommand | null;
  readonly reason: ShortcutRefusalReason | null;
  readonly message: string | null;
  readonly documentId: string | null;
  readonly surfaceId: string | null;
  readonly executed: string | null;
  readonly status: string | null;
}

export interface HarnessWorkspaceSelection {
  readonly documentId: string;
  readonly surfaceId: string;
  readonly spans: readonly {
    readonly kind: "range" | "caret";
    readonly start: number;
    readonly end: number;
  }[];
  readonly caret: number | null;
}

/** The read side of a harness alignment, already aligned and oriented. */
export interface HarnessAlignmentRead {
  readonly target: string;
  readonly query: string;
  readonly referenceStart: number;
  readonly referenceEnd: number;
  readonly orientation: "forward" | "reverse-complement";
  readonly trimmedStart: number;
  readonly trimmedEnd: number;
}

export interface HarnessAlignmentRequest {
  readonly runId: string;
  readonly readName: string;
  readonly reference: HarnessFixture;
  readonly read: HarnessAlignmentRead;
}

export interface HarnessAlignmentResult {
  readonly ok: boolean;
  readonly code: string | null;
  readonly message: string | null;
}

/**
 * What OVE actually holds after `showAlignment`: the panel list, the alignment
 * run record (including `checkForIssues`' verdict) and the core revision, so a
 * test can prove the tab is a view and survives a selection update.
 */
export interface HarnessAlignmentState {
  readonly panelIds: readonly string[];
  readonly activePanelIds: readonly string[];
  readonly alignmentIds: readonly string[];
  readonly trackNames: readonly string[];
  readonly gappedLengths: readonly number[];
  readonly hasError: string | null;
  readonly revision: number;
  /** Number of History events, or null when the document has no History graph. */
  readonly historyEvents: number | null;
}

/**
 * The CU01 read-only boundary. A mount receives an already-projected snapshot
 * plus measured size and presentation inputs; it holds one isolated store, no
 * command sink and no editable handle. The harness records the events the
 * surface reports so a spec can assert isolation without reading the DOM.
 */
type HarnessReadOnlyPresentation = "map" | "rows";

export interface HarnessReadOnlyMountRequest {
  readonly containerId: string;
  readonly fixture: HarnessFixture;
  readonly documentId: string;
  readonly surfaceId: string;
  readonly presentation: HarnessReadOnlyPresentation;
  readonly width: number;
  readonly height: number;
  readonly orientation?: MapOrientation;
  readonly selection?: AdapterSelection | null;
  readonly highlightLayers?: readonly OveHighlightLayer[];
  /** The Display menu's check state, forwarded to the mount as presentation. */
  readonly display?: MapDisplayOptions;
  /** A fully static mount: `noInteractions`/`hideName`, no gesture handlers. */
  readonly passive?: boolean;
  /** Opt circular maps into full outer annotation labels instead of inside text. */
  readonly fullOuterAnnotationLabels?: boolean;
  /** A partial `annotationVisibility` override merged over the panel profile. */
  readonly annotationVisibility?: Readonly<Record<string, boolean>>;
  /** A partial `annotationLabelVisibility` override, merged the same way. */
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>>;
  /** Verbatim selection-channel layers appended after selection and highlights. */
  readonly selectionLayers?: readonly unknown[];
  /** OVE search-layer configuration passed through verbatim. */
  readonly searchLayers?: readonly unknown[];
  /**
   * A `tabindex` to place on the host before the mount, so a spec can prove
   * dispose restores the host's previous value instead of leaving the mount's.
   */
  readonly hostTabIndex?: string;
}

export interface HarnessReadOnlyRefusal {
  readonly code: string;
  readonly message: string;
}

export interface HarnessReadOnlyState {
  readonly containerId: string;
  readonly surfaceId: string;
  readonly editorName: string;
  readonly presentation: HarnessReadOnlyPresentation;
  readonly mounted: boolean;
  /** The controlled selection the surface currently renders. */
  readonly selection: AdapterSelection | null;
  /** Recorded `onSelectionChange` emissions, in order. */
  readonly selectionEvents: readonly (AdapterSelection | null)[];
  /** Recorded `onAnnotationClick` gestures (canonical span or stable id), in order. */
  readonly annotationEvents: readonly ReadOnlyAnnotationGesture[];
  /** Recorded refusals, in order. */
  readonly refusals: readonly HarnessReadOnlyRefusal[];
  /** Selection-layer groups the host currently renders. */
  readonly renderedSelectionLayers: number;
  /** Feature annotations the host currently renders. */
  readonly renderedFeatures: number;
  /** Annotation label texts the host currently renders. */
  readonly renderedLabels: number;
  /** True when the frozen input snapshot still equals its mount-time capture. */
  readonly inputSnapshotUnchanged: boolean;
}

export type HarnessReadOnlyDisposedOperation = "update" | "focus";

export interface HarnessReadOnlyDisposedProbe {
  readonly error: string | null;
  readonly message: string | null;
}

/** The host's tabindex and read-only markers as they stand after dispose. */
export interface HarnessReadOnlyRestoredHost {
  readonly tabindex: string | null;
  readonly surfaceId: string | undefined;
  readonly editorName: string | undefined;
  readonly presentation: string | undefined;
}

export interface HarnessApi {
  readonly ready: true;
  readonly provenance: HarnessProvenance;
  mount(request: HarnessMountRequest): HarnessMountResult;
  reproject(containerId: string): SurfaceState;
  setSelection(containerId: string, selection: AdapterSelection | null): void;
  setPanel(containerId: string, panel: OvePanel): SurfaceState;
  showAlignment(containerId: string, request: HarnessAlignmentRequest): HarnessAlignmentResult;
  alignmentState(containerId: string): HarnessAlignmentState;
  state(containerId: string): SurfaceState;
  readout(containerId: string): CoreSelectionReadout;
  annotationGeometry(containerId: string): HarnessAnnotationGeometry;
  coreDocument(containerId: string): MoleculeDocument;
  coreHistory(containerId: string): HarnessCoreHistory;
  coreSelection(containerId: string): {
    readonly documentId: string;
    readonly surfaceId: string;
    readonly spans: readonly {
      readonly kind: "range" | "caret";
      readonly start: number;
      readonly end: number;
    }[];
    readonly caret: number | null;
  };
  unmount(containerId: string): void;
  diagnostics(): readonly AdapterDiagnostic[];
  resetDiagnostics(): void;
  globalAuthorityPresent(): {
    readonly createVectorEditor: boolean;
    readonly externalAuthority: boolean;
  };
  documents(): Readonly<Record<HarnessFixture, MoleculeDocument>>;
  storeSnapshot(containerId: string): HarnessStoreSnapshot;
  attemptRawDocumentUpdate(containerId: string, sequence: string): HarnessStoreSnapshot;
  attemptVectorDocumentUpdate(containerId: string, sequence: string): HarnessStoreSnapshot;
  attemptThunkDocumentUpdate(containerId: string, sequence: string): HarnessStoreSnapshot;
  attemptUndo(containerId: string): HarnessStoreSnapshot;
  attemptRedo(containerId: string): HarnessStoreSnapshot;
  attemptThunkUndo(containerId: string): HarnessStoreSnapshot;
  attemptHistoryUpdate(containerId: string): HarnessStoreSnapshot;
  attemptOriginRotation(containerId: string, position: number): HarnessStoreSnapshot;
  attemptPartUpsert(containerId: string): HarnessStoreSnapshot;
  attemptAnnotationSnapshot(containerId: string): HarnessStoreSnapshot;
  attemptStaleCommand(containerId: string): HarnessStoreSnapshot;
  attemptInsert(containerId: string, position: number, residues: string): HarnessStoreSnapshot;
  attemptReplace(
    containerId: string,
    start: number,
    end: number,
    residues: string,
  ): HarnessStoreSnapshot;
  attemptFeatureUpsert(containerId: string, feature: Record<string, unknown>): HarnessStoreSnapshot;
  attemptFeatureDelete(containerId: string, ids: readonly string[]): HarnessStoreSnapshot;
  attemptPrimerUpsert(containerId: string, primer: Record<string, unknown>): HarnessStoreSnapshot;
  attemptTopology(containerId: string, circular: boolean): HarnessStoreSnapshot;
  probeAfterUnmount(containerId: string, operation: HarnessDisposedOperation): HarnessDisposedProbe;
  mountReadOnly(request: HarnessReadOnlyMountRequest): HarnessReadOnlyState;
  updateReadOnly(containerId: string, delta: ReadOnlySurfaceUpdate): HarnessReadOnlyState;
  focusReadOnly(containerId: string): boolean;
  unmountReadOnly(containerId: string): void;
  readOnlyState(containerId: string): HarnessReadOnlyState;
  clearReadOnlyEvents(containerId: string): void;
  probeReadOnlyAfterUnmount(
    containerId: string,
    operation: HarnessReadOnlyDisposedOperation,
  ): HarnessReadOnlyDisposedProbe;
  readOnlyRestoredHost(containerId: string): HarnessReadOnlyRestoredHost;
  workspaceSnapshot(): WorkspaceSnapshot;
  activateDocument(documentId: string): void;
  openDocument(documentId: string): void;
  closeDocument(documentId: string): void;
  workspaceSelection(documentId: string, surfaceId: string): HarnessWorkspaceSelection;
  shortcutPlatform(): ShortcutPlatform;
  shortcutEvents(): readonly HarnessShortcutRecord[];
  clearShortcutEvents(): void;
  setMenuOpen(open: boolean): void;
  setDialogOpen(open: boolean): void;
}

declare global {
  interface Window {
    __OVE_ADAPTER_HARNESS__?: HarnessApi;
  }
}
