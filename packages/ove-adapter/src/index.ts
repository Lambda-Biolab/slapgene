export {
  OveConversionError,
  locationFromOve,
  locationToOve,
  projectSelection,
  selectionFromOve,
  selectionToOve,
  spanFromOve,
  spanToOve,
  type AdapterSelection,
  type ConversionErrorCode,
  type OveAnnotationLocation,
  type OveInclusiveRange,
  type OveLocationKind,
  type OveSelectionLayer,
  type OveSelectionProjection,
  type OveSelectionState,
} from "./coordinates.js";
export {
  SurfaceDisposedError,
  createAuthorityMiddleware,
  createProjectionStore,
  isProjectionAction,
  type CommandMiddlewareContext,
  type SurfaceDisposedErrorCode,
} from "./authority-policy.js";
export {
  SANGER_ALIGNMENT_TYPE,
  alignmentRunFromTrace,
  type AlignmentRefusal,
  type AlignmentRefusalCode,
  type AlignmentRunInput,
  type AlignmentRunResult,
  type AlignmentRunSuccess,
  type OveAlignmentRun,
  type OveAlignmentTrack,
  type TraceAlignmentFacts,
} from "./alignment.js";
export {
  INERT_ACTIONS,
  OveCommandSink,
  SUPPORTED_MUTATION_ACTIONS,
  translateOveAction,
  type CommandSinkOptions,
  type SinkActionOutcome,
  type TranslationContext,
  type TranslationResult,
} from "./command-sink.js";
export {
  DocumentSession,
  SessionDisposedError,
  adapterDiagnostic,
  type DocumentSessionOptions,
  type SessionDisposedErrorCode,
  type SessionReport,
  type SessionSurface,
} from "./document-session.js";
export {
  AdapterDocumentError,
  featureLocationKind,
  prepareDocumentProjection,
  projectDocument,
  projectedAnnotationIds,
  type AdapterDiagnostic,
  type DocumentProjectionSnapshot,
  type OveFeature,
  type OvePrimer,
  type OveSequenceData,
  type OveTranslation,
  type ProjectionResult,
} from "./projection.js";
export {
  ENZYME_HIGHLIGHT_GOLD,
  ENZYME_HIGHLIGHT_REFUSAL_CODE,
  enzymeHighlightRefusal,
  projectEnzymeHighlights,
  type EnzymeHighlightProjection,
  type EnzymeSiteHighlightRef,
} from "./enzyme-highlights.js";
export {
  highlightLayersFromSpans,
  inclusiveRangesForSpans,
  mergeSelectionLayers,
  sanitizeHighlightLayers,
  strictHighlightLayersFromSpans,
  type HighlightLayerStyle,
  type HighlightSpan,
  type OveHighlightLayer,
} from "./highlight-layers.js";
export {
  resolvePrimerBinding,
  type PrimerBinding,
  type PrimerBindingContext,
  type PrimerBindingHealing,
  type PrimerBindingRefusal,
  type PrimerBindingRefusalCode,
  type PrimerBindingResolution,
} from "./primer-binding.js";
export { selectionReadout, type CoreSelectionReadout } from "./readout.js";
export { oveSnapshotKey } from "./store.js";
export { attachSequenceOverlay, type SequenceOverlayHandle } from "./sequence-overlay.js";
export {
  DEFAULT_MAP_DISPLAY,
  DEFAULT_MAP_ENZYMES,
  DEFAULT_VIEW_OPTIONS,
  DISPLAY_MENU_ITEMS,
  enzymeFilterOptions,
  hiddenLayers,
  mapPanelForOrientation,
  panelGeometry,
  panelVisibility,
  type MapDisplayItem,
  type MapDisplayKey,
  type MapDisplayOptions,
  type MapOrientation,
  type OvePanel,
  type PanelGeometryConfig,
  type ViewOptions,
  mapPanelForTopology,
} from "./view-config.js";
export {
  mountOveSurface,
  type MountOptions,
  type OveSurfaceHandle,
  type SurfaceCommands,
  type SurfaceState,
  type VisibleResidueRange,
} from "./surface.js";
export {
  mountReadOnlySurface,
  type ReadOnlySurfaceHandle,
  type ReadOnlySurfaceOptions,
  type ReadOnlySurfaceUpdate,
} from "./read-only-surface.js";
export {
  annotationGestureFromOve,
  caretGestureFromOve,
  extendSingleRangeForShift,
  isSyntheticClearLayer,
  readOnlyEditorName,
  selectionGestureFromOve,
  type OveAnnotationGestureInput,
  type ReadOnlyAnnotationGesture,
} from "./read-only-gestures.js";
export { activateMarkerLayers, attachMarkerActivation } from "./marker-activation.js";
export {
  SHORTCUT_COMMANDS,
  isEditableTarget,
  platformModifier,
  routeShortcut,
  type EditableTargetLike,
  type ShortcutCommand,
  type ShortcutContext,
  type ShortcutEventLike,
  type ShortcutIntent,
  type ShortcutPlatform,
  type ShortcutRefusal,
  type ShortcutRefusalReason,
  type ShortcutRouting,
  type ShortcutSelectionKind,
} from "./shortcuts.js";
export {
  DocumentWorkspace,
  WorkspaceError,
  type WorkspaceDocumentSummary,
  type WorkspaceErrorCode,
  type WorkspaceOptions,
  type WorkspaceSnapshot,
  type WorkspaceSurfaceBinding,
} from "./workspace.js";
