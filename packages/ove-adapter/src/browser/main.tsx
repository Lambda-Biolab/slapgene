/**
 * Browser harness for the R2a command-sink proof. It is test scaffolding, not
 * the product shell: the product shell (R1a) owns application chrome and
 * routing.
 *
 * The harness builds one real `DocumentAuthority` for both fixtures and one
 * `DocumentSession` per document. Every mount of a document shares that
 * session, so two surfaces edit the same biology while keeping independent
 * selection. It never imports OVE itself.
 */
import type { MoleculeDocument } from "@slapgene/core";
import { DocumentAuthority, parseMoleculeDocument } from "@slapgene/core";
import type { AnyAction } from "redux";

import circularJson from "../../../core/test/fixtures/annotated-circular.document.json";
import linearJson from "../../../core/test/fixtures/annotated-linear.document.json";
import { alignmentRunFromTrace } from "../alignment.js";
import { selectionFromOve, type AdapterSelection } from "../coordinates.js";
import type { DocumentSession } from "../document-session.js";
import { projectDocument, type AdapterDiagnostic, type OveSequenceData } from "../projection.js";
import type { ReadOnlyAnnotationGesture } from "../read-only-gestures.js";
import { mountReadOnlySurface, type ReadOnlySurfaceHandle } from "../read-only-surface.js";
import type { CoreSelectionReadout } from "../readout.js";
import {
  isEditableTarget,
  routeShortcut,
  type ShortcutCommand,
  type ShortcutPlatform,
  type ShortcutRefusalReason,
  type ShortcutRouting,
  type ShortcutSelectionKind,
} from "../shortcuts.js";
import {
  mountOveSurface,
  type OvePanel,
  type OveSurfaceHandle,
  type SurfaceState,
} from "../surface.js";
import { getSurfaceStore } from "../testing.js";
import { DocumentWorkspace } from "../workspace.js";
import type {
  FixtureProvenance,
  HarnessAlignmentRequest,
  HarnessAlignmentResult,
  HarnessAlignmentState,
  HarnessAnnotationGeometry,
  HarnessApi,
  HarnessCoreHistory,
  HarnessDisposedOperation,
  HarnessDisposedProbe,
  HarnessFixture,
  HarnessMountRequest,
  HarnessMountResult,
  HarnessReadOnlyDisposedOperation,
  HarnessReadOnlyDisposedProbe,
  HarnessReadOnlyMountRequest,
  HarnessReadOnlyRefusal,
  HarnessReadOnlyRestoredHost,
  HarnessReadOnlyState,
  HarnessShortcutRecord,
  HarnessStoreSnapshot,
  HarnessWorkspaceSelection,
} from "./harness-types.js";
import "@blueprintjs/core/lib/css/blueprint.css";
import "@blueprintjs/icons/lib/css/blueprint-icons.css";
import "./harness.css";

interface MountedSurface {
  readonly fixture: HarnessFixture;
  readonly documentId: string;
  panel: OvePanel;
  readonly handle: OveSurfaceHandle;
  readonly section: HTMLElement;
  readonly identity: HTMLElement;
  readonly readout: HTMLElement;
  readonly detachWorkspace: () => void;
  readonly unsubscribe: () => void;
}

interface FixtureDocuments {
  readonly circular: MoleculeDocument;
  readonly linear: MoleculeDocument;
}

function parseFixture(input: unknown, fixture: HarnessFixture): MoleculeDocument {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`Fixture ${fixture} is not a document object`);
  }
  const parsed = parseMoleculeDocument({ ...(input as Record<string, unknown>) });
  if (!parsed.ok) {
    throw new Error(
      `Core rejected fixture ${fixture}: ${parsed.diagnostics.map((diagnostic) => diagnostic.code).join(", ")}`,
    );
  }
  return parsed.value;
}

const fixtureDocuments: FixtureDocuments = {
  circular: parseFixture(circularJson, "circular"),
  linear: parseFixture(linearJson, "linear"),
};

const authorityResult = DocumentAuthority.create([
  { document: fixtureDocuments.circular },
  { document: fixtureDocuments.linear },
]);
if (!authorityResult.ok) {
  throw new Error(
    `Core authority rejected the fixtures: ${authorityResult.diagnostics
      .map((diagnostic) => diagnostic.code)
      .join(", ")}`,
  );
}
const authority = authorityResult.value;

const mounted = new Map<string, MountedSurface>();
const unmounted = new Map<
  string,
  { readonly fixture: HarnessFixture; readonly handle: OveSurfaceHandle }
>();

interface MountedReadOnlySurface {
  readonly fixture: HarnessFixture;
  readonly documentId: string;
  readonly handle: ReadOnlySurfaceHandle;
  readonly host: HTMLElement;
  readonly section: HTMLElement;
  /** The frozen input snapshot and its mount-time capture, for equivalence. */
  readonly input: OveSequenceData;
  readonly inputCapture: string;
  /** The controlled selection the surface currently renders. */
  selection: AdapterSelection | null;
  readonly selectionEvents: (AdapterSelection | null)[];
  readonly annotationEvents: ReadOnlyAnnotationGesture[];
  readonly refusals: HarnessReadOnlyRefusal[];
}

const readOnlyMounted = new Map<string, MountedReadOnlySurface>();
const readOnlyUnmounted = new Map<string, ReadOnlySurfaceHandle>();
const readOnlyRestoredHosts = new Map<string, HarnessReadOnlyRestoredHost>();
const diagnostics: AdapterDiagnostic[] = [];
const shortcutLog: HarnessShortcutRecord[] = [];
let activeSurfaceId: string | null = null;
const stage = mustElement("stage");
const diagnosticsElement = mustElement("diagnostics");
const provenanceElement = mustElement("provenance");

const workspace = DocumentWorkspace.create({
  authority,
  onDiagnostic: (diagnostic) => {
    diagnostics.push(diagnostic);
    renderDiagnostics();
  },
});

function sessionFor(entry: MountedSurface): DocumentSession {
  return workspace.session(entry.documentId);
}

function mustElement(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Harness DOM is missing #${id}`);
  }
  return element;
}

function fixtureProvenance(fixture: HarnessFixture): FixtureProvenance {
  return __R1C_PROVENANCE__.fixtures[fixture];
}

