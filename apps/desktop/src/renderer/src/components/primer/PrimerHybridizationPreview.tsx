import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";
import type { PrimerHybridizationOutput } from "@slapgene/science";
import {
  AdapterDocumentError,
  attachSequenceOverlay,
  projectDocument,
  type OveSequenceData,
} from "@slapgene/ove-adapter";

import { readOnlyMountIdentity, useReadOnlySurfaceMount } from "../read-only-mount";
import {
  PREVIEW_ROW_MARGIN,
  planPrimerHybridizationPreview,
  type PrimerHybridizationPreviewPlan,
  type PrimerHybridizationPreviewWindow,
  type PrimerHybridizationPreviewWindowState,
} from "../../primer-preview-model";
import {
  HYBRIDIZATION_PREVIEW_PRIMER_ID,
  hybridizationPreviewAriaLabel,
  hybridizationPreviewNotices,
  hybridizationPrimerDetail,
  hybridizationWindowRulerRows,
  previewHybridizationWindow,
  windowEnzymeSites,
  type PrimerHybridizationPreviewEnzyme,
  type PrimerHybridizationPreviewNotice,
  type PrimerHybridizationPreviewWindowProjection,
} from "./primer-hybridization-window";

const PREVIEW_SURFACE_ID = "primer-hybridization-preview";
/** The canvas border is 1 px each side; the view fits inside it. */
const PREVIEW_CANVAS_BORDER = 2;
const PREVIEW_MAX_HEIGHT = 480;
/** Sequence rows plus each annotation lane RowView draws for them. */
const PREVIEW_ROW_ESTIMATE = 74;
const PREVIEW_TEXT_HEIGHT = 8;

/**
 * The template's two strands, the primer's own lane and the window features'
 * lane are on. The whole-document layers (enzymes, translations, warnings, ORFs)
 * carry coordinates and state the short window does not have, so they stay off;
 * the window's own restriction sites are drawn by this component instead. OVE's
 * axis numbers count window-local bases, which are not document coordinates, so
 * they are suppressed; the document ruler above the rows states the real bases.
 */
const PREVIEW_ANNOTATION_VISIBILITY = {
  features: true,
  primers: true,
  cutsites: false,
  translations: false,
  warnings: false,
  orfs: false,
  axis: true,
  axisNumbers: false,
  sequence: true,
  reverseSequence: true,
  fivePrimeThreePrimeHints: false,
} as const;

/** The primer label line above the view replaces OVE's per-row primer labels. */
// Features draw their name inside the arrow; the external labelled line would
// repeat it. Primers have no internal text, so their external label stays.
const PREVIEW_LABEL_VISIBILITY = { primers: true, features: false } as const;

const WINDOW_UNAVAILABLE_NOTICE: PrimerHybridizationPreviewNotice = {
  code: "preview.window-unavailable",
  title: "Window not drawn",
  detail: "The sequence window is unavailable for this document.",
};

interface PrimerHybridizationPreviewProps {
  readonly document: MoleculeDocument | null;
  readonly hybridization: PrimerHybridizationOutput | null;
  readonly siteIndex: number | null;
  /** The dialog's primer name, drawn above its bar and in the hover details. */
  readonly primerName?: string;
  /** The dialog's normalised colour, or null for OVE's primer palette. */
  readonly color?: string | null;
  /** The stored primer being edited, omitted from the surrounding-primer labels. */
  readonly excludePrimerId?: string | null;
  /**
   * Whether the unpaired extension may be drawn as an OVE primer tail (default
   * true). The binding inspector sets false because the extension has no
   * template coordinate and would be clamped over the annealed footprint at
   * the window edge.
   */
  readonly showExtensionTail?: boolean;
}

interface PreviewDrawing {
  readonly state: PrimerHybridizationPreviewWindowState;
  readonly sequenceData: OveSequenceData;
  readonly enzymes: readonly PrimerHybridizationPreviewEnzyme[];
  /** A primer the adapter refused is reported by name, never guessed. */
  readonly primerNotice: string | null;
  /** Every neighbour the window could not draw, or healed, named by the adapter. */
  readonly neighbourNotices: readonly PrimerHybridizationPreviewNotice[];
}

interface PreviewFailure {
  readonly error: string;
}

