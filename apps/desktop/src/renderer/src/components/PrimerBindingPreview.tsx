import { useLayoutEffect, useMemo, useRef, useState, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";
import { AdapterDocumentError, projectDocument, type OveSequenceData } from "@slapgene/ove-adapter";

import type { PrimerSequenceAnalysis } from "../primer-edit-model";
import { readOnlyMountIdentity, useReadOnlySurfaceMount } from "./read-only-mount";
import {
  PREVIEW_PRIMER_ID,
  PREVIEW_ROW_MARGIN,
  planPrimerBindingPreview,
  previewAriaLabel,
  previewSiteLabel,
  previewWindowDocument,
  type PrimerPreviewPlan,
  type PrimerPreviewWindow,
} from "../primer-preview-model";

const PREVIEW_SURFACE_ID = "primer-binding-preview";
/** The canvas border is 1 px each side; the view fits inside it. */
const PREVIEW_CANVAS_BORDER = 2;
const PREVIEW_MAX_HEIGHT = 480;
const PREVIEW_ROW_ESTIMATE = 52;
/** The caption and candidate label live outside the drawn rows. */
const PREVIEW_TEXT_HEIGHT = 8;

/**
 * A sequence window shows the bases and the candidate's own primer lane. The
 * whole-molecule layers (features, enzymes, translations, axis) are off: they
 * carry document coordinates that the short window does not have, and the main
 * window's map already draws them. Primers labels are off as well; the single
 * "Candidate primer" label above the view replaces the per-row labels OVE
 * would otherwise repeat when a long primer wraps.
 */
const PREVIEW_ANNOTATION_VISIBILITY = {
  features: false,
  primers: true,
  cutsites: false,
  translations: false,
  warnings: false,
  orfs: false,
  axis: false,
  axisNumbers: false,
  sequence: true,
  reverseSequence: true,
  fivePrimeThreePrimeHints: false,
} as const;

const PREVIEW_LABEL_VISIBILITY = { primers: false } as const;

export interface PrimerBindingPreviewProps {
  readonly document: MoleculeDocument | null;
  readonly sequenceChanged: boolean;
  readonly analysis: PrimerSequenceAnalysis | null;
  readonly siteIndex: number | null;
  /** The dialog's normalised colour, or null for OVE's primer palette. */
  readonly color: string | null;
}

interface PreviewDrawing {
  readonly plan: Extract<PrimerPreviewPlan, { kind: "window" }>;
  readonly sequenceData: OveSequenceData;
}

interface PreviewFailure {
  readonly error: string;
}

function isDrawing(value: PreviewDrawing | PreviewFailure): value is PreviewDrawing {
  return "plan" in value;
}

/**
 * One static OVE sequence view over the window projection.
 *
 * The adapter's passive read-only surface mounts the fork's bare row view: no
 * interaction wrapper, no `tabIndex` and no caret, paste or annotation handlers,
 * and the wrapper's `pointer-events: none` (styles.css) additionally blocks
 * drag, wheel, hover and context menus. The surface's store is a throwaway
 * standalone store seeded with the projected window; it is not the document's
 * authority store and receives no command sink.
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
  // Reason: the window's id and geometry do not change when the candidate
  // primer's bases do (an edit to the 5' tail keeps the same anneal site), so
  // the projected snapshot's content is part of the mount identity.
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
 * Project the window copy through the adapter's ordinary `projectDocument`.
 *
 * The candidate is the only annotation in the copy, shifted into window
 * coordinates, so `projectPrimer` draws it on its strand inside the window. A
 * projection that refuses the candidate is an empty state, never a template
 * without a highlight.
 */
function projectPreview(
  document: MoleculeDocument,
  window: PrimerPreviewWindow,
  color: string | null,
): PreviewDrawing | PreviewFailure {
  try {
    const projected = projectDocument(previewWindowDocument(document, window, color), {
      surfaceId: PREVIEW_SURFACE_ID,
    });
    if (projected.sequenceData.primers.some((primer) => primer.id === PREVIEW_PRIMER_ID)) {
      return { plan: { kind: "window", window }, sequenceData: projected.sequenceData };
    }
    const diagnostic = projected.diagnostics.find(
      (entry) => entry.path?.includes(PREVIEW_PRIMER_ID) ?? false,
    );
    return {
      error:
        diagnostic?.message ?? "The candidate primer could not be drawn in the sequence window.",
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

function PreviewEmpty({ reason }: { readonly reason: string }): JSX.Element {
  return (
    <p className="modal__hint" data-testid="primer-binding-preview-empty">
      {reason}
    </p>
  );
}

/**
 * The live sequence window inside the Add/Edit Primer dialog.
 *
 * It measures the panel it is given, fits the window to it, and renders OVE's
 * own rows. It starts no search, has no timer and no animation, and submits no
 * command. The image is one `role="img"` whose accessible name states the site
 * span, strand and window bounds; the readout elsewhere in the dialog carries
 * the span, annealed length and Tm.
 */
export function PrimerBindingPreview({
  document,
  sequenceChanged,
  analysis,
  siteIndex,
  color,
}: PrimerBindingPreviewProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);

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
    () =>
      planPrimerBindingPreview({
        document,
        sequenceChanged,
        analysis,
        siteIndex,
        availableWidth,
      }),
    [document, sequenceChanged, analysis, siteIndex, availableWidth],
  );

  const drawing = useMemo(() => {
    if (document === null || plan.kind === "empty") return null;
    return projectPreview(document, plan.window, color);
  }, [document, plan, color]);

  if (containerWidth <= 0) {
    return (
      <div
        ref={containerRef}
        className="primer-binding-preview"
        data-testid="primer-binding-preview"
        aria-busy="true"
      />
    );
  }
  if (plan.kind === "empty") {
    return (
      <div
        ref={containerRef}
        className="primer-binding-preview"
        data-testid="primer-binding-preview"
      >
        <PreviewEmpty reason={plan.reason} />
      </div>
    );
  }
  if (drawing === null) {
    return (
      <div
        ref={containerRef}
        className="primer-binding-preview"
        data-testid="primer-binding-preview"
      >
        <PreviewEmpty reason="The sequence window is unavailable for this document." />
      </div>
    );
  }
  if (!isDrawing(drawing)) {
    return (
      <div
        ref={containerRef}
        className="primer-binding-preview"
        data-testid="primer-binding-preview"
      >
        <PreviewEmpty reason={`The sequence window cannot be previewed: ${drawing.error}`} />
      </div>
    );
  }

  const window = drawing.plan.window;
  // Reason: the window's own fields and the dialog's colour are the fixed part
  // of the mount identity; the candidate primer's bases can change without
  // changing any of them, so PreviewCanvas also keys the projected snapshot's
  // content. The measured width and height ride the mount's updates instead. A
  // drawable window always carries a document, so the null branch is defensive.
  const mountKey =
    `primer-binding:${document === null ? "none" : document.documentId}:` +
    `${String(document === null ? "" : document.revision)}:` +
    `${String(window.start)}:${String(window.length)}:${String(window.rows)}:` +
    `${String(window.charWidth)}:${color ?? "palette"}`;
  return (
    <div ref={containerRef} className="primer-binding-preview" data-testid="primer-binding-preview">
      <p
        className="primer-binding-preview__candidate"
        data-testid="primer-binding-preview-candidate"
      >
        Candidate primer
      </p>
      <div
        className="primer-binding-preview__canvas"
        role="img"
        aria-label={previewAriaLabel(drawing.plan)}
        data-testid="primer-binding-preview-canvas"
        data-document-topology={window.topology}
        data-document-length={window.documentLength}
        data-window-start={window.start}
        data-window-length={window.length}
        data-window-wraps={window.wraps ? "true" : "false"}
        data-window-rows={window.rows}
        data-site-start={window.localStart}
        data-site-end={window.localEnd}
        data-site-strand={window.site.strand}
        data-preview-width={availableWidth}
        data-preview-char-width={window.charWidth}
      >
        <PreviewCanvas
          sequenceData={drawing.sequenceData}
          width={availableWidth}
          charWidth={window.charWidth}
          rows={window.rows}
          mountKey={mountKey}
        />
      </div>
      <p
        className="modal__hint"
        id="primer-binding-preview-label"
        data-testid="primer-binding-preview-label"
      >
        {previewSiteLabel(drawing.plan)}
      </p>
    </div>
  );
}