function renderProvenance(): void {
  const provenance = __R1C_PROVENANCE__;
  provenanceElement.textContent = [
    `pinned OVE ${provenance.ovePin}`,
    `remote ${provenance.oveRemote}`,
    `circular fixture ${provenance.fixtures.circular.path} sha256=${provenance.fixtures.circular.sha256}`,
    `linear fixture ${provenance.fixtures.linear.path} sha256=${provenance.fixtures.linear.sha256}`,
    `primer fixture ${provenance.primerFixture.path} sha256=${provenance.primerFixture.sha256}`,
    `react ${provenance.reactVersion}`,
  ].join("\n");
  provenanceElement.dataset["ovePin"] = provenance.ovePin;
  provenanceElement.dataset["circularSha256"] = provenance.fixtures.circular.sha256;
  provenanceElement.dataset["linearSha256"] = provenance.fixtures.linear.sha256;
  provenanceElement.dataset["primerSha256"] = provenance.primerFixture.sha256;
}

function renderDiagnostics(): void {
  diagnosticsElement.textContent = diagnostics.length
    ? diagnostics
        .map((diagnostic) => `${diagnostic.severity}: ${diagnostic.code} ${diagnostic.message}`)
        .join("\n")
    : "no adapter diagnostics";
}

function updateIdentity(containerId: string): void {
  const entry = mounted.get(containerId);
  if (!entry) {
    return;
  }
  const state = entry.handle.getState();
  const historyEvents = state.historyEvents === null ? "none" : String(state.historyEvents);
  entry.identity.textContent = [
    `documentId: ${state.documentId}`,
    `surfaceId: ${state.surfaceId}`,
    `editorName: ${state.editorName}`,
    `panel: ${state.panel}`,
    `revision: ${state.revision}`,
    `historyEvents: ${historyEvents}`,
    `canUndo: ${String(state.canUndo)}`,
    `canRedo: ${String(state.canRedo)}`,
    `featureIds: ${state.featureIds.join(", ")}`,
    `primerIds: ${state.primerIds.join(", ") || "(none)"}`,
    `translationIds: ${state.translationIds.join(", ") || "(none)"}`,
    `selection: ${state.selection ? JSON.stringify(state.selection) : "none"}`,
    `coreSelection: ${JSON.stringify(state.coreSelection)}`,
    `readout: ${state.readout.label}`,
    `blockedMutations: ${state.blockedMutations.join(", ") || "(none)"}`,
  ].join("\n");
  entry.identity.dataset["documentId"] = state.documentId;
  entry.identity.dataset["surfaceId"] = state.surfaceId;
  entry.identity.dataset["revision"] = String(state.revision);
  entry.identity.dataset["historyEvents"] = historyEvents;
  entry.identity.dataset["canUndo"] = String(state.canUndo);
  entry.identity.dataset["canRedo"] = String(state.canRedo);
  entry.identity.dataset["featureIds"] = state.featureIds.join(",");
  entry.identity.dataset["primerIds"] = state.primerIds.join(",");
  entry.identity.dataset["translationIds"] = state.translationIds.join(",");
  entry.identity.dataset["selection"] = state.selection ? JSON.stringify(state.selection) : "";
  entry.identity.dataset["coreSelection"] = JSON.stringify(state.coreSelection);
  entry.identity.dataset["readout"] = state.readout.label;
  entry.section.dataset["documentId"] = state.documentId;
  entry.section.dataset["surfaceId"] = state.surfaceId;
  entry.section.dataset["revision"] = String(state.revision);
  updateReadout(entry);
}

/**
 * Render the status read-out from the adapter state that is derived from core
 * selection. The element never reads OVE's selectionLayer.
 */
function updateReadout(entry: MountedSurface): void {
  const readout = entry.handle.getState().readout;
  entry.readout.textContent = readout.label;
  entry.readout.dataset["kind"] = readout.kind;
  entry.readout.dataset["length"] = String(readout.length);
  entry.readout.dataset["start"] = readout.start === null ? "" : String(readout.start);
  entry.readout.dataset["end"] = readout.end === null ? "" : String(readout.end);
  entry.readout.dataset["gcPercent"] = readout.gcPercent === null ? "" : String(readout.gcPercent);
  entry.readout.dataset["caret"] = readout.caret === null ? "" : String(readout.caret);
  entry.readout.dataset["source"] = "core-selection";
}

function mount(request: HarnessMountRequest): HarnessMountResult {
  if (mounted.has(request.containerId)) {
    throw new Error(`Surface ${request.containerId} is already mounted`);
  }
  const fixture = fixtureDocuments[request.fixture];
  if (!fixture) {
    throw new Error(`Unknown fixture ${String(request.fixture)}`);
  }
  if (fixture.documentId !== request.documentId) {
    throw new Error(
      `Mount documentId ${request.documentId} does not match fixture ${fixture.documentId}`,
    );
  }
  const session = workspace.session(request.documentId);

  const section = document.createElement("section");
  section.className = "surface-card";
  section.id = `card-${request.containerId}`;
  section.dataset["containerId"] = request.containerId;
  section.dataset["fixture"] = request.fixture;
  section.dataset["panel"] = request.panel;

  const heading = document.createElement("h2");
  heading.textContent = `${request.fixture} · ${request.panel}`;
  const identity = document.createElement("div");
  identity.className = "identity";
  identity.id = `identity-${request.containerId}`;
  identity.dataset["testid"] = "identity";
  const readout = document.createElement("div");
  readout.className = "readout";
  readout.id = `readout-${request.containerId}`;
  readout.dataset["testid"] = "readout";

  const host = document.createElement("div");
  host.className = "ove-host";
  host.id = request.containerId;
  host.dataset["testid"] = "ove-host";

  section.append(heading, identity, readout, host);
  stage.append(section);

  const handle = mountOveSurface(host, {
    session,
    documentId: request.documentId,
    surfaceId: request.surfaceId,
    panel: request.panel,
    onDiagnostic: (diagnostic) => {
      diagnostics.push(diagnostic);
      renderDiagnostics();
    },
  });

  const detachWorkspace = workspace.attachSurface({
    documentId: request.documentId,
    surfaceId: request.surfaceId,
    dispose: () => disposeSurface(request.containerId),
  });
  const store = getSurfaceStore(handle);
  const unsubscribe = store
    ? store.subscribe(() => {
        if (mounted.get(request.containerId)?.handle === handle) {
          updateIdentity(request.containerId);
        }
      })
    : (): void => {};
  mounted.set(request.containerId, {
    fixture: request.fixture,
    documentId: request.documentId,
    panel: request.panel,
    handle,
    section,
    identity,
    readout,
    detachWorkspace,
    unsubscribe,
  });

  section.addEventListener("focusin", () => {
    activeSurfaceId = request.surfaceId;
    workspace.activate(request.documentId);
    refreshIdentities();
  });
  section.addEventListener("pointerdown", () => {
    activeSurfaceId = request.surfaceId;
    workspace.activate(request.documentId);
    refreshIdentities();
  });

  updateIdentity(request.containerId);
  return {
    containerId: request.containerId,
    documentId: request.documentId,
    surfaceId: request.surfaceId,
    editorName: handle.editorName,
    panel: request.panel,
    revision: session.document().revision,
    fixture: request.fixture,
    fixtureSha256: fixtureProvenance(request.fixture).sha256,
  };
}