function isDrawing(value: PreviewDrawing | PreviewFailure): value is PreviewDrawing {
  return "state" in value;
}

/**
 * One static OVE sequence view over the window projection.
 *
 * The adapter's passive read-only surface mounts the fork's bare row view: no
 * interaction wrapper, no `tabIndex` and no caret, paste or annotation handlers.
 * The surface's store is a throwaway standalone store seeded with the projected
 * window; it is not the document's authority store and receives no command sink.
 * The component draws no caret, runs no animation and submits no command, so
 * the open document's revision cannot change.
 */
function PreviewCanvas({
  sequenceData,
  width,
  charWidth,
  rows,
  mountKey,
}: {
  readonly sequenceData: OveSequenceData;
  readonly width: number;
  readonly charWidth: number;
  readonly rows: number;
  readonly mountKey: string;
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  const provisionalHeight = Math.min(
    PREVIEW_MAX_HEIGHT,
    PREVIEW_TEXT_HEIGHT + rows * PREVIEW_ROW_ESTIMATE,
  );
  // Reason: an edit to the extension changes the projected primer while the
  // window's start, length and rows can stay the same, so the snapshot content
  // is part of the mount identity.
  const surfaceKey = useMemo(
    () => readOnlyMountIdentity(mountKey, sequenceData),
    [mountKey, sequenceData],
  );

  // Reason: the measured height re-runs the effect so the row observers re-attach
  // once the surface has drawn the rows it measures.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host === null) return undefined;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const rowView = host.querySelector(".veRowView");
      if (rowView !== null && rowView.scrollHeight > rowView.clientHeight + 1) {
        const next = Math.min(PREVIEW_MAX_HEIGHT, rowView.scrollHeight + 2);
        setMeasuredHeight((current) =>
          current !== null && Math.abs(current - next) < 1 ? current : next,
        );
      }
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(host);
    for (const row of host.querySelectorAll(".veRowItem")) observer.observe(row);
    return (): void => {
      observer.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [sequenceData, width, charWidth, rows, measuredHeight]);

  const height = Math.min(PREVIEW_MAX_HEIGHT, measuredHeight ?? provisionalHeight);

  // Reason: the fitted character width and the side margin are row props the
  // bare row view reads directly, so they ride the mount instead of a store
  // seed; the measured height is the only field a later render changes.
  useReadOnlySurfaceMount(
    hostRef,
    surfaceKey,
    {
      surfaceId: surfaceKey,
      presentation: "rows",
      sequenceData,
      width,
      height,
      passive: true,
      rowCharWidth: charWidth,
      rowMarginWidth: PREVIEW_ROW_MARGIN,
      annotationVisibility: PREVIEW_ANNOTATION_VISIBILITY,
      annotationLabelVisibility: PREVIEW_LABEL_VISIBILITY,
    },
    { width, height },
  );

  // Reason: every mount key gets its own host element; a container that already
  // hosted a torn-down surface can swallow the next root's first commit.
  return <div key={surfaceKey} ref={hostRef} className="primer-binding-preview__rows" />;
}

/**
 * Project the throwaway window through the adapter's ordinary `projectDocument`.
 *
 * The window document carries the window residues, the clipped features and one
 * synthetic primer at the local footprint, so the adapter resolves the primer
 * itself. A projection that refuses the primer is reported by the diagnostic's
 * own message; it never leaves a bare template that silently lost its
 * highlight.
 */
function projectPreview(
  state: PrimerHybridizationPreviewWindowState,
  color: string | null,
  primerName: string,
  document: MoleculeDocument | null,
  excludePrimerId: string | null,
  showExtensionTail: boolean,
): PreviewDrawing | PreviewFailure {
  try {
    const windowProjection: PrimerHybridizationPreviewWindowProjection = previewHybridizationWindow(
      state,
      color,
      primerName,
      document,
      excludePrimerId,
      { showExtensionTail },
    );
    const projected = projectDocument(windowProjection.document, {
      surfaceId: PREVIEW_SURFACE_ID,
    });
    const drawn = projected.sequenceData.primers.some(
      (primer) => primer.id === HYBRIDIZATION_PREVIEW_PRIMER_ID,
    );
    const refusal = projected.diagnostics.find(
      (entry) => entry.path?.includes(HYBRIDIZATION_PREVIEW_PRIMER_ID) ?? false,
    );
    return {
      state,
      sequenceData: projected.sequenceData,
      enzymes: windowEnzymeSites(state.window),
      primerNotice: drawn
        ? null
        : (refusal?.message ?? "The primer could not be drawn in the sequence window."),
      neighbourNotices: windowProjection.notices,
    };
  } catch (error) {
    const message =
      error instanceof AdapterDocumentError
        ? `${error.message}${error.diagnostics[0]?.message === undefined ? "" : `: ${error.diagnostics[0].message}`}`
        : error instanceof Error
          ? error.message
          : String(error);
    return { error: message };
  }
}

function PreviewNotices({
  notices,
  state,
}: {
  readonly notices: readonly PrimerHybridizationPreviewNotice[];
  readonly state: string;
}): JSX.Element {
  return (
    <>
      {notices.map((notice) => (
        <div
          key={`${notice.code}:${notice.detail}`}
          className="modal__hint"
          role={state === "loading" ? "status" : "note"}
          data-testid="primer-hybridization-preview-notice"
          data-state={state}
          data-code={notice.code}
        >
          <strong>{notice.title}</strong> <span>{notice.detail}</span>
        </div>
      ))}
    </>
  );
}

/** The enzyme track: one chip per site, its name readable on hover. */
function EnzymeTrack({
  enzymes,
}: {
  readonly enzymes: readonly PrimerHybridizationPreviewEnzyme[];
}): JSX.Element | null {
  if (enzymes.length === 0) return null;
  return (
    <div
      data-testid="primer-hybridization-preview-enzymes"
      data-enzyme-count={enzymes.length}
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "var(--og-space-1)",
        minWidth: 0,
        color: "var(--og-color-text-muted)",
        fontSize: "var(--og-font-size-sm)",
      }}
    >
      <span>Restriction sites in the window:</span>
      {enzymes.map((site) => (
        <span
          key={site.id}
          title={site.title}
          data-enzyme={site.enzyme}
          data-site-start={site.start}
          data-site-strand={site.strand}
          style={{
            border: "1px solid var(--og-color-border-subtle)",
            borderRadius: "var(--og-radius-sm)",
            padding: "0 var(--og-space-1)",
          }}
        >
          {site.enzyme} {site.label}
        </span>
      ))}
    </div>
  );
}