function mustMounted(containerId: string): MountedSurface {
  const entry = mounted.get(containerId);
  if (!entry) {
    throw new Error(`Surface ${containerId} is not mounted`);
  }
  return entry;
}

function reproject(containerId: string): SurfaceState {
  const entry = mustMounted(containerId);
  entry.handle.project();
  updateIdentity(containerId);
  return entry.handle.getState();
}

function setSelection(containerId: string, selection: AdapterSelection | null): void {
  const entry = mustMounted(containerId);
  entry.handle.setViewSelection(selection);
  updateIdentity(containerId);
}

function setPanel(containerId: string, panel: OvePanel): SurfaceState {
  const entry = mustMounted(containerId);
  entry.handle.setPanel(panel);
  entry.panel = panel;
  entry.section.dataset["panel"] = panel;
  const heading = entry.section.querySelector("h2");
  if (heading) {
    heading.textContent = `${entry.fixture} · ${panel}`;
  }
  updateIdentity(containerId);
  return entry.handle.getState();
}

function readout(containerId: string): CoreSelectionReadout {
  return mustMounted(containerId).handle.getState().readout;
}

/**
 * Project a harness-supplied read onto one fixture and open OVE's own
 * alignment view through the adapter handle. The harness never aligns; the
 * request already carries the gapped strings a real pairwise-alignment call
 * would return, so the same projection path the desktop shell uses is the one
 * under test.
 */
function showAlignment(
  containerId: string,
  request: HarnessAlignmentRequest,
): HarnessAlignmentResult {
  const entry = mustMounted(containerId);
  const reference = fixtureDocuments[request.reference];
  if (reference === undefined) {
    throw new Error(`Unknown fixture ${String(request.reference)}`);
  }
  const projected = alignmentRunFromTrace({
    runId: request.runId,
    reference,
    surfaceId: entry.handle.surfaceId,
    trace: { ...request.read, traceName: request.readName },
  });
  if (!projected.ok) {
    return { ok: false, code: projected.code, message: projected.message };
  }
  entry.handle.showAlignment(projected.run);
  updateIdentity(containerId);
  return { ok: true, code: null, message: null };
}

interface HarnessPanelEntryState {
  readonly id: string;
  readonly type?: string;
  readonly active?: boolean;
  readonly name?: string;
}

interface HarnessAlignmentRecordState {
  readonly hasError?: unknown;
  readonly name?: string;
  readonly alignmentTracks?: readonly {
    readonly alignmentData?: { readonly sequence?: string; readonly name?: string };
  }[];
}

/** The live OVE state for `showAlignment`: panels, run records and core facts. */
function alignmentState(containerId: string): HarnessAlignmentState {
  const entry = mustMounted(containerId);
  const store = getSurfaceStore(entry.handle);
  if (!store) {
    throw new Error(`Surface ${entry.handle.surfaceId} has no registered store`);
  }
  type VectorEditorState = Readonly<Record<string, unknown>> & {
    readonly __allEditorsOptions?: {
      readonly alignments?: Readonly<Record<string, HarnessAlignmentRecordState>>;
    };
  };
  const root = store.getState() as { readonly VectorEditor?: VectorEditorState };
  const editor = root.VectorEditor?.[entry.handle.editorName] as
    | { readonly panelsShown?: readonly (readonly HarnessPanelEntryState[])[] }
    | undefined;
  const groups = editor?.panelsShown ?? [];
  const alignments = root.VectorEditor?.__allEditorsOptions?.alignments ?? {};
  const records = Object.values(alignments);
  const tracks = records.flatMap((record) => record.alignmentTracks ?? []);
  const hasError = records
    .map((record) => record.hasError)
    .find((value): value is string => typeof value === "string");
  const surfaceState = entry.handle.getState();
  return {
    panelIds: groups.flatMap((group) => group.map((panel) => panel.id)),
    activePanelIds: groups.flatMap((group) =>
      group.filter((panel) => panel.active === true).map((panel) => panel.id),
    ),
    alignmentIds: Object.keys(alignments),
    trackNames: tracks.map((track) => track.alignmentData?.name ?? ""),
    gappedLengths: tracks.map((track) => (track.alignmentData?.sequence ?? "").length),
    hasError: hasError ?? null,
    revision: surfaceState.revision,
    historyEvents: surfaceState.historyEvents,
  };
}

function annotationValues(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
    );
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value as Record<string, unknown>).filter(
      (item): item is Record<string, unknown> => typeof item === "object" && item !== null,
    );
  }
  return [];
}

function numberField(annotation: Record<string, unknown>, key: string): number {
  const value = annotation[key];
  return typeof value === "number" ? value : 0;
}

function stringField(annotation: Record<string, unknown>, key: string): string {
  const value = annotation[key];
  return typeof value === "string" ? value : "";
}

/**
 * The geometry OVE actually holds after the adapter projection: inclusive
 * ranges, resolved strand, location members and the derived amino-acid count.
 * Tests assert this rendered state, not the raw core fixture.
 */
function annotationGeometry(containerId: string): HarnessAnnotationGeometry {
  const entry = mustMounted(containerId);
  const sequenceData = editorStateOf(entry)?.sequenceData ?? {};
  const features = annotationValues(sequenceData.features).map((annotation) => {
    const locations = annotation.locations;
    return {
      id: stringField(annotation, "id"),
      name: stringField(annotation, "name"),
      type: stringField(annotation, "type"),
      start: numberField(annotation, "start"),
      end: numberField(annotation, "end"),
      forward: annotation.forward === true,
      strand: annotation.strand === -1 ? (-1 as const) : (1 as const),
      locations: Array.isArray(locations)
        ? locations.map((location) => {
            const record = location as Record<string, unknown>;
            return { start: numberField(record, "start"), end: numberField(record, "end") };
          })
        : null,
    };
  });
  const primers = annotationValues(sequenceData.primers).map((annotation) => ({
    id: stringField(annotation, "id"),
    name: stringField(annotation, "name"),
    start: numberField(annotation, "start"),
    end: numberField(annotation, "end"),
    forward: annotation.forward === true,
    strand: annotation.strand === -1 ? (-1 as const) : (1 as const),
  }));
  const translations = annotationValues(sequenceData.translations).map((annotation) => {
    const aminoAcids = Array.isArray(annotation.aminoAcids) ? annotation.aminoAcids : [];
    return {
      id: stringField(annotation, "id"),
      start: numberField(annotation, "start"),
      end: numberField(annotation, "end"),
      forward: annotation.forward === true,
      strand: annotation.strand === -1 ? (-1 as const) : (1 as const),
      aminoAcidSlots: aminoAcids.length,
      codonCount: Math.floor(aminoAcids.length / 3),
    };
  });
  return { features, primers, translations };
}