/**
 * The document ruler the user can rely on.
 *
 * OVE's axis numbers are window-local and suppressed in this view, so each
 * sequence row states the document bases it really covers. A row that wraps the
 * circular origin names both ranges, which is why its label never pretends to
 * be a single increasing span.
 */
function DocumentRuler({
  window,
}: {
  readonly window: PrimerHybridizationPreviewWindow;
}): JSX.Element {
  const rows = hybridizationWindowRulerRows(window);
  return (
    <div
      className="modal__hint"
      data-testid="primer-hybridization-preview-document-ruler"
      data-row-count={rows.length}
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: "var(--og-space-1)",
        minWidth: 0,
        color: "var(--og-color-text-muted)",
        fontSize: "var(--og-font-size-sm)",
      }}
    >
      <span>Document ruler:</span>
      {rows.map((row) => (
        <span
          key={row.row}
          data-testid="primer-hybridization-preview-ruler-row"
          data-row={row.row}
          data-document-start={row.documentStart}
          data-document-end={row.documentEnd}
          data-wraps={row.wraps ? "true" : "false"}
        >
          row {row.row}: bases {row.label}
        </span>
      ))}
    </div>
  );
}

/** The primer's own legend: the extension, the annealed region and strand. */
function PrimerSplit({
  state,
}: {
  readonly state: PrimerHybridizationPreviewWindowState;
}): JSX.Element | null {
  const primer = state.site.primer;
  // The summary above the view already states the annealed length, the strand
  // and a zero extension; this legend only adds something when a tail exists.
  if (primer.extension.sequence === "") return null;
  const extension = primer.extension.sequence;
  const extensionLength = primer.extension.end - primer.extension.start;
  const extensionName = primer.extensionEnd === "5-prime" ? "5'" : "3'";
  const annealed = primer.annealing.end - primer.annealing.start;
  return (
    <p
      className="modal__hint"
      data-testid="primer-hybridization-preview-split"
      style={{ wordBreak: "break-all" }}
    >
      {`unpaired ${extensionName} extension ${extension} (${String(extensionLength)}) · ` +
        `annealed ${primer.annealing.sequence} (${String(annealed)}) · ` +
        `${primer.strandLabel}`}
    </p>
  );
}