function state(containerId: string): SurfaceState {
  return mustMounted(containerId).handle.getState();
}

function coreDocument(containerId: string): MoleculeDocument {
  return sessionFor(mustMounted(containerId)).document();
}

function coreHistory(containerId: string): HarnessCoreHistory {
  const session = sessionFor(mustMounted(containerId));
  const history = session.history();
  return {
    documentId: session.documentId,
    revision: session.document().revision,
    hasHistory: history !== null,
    eventCount: history?.events.length ?? 0,
    branchCount: history?.branches.length ?? 0,
    currentEventId: history?.currentEventId ?? null,
    currentBranchId: history?.currentBranchId ?? null,
    canUndo: session.canUndo(),
    canRedo: session.canRedo(),
  };
}

function coreSelection(containerId: string): {
  readonly documentId: string;
  readonly surfaceId: string;
  readonly spans: readonly {
    readonly kind: "range" | "caret";
    readonly start: number;
    readonly end: number;
  }[];
  readonly caret: number | null;
} {
  const entry = mustMounted(containerId);
  const selection = sessionFor(entry).selection(entry.handle.surfaceId);
  return {
    documentId: selection.documentId,
    surfaceId: selection.surfaceId,
    spans: selection.spans,
    caret: selection.caret,
  };
}

function editorStateOf(entry: MountedSurface):
  | {
      readonly sequenceData?: {
        readonly sequence?: string;
        readonly size?: number;
        readonly circular?: boolean;
        readonly features?: unknown;
        readonly primers?: unknown;
        readonly [key: string]: unknown;
      };
      readonly sequenceDataHistory?: {
        readonly past?: readonly unknown[];
        readonly future?: readonly unknown[];
      };
      readonly selectionLayer?: { readonly start: number; readonly end: number };
      readonly caretPosition?: number;
    }
  | undefined {
  const store = getSurfaceStore(entry.handle);
  if (!store) {
    throw new Error(`Surface ${entry.handle.surfaceId} has no registered store`);
  }
  const state = store.getState() as {
    readonly VectorEditor?: Readonly<Record<string, ReturnType<typeof editorStateOf>>>;
  };
  const vectorEditor = state.VectorEditor;
  return vectorEditor?.[entry.handle.editorName];
}

function biologyOf(entry: MountedSurface): Record<string, unknown> {
  const sequenceData = editorStateOf(entry)?.sequenceData ?? {};
  return { ...sequenceData };
}

function objectKeys(value: unknown): string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

function snapshotSelection(
  editorState: ReturnType<typeof editorStateOf>,
  document: MoleculeDocument,
): AdapterSelection | null {
  const selectionLayer = editorState?.selectionLayer;
  const caretPosition = editorState?.caretPosition;
  if (selectionLayer === undefined || selectionLayer === null) {
    return null;
  }
  if (typeof caretPosition !== "number") {
    return null;
  }
  try {
    return selectionFromOve(
      { selectionLayer, caretPosition },
      document.residues.length,
      document.topology,
    );
  } catch {
    return null;
  }
}

function snapshotBiology(sequenceData: {
  readonly sequence?: string;
  readonly size?: number;
  readonly circular?: boolean;
  readonly features?: unknown;
  readonly primers?: unknown;
}): {
  readonly sequence: string;
  readonly size: number;
  readonly circular: boolean;
  readonly featureIds: string[];
  readonly primerIds: string[];
} {
  return {
    sequence: String(sequenceData.sequence ?? ""),
    size: Number(sequenceData.size ?? 0),
    circular: Boolean(sequenceData.circular),
    featureIds: objectKeys(sequenceData.features),
    primerIds: objectKeys(sequenceData.primers),
  };
}

function snapshotHistory(editorState: ReturnType<typeof editorStateOf>): {
  readonly historyPast: number;
  readonly historyFuture: number;
} {
  return {
    historyPast: editorState?.sequenceDataHistory?.past?.length ?? 0,
    historyFuture: editorState?.sequenceDataHistory?.future?.length ?? 0,
  };
}

function storeSnapshot(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  const session = sessionFor(entry);
  const state = entry.handle.getState();
  const editorState = editorStateOf(entry);
  const document = session.document();
  return {
    containerId,
    ...snapshotBiology(editorState?.sequenceData ?? {}),
    ...snapshotHistory(editorState),
    selection: snapshotSelection(editorState, document),
    coreRevision: document.revision,
    coreHistoryEvents: session.history()?.events.length ?? null,
    coreCanUndo: session.canUndo(),
    coreCanRedo: session.canRedo(),
    blockedMutations: state.blockedMutations,
  };
}

function dispatchFor(containerId: string, action: AnyAction): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  const store = getSurfaceStore(entry.handle);
  if (!store) {
    throw new Error(`Surface ${entry.handle.surfaceId} has no registered store`);
  }
  store.dispatch(action);
  updateIdentity(containerId);
  return storeSnapshot(containerId);
}

function mutatedPayload(entry: MountedSurface, sequence: string): Record<string, unknown> {
  return { ...biologyOf(entry), sequence, size: sequence.length };
}

function attemptRawDocumentUpdate(containerId: string, sequence: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "SEQUENCE_DATA_UPDATE",
    payload: mutatedPayload(entry, sequence),
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptVectorDocumentUpdate(containerId: string, sequence: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "VECTOR_EDITOR_UPDATE",
    payload: { sequenceData: mutatedPayload(entry, sequence) },
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptThunkDocumentUpdate(containerId: string, sequence: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  const store = getSurfaceStore(entry.handle);
  if (!store) {
    throw new Error(`Surface ${entry.handle.surfaceId} has no registered store`);
  }
  const payload = mutatedPayload(entry, sequence);
  const editorName = entry.handle.editorName;
  const thunk = (dispatch: (action: AnyAction) => unknown): void => {
    dispatch({ type: "SEQUENCE_DATA_UPDATE", payload, meta: { editorName } });
    dispatch({
      type: "VECTOR_EDITOR_UPDATE",
      payload: { sequenceData: payload },
      meta: { editorName },
    });
  };
  store.dispatch(thunk as unknown as AnyAction);
  updateIdentity(containerId);
  return storeSnapshot(containerId);
}

function attemptUndo(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "VE_UNDO",
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptRedo(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "VE_REDO",
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptThunkUndo(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  const store = getSurfaceStore(entry.handle);
  if (!store) {
    throw new Error(`Surface ${entry.handle.surfaceId} has no registered store`);
  }
  const editorName = entry.handle.editorName;
  const thunk = (dispatch: (action: AnyAction) => unknown): void => {
    dispatch({ type: "VE_UNDO", meta: { editorName } });
  };
  store.dispatch(thunk as unknown as AnyAction);
  updateIdentity(containerId);
  return storeSnapshot(containerId);
}

function attemptHistoryUpdate(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "VECTOR_EDITOR_UPDATE",
    payload: {
      sequenceDataHistory: {
        past: [
          {
            sequenceData: { sequence: "HISTORY-INJECTED" },
            selectionLayer: { start: -1, end: -1 },
            caretPosition: -1,
          },
        ],
        future: [],
      },
    },
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptOriginRotation(containerId: string, position: number): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "SET_ORIGIN",
    payload: { new_origin: position },
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptPartUpsert(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "UPSERT_PART",
    payload: { id: "part-1", name: "part", start: 0, end: 4 },
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptAnnotationSnapshot(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  const payload = biologyOf(entry);
  const features = (payload["features"] ?? {}) as Record<string, unknown>;
  const first = Object.values(features)[0] as Record<string, unknown> | undefined;
  if (first && typeof first === "object") {
    first["name"] = "renamed locally";
  }
  return dispatchFor(containerId, {
    type: "SEQUENCE_DATA_UPDATE",
    payload,
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptStaleCommand(containerId: string): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  const document = sessionFor(entry).document();
  entry.handle.submitCommand({
    schemaVersion: 1,
    commandId: `${entry.handle.surfaceId}-stale-command`,
    documentId: document.documentId,
    surfaceId: entry.handle.surfaceId,
    transactionId: `${entry.handle.surfaceId}-stale-transaction`,
    baseRevision: Math.max(0, document.revision - 1),
    scope: "mutation",
    operation: { kind: "insert", at: { kind: "caret", start: 0, end: 0 }, residues: "A" },
  });
  updateIdentity(containerId);
  return storeSnapshot(containerId);
}

function attemptInsert(
  containerId: string,
  position: number,
  residues: string,
): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "ADD_BPS",
    payload: { position, residues },
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptReplace(
  containerId: string,
  start: number,
  end: number,
  residues: string,
): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "REPLACE_BPS",
    payload: { start, end, replacement: residues },
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptFeatureUpsert(
  containerId: string,
  feature: Record<string, unknown>,
): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "UPSERT_FEATURE",
    payload: feature,
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptFeatureDelete(containerId: string, ids: readonly string[]): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "DELETE_FEATURE",
    payload: [...ids],
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptPrimerUpsert(
  containerId: string,
  primer: Record<string, unknown>,
): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "UPSERT_PRIMER",
    payload: primer,
    meta: { editorName: entry.handle.editorName },
  });
}

function attemptTopology(containerId: string, circular: boolean): HarnessStoreSnapshot {
  const entry = mustMounted(containerId);
  return dispatchFor(containerId, {
    type: "UPDATE_CIRCULAR",
    payload: circular,
    meta: { editorName: entry.handle.editorName },
  });
}

function probeAfterUnmount(
  containerId: string,
  operation: HarnessDisposedOperation,
): HarnessDisposedProbe {
  const entry = unmounted.get(containerId);
  if (!entry) {
    throw new Error(`Surface ${containerId} was not unmounted in this page`);
  }
  try {
    if (operation === "project") {
      entry.handle.project();
    } else if (operation === "setViewSelection") {
      entry.handle.setViewSelection(null);
    } else if (operation === "submitCommand") {
      entry.handle.submitCommand({});
    } else if (operation === "undo") {
      entry.handle.undo();
    } else {
      entry.handle.getState();
    }
    return { error: null, code: null, message: null };
  } catch (error) {
    const typed = error as {
      readonly name?: string;
      readonly code?: string;
      readonly message?: string;
    };
    return {
      error: typed.name ?? "Error",
      code: typed.code ?? null,
      message: typed.message ?? "",
    };
  }
}

function disposeSurface(containerId: string): void {
  const entry = mounted.get(containerId);
  if (!entry) {
    return;
  }
  entry.unsubscribe();
  entry.handle.unmount();
  entry.section.remove();
  mounted.delete(containerId);
  unmounted.set(containerId, { fixture: entry.fixture, handle: entry.handle });
  if (activeSurfaceId === entry.handle.surfaceId) {
    activeSurfaceId = null;
  }
}

function refreshIdentities(): void {
  for (const containerId of mounted.keys()) {
    updateIdentity(containerId);
  }
}

const READ_ONLY_OPTIONAL_PROPS = [
  "orientation",
  "selection",
  "highlightLayers",
  "display",
  "passive",
  "fullOuterAnnotationLabels",
  "annotationVisibility",
  "annotationLabelVisibility",
  "selectionLayers",
  "searchLayers",
] as const;

/** The optional presentation fields a read-only mount request carries through. */
function readOnlyOptionalProps(request: HarnessReadOnlyMountRequest): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const key of READ_ONLY_OPTIONAL_PROPS) {
    const value = request[key];
    if (value !== undefined) props[key] = value;
  }
  return props;
}

/**
 * The CU01 read-only boundary. Each mount projects its fixture snapshot once,
 * renders it through `mountReadOnlySurface` in its own store, and records the
 * events the surface reports. The harness never issues a document command for
 * a read-only mount: there is no sink and no session binding, so the core
 * document and History are untouched by construction and the spec proves it.
 */
function mountReadOnly(request: HarnessReadOnlyMountRequest): HarnessReadOnlyState {
  if (readOnlyMounted.has(request.containerId)) {
    throw new Error(`Read-only surface ${request.containerId} is already mounted`);
  }
  const fixture = fixtureDocuments[request.fixture];
  if (!fixture) {
    throw new Error(`Unknown fixture ${String(request.fixture)}`);
  }
  if (fixture.documentId !== request.documentId) {
    throw new Error(
      `Mount documentId ${request.documentId} does not match fixture ${fixture.documentId}`,
    );
  }
  const projected = projectDocument(fixture, { surfaceId: request.surfaceId });
  const input = projected.sequenceData;

  const section = document.createElement("section");
  section.className = "surface-card";
  section.id = `card-${request.containerId}`;
  section.dataset["containerId"] = request.containerId;
  section.dataset["fixture"] = request.fixture;
  section.dataset["presentation"] = request.presentation;

  const heading = document.createElement("h2");
  heading.textContent = `${request.fixture} · read-only ${request.presentation}`;
  const host = document.createElement("div");
  host.className = "ove-host";
  host.id = request.containerId;
  host.dataset["testid"] = "ove-readonly-host";
  // Reason: a spec can pre-place a tabindex so dispose has a previous value to
  // restore; the mount captures it before it applies its own.
  if (request.hostTabIndex !== undefined) host.setAttribute("tabindex", request.hostTabIndex);
  section.append(heading, host);
  stage.append(section);

  const selectionEvents: (AdapterSelection | null)[] = [];
  const annotationEvents: ReadOnlyAnnotationGesture[] = [];
  const refusals: HarnessReadOnlyRefusal[] = [];
  const handle = mountReadOnlySurface(host, {
    surfaceId: request.surfaceId,
    presentation: request.presentation,
    sequenceData: input,
    width: request.width,
    height: request.height,
    ...readOnlyOptionalProps(request),
    onSelectionChange: (selection) => {
      selectionEvents.push(selection);
    },
    onAnnotationClick: (gesture) => {
      annotationEvents.push(gesture);
    },
    onGestureRefusal: (refusal) => {
      refusals.push(refusal);
    },
  });

  readOnlyMounted.set(request.containerId, {
    fixture: request.fixture,
    documentId: request.documentId,
    handle,
    host,
    section,
    input,
    inputCapture: JSON.stringify(input),
    selection: request.selection ?? null,
    selectionEvents,
    annotationEvents,
    refusals,
  });
  return readOnlyState(request.containerId);
}

function mustReadOnlyMounted(containerId: string): MountedReadOnlySurface {
  const entry = readOnlyMounted.get(containerId);
  if (!entry) {
    throw new Error(`Read-only surface ${containerId} is not mounted`);
  }
  return entry;
}

function readOnlyState(containerId: string): HarnessReadOnlyState {
  const entry = mustReadOnlyMounted(containerId);
  return {
    containerId,
    surfaceId: entry.handle.surfaceId,
    editorName: entry.handle.editorName,
    presentation: entry.handle.presentation,
    mounted: true,
    selection: entry.selection,
    selectionEvents: [...entry.selectionEvents],
    annotationEvents: [...entry.annotationEvents],
    refusals: entry.refusals.map((refusal) => ({ ...refusal })),
    renderedSelectionLayers: entry.host.querySelectorAll(".veSelectionLayer").length,
    renderedFeatures: entry.host.querySelectorAll(".veRowViewFeature").length,
    renderedLabels: entry.host.querySelectorAll(".veLabelText").length,
    inputSnapshotUnchanged: JSON.stringify(entry.input) === entry.inputCapture,
  };
}

function updateReadOnly(
  containerId: string,
  delta: Parameters<ReadOnlySurfaceHandle["update"]>[0],
): HarnessReadOnlyState {
  const entry = mustReadOnlyMounted(containerId);
  entry.handle.update(delta);
  if (delta.selection !== undefined) {
    entry.selection = delta.selection;
  }
  return readOnlyState(containerId);
}

function focusReadOnly(containerId: string): boolean {
  return mustReadOnlyMounted(containerId).handle.focus();
}

function unmountReadOnly(containerId: string): void {
  const entry = readOnlyMounted.get(containerId);
  if (!entry) {
    return;
  }
  entry.handle.unmount();
  // Reason: captured after the handle restores the host, before the section is
  // removed, so a spec can prove dispose put the host's prior values back.
  readOnlyRestoredHosts.set(containerId, {
    tabindex: entry.host.getAttribute("tabindex"),
    surfaceId: entry.host.dataset["oveReadOnlySurfaceId"],
    editorName: entry.host.dataset["oveReadOnlyEditorName"],
    presentation: entry.host.dataset["oveReadOnlyPresentation"],
  });
  entry.section.remove();
  readOnlyMounted.delete(containerId);
  readOnlyUnmounted.set(containerId, entry.handle);
}

function readOnlyRestoredHost(containerId: string): HarnessReadOnlyRestoredHost {
  const restored = readOnlyRestoredHosts.get(containerId);
  if (!restored) {
    throw new Error(`Read-only surface ${containerId} was not unmounted in this page`);
  }
  return { ...restored };
}

function probeReadOnlyAfterUnmount(
  containerId: string,
  operation: HarnessReadOnlyDisposedOperation,
): HarnessReadOnlyDisposedProbe {
  const handle = readOnlyUnmounted.get(containerId);
  if (!handle) {
    throw new Error(`Read-only surface ${containerId} was not unmounted in this page`);
  }
  try {
    if (operation === "update") {
      handle.update({ selection: null });
    } else {
      handle.focus();
    }
    return { error: null, message: null };
  } catch (error) {
    const typed = error as { readonly name?: string; readonly message?: string };
    return { error: typed.name ?? "Error", message: typed.message ?? "" };
  }
}

function clearReadOnlyEvents(containerId: string): void {
  const entry = mustReadOnlyMounted(containerId);
  entry.selectionEvents.length = 0;
  entry.annotationEvents.length = 0;
  entry.refusals.length = 0;
}

function unmount(containerId: string): void {
  const entry = mounted.get(containerId);
  if (!entry) {
    return;
  }
  entry.detachWorkspace();
  disposeSurface(containerId);
}

function detectPlatform(): ShortcutPlatform {
  const agent = navigator.userAgent;
  if (/Mac/iu.test(agent)) {
    return "mac";
  }
  if (/Win/iu.test(agent)) {
    return "windows";
  }
  return "linux";
}

function editableOf(target: Element | null): boolean {
  if (target === null) {
    return false;
  }
  const element = target as HTMLElement & {
    readonly type?: string;
    readonly readOnly?: boolean;
    readonly disabled?: boolean;
  };
  const role = element.getAttribute("role");
  return isEditableTarget({
    tagName: element.tagName,
    isContentEditable: element.isContentEditable,
    ...(typeof element.type === "string" ? { type: element.type } : {}),
    ...(typeof element.readOnly === "boolean" ? { readOnly: element.readOnly } : {}),
    ...(typeof element.disabled === "boolean" ? { disabled: element.disabled } : {}),
    ...(role === null ? {} : { role }),
  });
}

function selectionKindFor(documentId: string, surfaceId: string): ShortcutSelectionKind {
  const selection = workspace.selection(documentId, surfaceId);
  if (selection.spans.some((span) => span.kind === "range" && span.end > span.start)) {
    return "range";
  }
  if (selection.caret !== null) {
    return "caret";
  }
  return "none";
}

function surfaceFromCard(target: Element | null): string | null {
  const card = target?.closest<HTMLElement>("section.surface-card") ?? null;
  return card?.dataset["surfaceId"] ?? null;
}

function isSurfaceOfDocument(surfaceId: string, documentId: string): boolean {
  return mounted.get(surfaceId)?.documentId === documentId;
}

function surfaceForEvent(target: Element | null, documentId: string | null): string | null {
  if (documentId === null) {
    return null;
  }
  const fromCard = surfaceFromCard(target);
  if (fromCard !== null && isSurfaceOfDocument(fromCard, documentId)) {
    return fromCard;
  }
  if (activeSurfaceId !== null && isSurfaceOfDocument(activeSurfaceId, documentId)) {
    return activeSurfaceId;
  }
  return firstSurfaceOfDocument(documentId);
}

function firstSurfaceOfDocument(documentId: string): string | null {
  for (const entry of mounted.values()) {
    if (entry.documentId === documentId) {
      return entry.handle.surfaceId;
    }
  }
  return null;
}

function reportShortcutReason(
  code: string,
  message: string,
  documentId: string | null,
  surfaceId: string | null,
): void {
  diagnostics.push({
    code,
    severity: "warning",
    message,
    documentId: documentId ?? "",
    ...(surfaceId === null ? {} : { surfaceId }),
  });
  renderDiagnostics();
}

function surfaceHandleFor(documentId: string, surfaceId: string): OveSurfaceHandle | null {
  for (const entry of mounted.values()) {
    if (entry.documentId === documentId && entry.handle.surfaceId === surfaceId) {
      return entry.handle;
    }
  }
  return null;
}

interface ShortcutExecution {
  readonly executed: string | null;
  readonly status: string | null;
}

type ShortcutExecutor = (
  documentId: string,
  surfaceId: string | null,
  handle: OveSurfaceHandle | null,
) => ShortcutExecution;

const NOT_EXECUTED: ShortcutExecution = { executed: null, status: null };

function undoShortcut(documentId: string): ShortcutExecution {
  const result = workspace.undo(documentId);
  return { executed: "undo", status: result.status };
}

function redoShortcut(documentId: string): ShortcutExecution {
  const result = workspace.redo(documentId);
  return { executed: "redo", status: result.status };
}

function selectAllShortcut(
  documentId: string,
  surfaceId: string | null,
  handle: OveSurfaceHandle | null,
): ShortcutExecution {
  if (handle === null) {
    reportShortcutReason(
      "shortcut.surface-required",
      "select-all requires a mounted surface for the addressed document",
      documentId,
      surfaceId,
    );
    return NOT_EXECUTED;
  }
  const length = workspace.document(documentId).residues.length;
  handle.setViewSelection({
    kind: "ranges",
    spans: [{ kind: "range", start: 0, end: length }],
  });
  return { executed: "select-all", status: "accepted" };
}

function deleteShortcut(documentId: string, surfaceId: string | null): ShortcutExecution {
  if (surfaceId === null) {
    reportShortcutReason(
      "shortcut.surface-required",
      "delete requires an addressed surface",
      documentId,
      null,
    );
    return NOT_EXECUTED;
  }
  const selection = workspace.selection(documentId, surfaceId);
  const ranges = selection.spans.filter((span) => span.kind === "range");
  const span = ranges.length === 1 ? ranges[0] : undefined;
  if (span === undefined) {
    reportShortcutReason(
      "shortcut.selection-unsupported",
      "delete supports exactly one contiguous residue range",
      documentId,
      surfaceId,
    );
    return NOT_EXECUTED;
  }
  const result = workspace.submitOperation(documentId, surfaceId, {
    kind: "delete",
    span,
  });
  return { executed: "delete", status: result.status };
}

function insertAnchorShortcut(
  documentId: string,
  surfaceId: string | null,
  handle: OveSurfaceHandle | null,
): ShortcutExecution {
  if (surfaceId === null || handle === null) {
    reportShortcutReason(
      "shortcut.surface-required",
      "insert-anchor requires an addressed surface",
      documentId,
      surfaceId,
    );
    return NOT_EXECUTED;
  }
  const selection = workspace.selection(documentId, surfaceId);
  const last = selection.spans[selection.spans.length - 1];
  const position = selection.caret ?? last?.start ?? 0;
  handle.setViewSelection({ kind: "caret", position });
  return { executed: "insert-anchor", status: "accepted" };
}

function copyShortcut(): ShortcutExecution {
  // The harness proves routing and guards; it does not claim an OS clipboard
  // implementation.
  return { executed: "copy", status: "routed" };
}

const SHORTCUT_EXECUTORS: ReadonlyMap<ShortcutCommand, ShortcutExecutor> = new Map<
  ShortcutCommand,
  ShortcutExecutor
>([
  ["undo", (documentId) => undoShortcut(documentId)],
  ["redo", (documentId) => redoShortcut(documentId)],
  ["select-all", selectAllShortcut],
  ["delete", (documentId, surfaceId) => deleteShortcut(documentId, surfaceId)],
  ["insert-anchor", insertAnchorShortcut],
  ["copy", () => copyShortcut()],
]);

function executeShortcut(
  command: ShortcutCommand,
  documentId: string,
  surfaceId: string | null,
): ShortcutExecution {
  const handle = surfaceId === null ? null : surfaceHandleFor(documentId, surfaceId);
  const executor = SHORTCUT_EXECUTORS.get(command);
  if (executor === undefined) {
    return NOT_EXECUTED;
  }
  try {
    return executor(documentId, surfaceId, handle);
  } catch (error) {
    const typed = error as {
      readonly name?: string;
      readonly code?: string;
      readonly message?: string;
    };
    reportShortcutReason(
      typed.code ?? "shortcut.execution-failed",
      typed.message ?? "Shortcut execution failed",
      documentId,
      surfaceId,
    );
    return { executed: null, status: "failed" };
  }
}

/**
 * Guard refusals that own the key end to end. A refusal alone is not enough
 * when the OVE editor still has focus: its own delete binding would perform the
 * gesture through the sink anyway. Editable, composing, selection-required,
 * unsupported-key and wrong-modifier refusals pass through, so text entry and
 * OVE's own caret bindings keep working.
 */
const CONSUMED_REFUSALS: ReadonlySet<ShortcutRefusalReason> = new Set([
  "shortcut.repeat",
  "shortcut.menu-open",
  "shortcut.dialog-open",
]);

function handleShortcutEvent(
  event: KeyboardEvent,
  platform: ShortcutPlatform,
): HarnessShortcutRecord {
  const documentId = workspace.activeDocumentId();
  const target = event.target instanceof Element ? event.target : null;
  const surfaceId = surfaceForEvent(target, documentId);
  const menuOpen = document.querySelector('[data-app-menu="open"]') !== null;
  const dialogOpen = document.querySelector('[data-app-dialog="open"]') !== null;
  const context = {
    platform,
    documentId,
    documentOpen: documentId !== null && workspace.isOpen(documentId),
    editable: editableOf(target),
    menuOpen,
    dialogOpen,
    selection:
      documentId !== null && surfaceId !== null
        ? selectionKindFor(documentId, surfaceId)
        : ("none" as const),
  };
  const routing: ShortcutRouting = routeShortcut(
    {
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      repeat: event.repeat,
      isComposing: event.isComposing,
    },
    context,
  );

  if (routing.kind === "refused") {
    if (CONSUMED_REFUSALS.has(routing.reason)) {
      event.preventDefault();
      event.stopPropagation();
    }
    reportShortcutReason(routing.reason, routing.message, routing.documentId, surfaceId);
    return {
      key: event.key,
      platform,
      kind: "refused",
      command: routing.command,
      reason: routing.reason,
      message: routing.message,
      documentId: routing.documentId,
      surfaceId,
      executed: null,
      status: null,
    };
  }

  event.preventDefault();
  event.stopPropagation();
  const execution = executeShortcut(routing.command, routing.documentId, surfaceId);
  refreshIdentities();
  return {
    key: event.key,
    platform,
    kind: "command",
    command: routing.command,
    reason: null,
    message: null,
    documentId: routing.documentId,
    surfaceId,
    executed: execution.executed,
    status: execution.status,
  };
}

function workspaceSelection(documentId: string, surfaceId: string): HarnessWorkspaceSelection {
  const selection = workspace.selection(documentId, surfaceId);
  return {
    documentId: selection.documentId,
    surfaceId: selection.surfaceId,
    spans: selection.spans,
    caret: selection.caret,
  };
}

function setMenuOpen(open: boolean): void {
  const menu = document.getElementById("app-menu");
  if (!menu) {
    throw new Error("Harness DOM is missing #app-menu");
  }
  menu.hidden = !open;
  if (open) {
    menu.dataset["appMenu"] = "open";
  } else {
    delete menu.dataset["appMenu"];
  }
}

function setDialogOpen(open: boolean): void {
  const dialog = document.getElementById("app-dialog");
  if (!dialog) {
    throw new Error("Harness DOM is missing #app-dialog");
  }
  dialog.hidden = !open;
  if (open) {
    dialog.dataset["appDialog"] = "open";
  } else {
    delete dialog.dataset["appDialog"];
  }
}

function resetDiagnostics(): void {
  diagnostics.length = 0;
  renderDiagnostics();
}

function globalAuthorityPresent(): { createVectorEditor: boolean; externalAuthority: boolean } {
  const page = window as Window & {
    createVectorEditor?: unknown;
    __OVE_EXTERNAL_AUTHORITY__?: unknown;
  };
  return {
    createVectorEditor: typeof page.createVectorEditor !== "undefined",
    externalAuthority: typeof page.__OVE_EXTERNAL_AUTHORITY__ !== "undefined",
  };
}

const api: HarnessApi = {
  ready: true,
  provenance: __R1C_PROVENANCE__,
  mount,
  reproject,
  setSelection,
  setPanel,
  showAlignment,
  alignmentState,
  state,
  readout,
  annotationGeometry,
  coreDocument,
  coreHistory,
  coreSelection,
  unmount,
  diagnostics: () => [...diagnostics],
  resetDiagnostics,
  globalAuthorityPresent,
  documents: () => ({
    circular: workspace.document(fixtureDocuments.circular.documentId),
    linear: workspace.document(fixtureDocuments.linear.documentId),
  }),
  workspaceSnapshot: () => workspace.snapshot(),
  activateDocument: (documentId) => {
    workspace.activate(documentId);
    refreshIdentities();
  },
  openDocument: (documentId) => {
    workspace.open(documentId);
    refreshIdentities();
  },
  closeDocument: (documentId) => {
    workspace.close(documentId);
    refreshIdentities();
  },
  workspaceSelection,
  shortcutPlatform: detectPlatform,
  shortcutEvents: () => [...shortcutLog],
  clearShortcutEvents: () => {
    shortcutLog.length = 0;
  },
  setMenuOpen,
  setDialogOpen,
  storeSnapshot,
  attemptRawDocumentUpdate,
  attemptVectorDocumentUpdate,
  attemptThunkDocumentUpdate,
  attemptUndo,
  attemptRedo,
  attemptThunkUndo,
  attemptHistoryUpdate,
  attemptOriginRotation,
  attemptPartUpsert,
  attemptAnnotationSnapshot,
  attemptStaleCommand,
  attemptInsert,
  attemptReplace,
  attemptFeatureUpsert,
  attemptFeatureDelete,
  attemptPrimerUpsert,
  attemptTopology,
  probeAfterUnmount,
  mountReadOnly,
  updateReadOnly,
  focusReadOnly,
  unmountReadOnly,
  readOnlyState,
  clearReadOnlyEvents,
  probeReadOnlyAfterUnmount,
  readOnlyRestoredHost,
};

renderProvenance();
renderDiagnostics();
const shortcutPlatform = detectPlatform();
const MODIFIER_KEY_NAMES: ReadonlySet<string> = new Set([
  "Control",
  "Shift",
  "Alt",
  "Meta",
  "CapsLock",
]);
window.addEventListener(
  "keydown",
  (event) => {
    if (MODIFIER_KEY_NAMES.has(event.key)) {
      return;
    }
    shortcutLog.push(handleShortcutEvent(event, shortcutPlatform));
  },
  true,
);
window.__OVE_ADAPTER_HARNESS__ = api;