/** The drawn window: primer label, rows, enzyme track, ruler and notices. */
function WindowBody({
  drawing,
  primerName,
  width,
  mountKey,
}: {
  readonly drawing: PreviewDrawing;
  readonly primerName: string;
  readonly width: number;
  readonly mountKey: string;
}): JSX.Element {
  const state = drawing.state;
  const window = state.window;
  const primer = state.site.primer;
  const primerNotice =
    drawing.primerNotice === null
      ? []
      : [
          {
            code: "preview.primer-arc-unavailable",
            title: "Primer arc not drawn",
            detail: drawing.primerNotice,
          },
        ];
  return (
    <div
      data-testid="primer-hybridization-preview-window"
      data-drawable={state.drawable ? "true" : "false"}
      data-document-topology={window.topology}
      data-document-length={window.documentLength}
      data-window-start={window.start}
      data-window-length={window.length}
      data-window-wraps={window.wraps ? "true" : "false"}
      data-origin-local-index={window.originLocalIndex ?? undefined}
      data-window-rows={window.rows}
      data-site-start={state.site.localFootprint.start}
      data-site-end={state.site.localFootprint.end}
      data-site-ordinal={state.site.ordinal}
      data-site-total={state.site.total}
      data-site-strand={primer.strand}
      data-primer-full-length={primer.fullLength}
      data-primer-annealed-length={primer.annealing.end - primer.annealing.start}
      data-primer-extension-length={primer.extension.end - primer.extension.start}
      data-primer-extension-end={primer.extensionEnd}
      data-preview-width={width}
      data-preview-char-width={window.charWidth}
    >
      <div
        className="primer-binding-preview__canvas"
        role="img"
        aria-label={hybridizationPreviewAriaLabel(state, primerName)}
        data-testid="primer-hybridization-preview-canvas"
        title={hybridizationPrimerDetail(state, primerName)}
        style={{ position: "relative" }}
      >
        <PreviewCanvas
          sequenceData={drawing.sequenceData}
          width={width}
          charWidth={window.charWidth}
          rows={window.rows}
          mountKey={mountKey}
        />
        {window.originLocalIndex === null ? null : (
          <div
            data-testid="primer-hybridization-preview-origin"
            data-origin-local-index={window.originLocalIndex}
            title={
              `Circular origin: document base 1 is window base ` +
              `${String(window.originLocalIndex + 1)}`
            }
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: `${String((window.originLocalIndex / window.length) * 100)}%`,
              borderLeft: "1px dashed var(--og-color-warning-text)",
              pointerEvents: "none",
            }}
          >
            <span
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                transform: "translateX(-50%)",
                padding: "0 2px",
                color: "var(--og-color-warning-text)",
                background: "var(--og-color-surface)",
                fontSize: "var(--og-font-size-sm)",
                whiteSpace: "nowrap",
              }}
            >
              origin
            </span>
          </div>
        )}
      </div>
      <DocumentRuler window={window} />
      <PrimerSplit state={state} />
      <EnzymeTrack enzymes={drawing.enzymes} />
      <PreviewNotices
        notices={[
          ...hybridizationPreviewNotices(state),
          ...drawing.neighbourNotices,
          ...primerNotice,
        ]}
        state="window"
      />
    </div>
  );
}

/**
 * What the measured panel shows. Only a window state with a projection reaches
 * the canvas, so a loading, empty, unsupported or refused plan can never keep
 * the previous site's drawing.
 */
function PreviewContent({
  plan,
  drawing,
  primerName,
  width,
  mountKey,
}: {
  readonly plan: PrimerHybridizationPreviewPlan;
  readonly drawing: PreviewDrawing | PreviewFailure | null;
  readonly primerName: string;
  readonly width: number;
  readonly mountKey: string | null;
}): JSX.Element | null {
  if (plan.kind !== "window") {
    return <PreviewNotices notices={hybridizationPreviewNotices(plan)} state={plan.kind} />;
  }
  if (drawing === null) {
    return <PreviewNotices notices={[WINDOW_UNAVAILABLE_NOTICE]} state="window" />;
  }
  if (!isDrawing(drawing)) {
    return (
      <PreviewNotices
        notices={[
          {
            code: "preview.projection-failed",
            title: "Window not drawn",
            detail: `The sequence window cannot be previewed: ${drawing.error}`,
          },
        ]}
        state="window"
      />
    );
  }
  // Reason: a drawable window always carries a mount identity; the guard keeps
  // the types honest and renders the same named unavailable state if it ever
  // did not.
  if (mountKey === null) {
    return <PreviewNotices notices={[WINDOW_UNAVAILABLE_NOTICE]} state="window" />;
  }
  return <WindowBody drawing={drawing} primerName={primerName} width={width} mountKey={mountKey} />;
}

/**
 * The window surface's mount identity.
 *
 * Reason: the window's own fields, the dialog's colour, the primer name and the
 * excluded primer are the fixed part of the mount identity; the projected
 * primer's bases can change without changing them, so PreviewCanvas also keys
 * the snapshot's content. The measured width and height ride the mount's
 * updates instead. A drawable window always carries a document, so the null
 * branches are defensive.
 */
function hybridizationMountKey(
  drawing: PreviewDrawing | PreviewFailure | null,
  document: MoleculeDocument | null,
  color: string | null,
  primerName: string,
  excludePrimerId: string | null,
): string | null {
  if (drawing === null || !isDrawing(drawing)) return null;
  const window = drawing.state.window;
  const documentId = document === null ? "none" : document.documentId;
  const revision = document === null ? "" : String(document.revision);
  return (
    `primer-hybridization:${documentId}:${revision}:` +
    `${String(window.start)}:${String(window.length)}:${String(window.rows)}:` +
    `${String(window.charWidth)}:${color ?? "palette"}:${primerName}:${excludePrimerId ?? ""}`
  );
}

/**
 * The extension-aware primer binding preview.
 *
 * It measures the panel it is given, fits the window to it, and renders OVE's
 * own rows over the throwaway window projection. Every state the plan can
 * report is rendered with its named code and reason; nothing here writes the
 * document, its revision or the store.
 */
export function PrimerHybridizationPreview({
  document,
  hybridization,
  siteIndex,
  primerName = "Primer",
  color = null,
  excludePrimerId = null,
  showExtensionTail = true,
}: PrimerHybridizationPreviewProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const container = containerRef.current;
    const overlayHost = overlayRef.current;
    if (container === null || overlayHost === null) return undefined;
    const overlay = attachSequenceOverlay(container, overlayHost);
    return () => {
      overlay.dispose();
    };
  }, []);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (element === null) return undefined;
    const update = (): void => {
      const next = element.getBoundingClientRect().width;
      setContainerWidth((current) => (Math.abs(current - next) < 1 ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return (): void => {
      observer.disconnect();
    };
  }, []);

  const availableWidth = Math.max(0, Math.floor(containerWidth) - PREVIEW_CANVAS_BORDER);
  const plan = useMemo(
    () => planPrimerHybridizationPreview({ document, hybridization, siteIndex, availableWidth }),
    [document, hybridization, siteIndex, availableWidth],
  );

  const drawing = useMemo(
    () =>
      plan.kind === "window"
        ? projectPreview(plan, color, primerName, document, excludePrimerId, showExtensionTail)
        : null,
    [plan, color, primerName, document, excludePrimerId, showExtensionTail],
  );

  const mountKey = hybridizationMountKey(drawing, document, color, primerName, excludePrimerId);

  const measured = containerWidth > 0;
  return (
    <div
      ref={containerRef}
      className="primer-binding-preview primer-hybridization-preview"
      data-testid="primer-hybridization-preview"
      data-state={measured ? plan.kind : undefined}
      aria-busy={measured ? undefined : "true"}
    >
      {measured ? (
        <PreviewContent
          plan={plan}
          drawing={drawing}
          primerName={primerName}
          width={availableWidth}
          mountKey={mountKey}
        />
      ) : null}
      <div ref={overlayRef} className="sequence-overlay-host" aria-hidden="true" />
    </div>
  );
}
