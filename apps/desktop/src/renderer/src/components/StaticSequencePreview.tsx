/**
 * Read-only, static sequence rows of one projected document.
 *
 * This is the row counterpart of `StaticMapPreview`: the adapter's passive
 * read-only surface (`mountReadOnlySurface` through `useReadOnlySurfaceMount`)
 * over a throwaway projection, mounted into a fixed-height viewport the user
 * scrolls. The fork's `.veRowView` owns `overflow-y: auto` and react-list
 * virtualizes the rows inside it, so native scrolling and the fork's jump
 * buttons reach every row of an arbitrarily long document without mounting them
 * all and without a height model of the fork's private row layout. The passive
 * mount seeds `readOnly` and wires no gesture callbacks, so no click, drag or
 * caret can mutate the sequence; a `ResizeObserver` measured width keeps the
 * rows fitting their panel at every window size. The rows draw their bases as
 * real text, so assistive technology reads them; no `role` hides it. Styled
 * highlight passes and point marks ride the selection channel as presentation
 * only, exactly like the map preview's, so a selection or a fusion boundary is
 * drawn through the fork's own layers and never through custom markup. Nothing
 * here draws a sequence: the adapter projection is DNA-only, and a non-DNA
 * document is refused by name.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type RefObject,
} from "react";
import type { MoleculeDocument } from "@slapgene/core";
import {
  AdapterDocumentError,
  inclusiveRangesForSpans,
  projectDocument,
  type AdapterSelection,
  type OveSequenceData,
  type ReadOnlySurfaceOptions,
  type ReadOnlySurfaceUpdate,
} from "@slapgene/ove-adapter";
import { tokenValue } from "@slapgene/ui";

import { readOnlyMountIdentity, useReadOnlySurfaceMount } from "./read-only-mount";
import type { StaticMapHighlightGroup, StaticMapMarker } from "./StaticMapPreview";

/** The canvas border is 1 px each side; the view fits inside it. */
const PREVIEW_CANVAS_BORDER = 2;
/** The fork's own row character width and side margin (`rowviewContants`). */
const ROW_CHAR_WIDTH = 9;
const ROW_MARGIN_WIDTH = 50;
/**
 * The passive row viewport's fixed height in pixels.
 *
 * The fork's `RowView` is already a bounded, natively scrollable viewport: its
 * `.veRowView` sets `overflow-y: auto` at the height it is handed, and
 * react-list virtualizes the rows inside that box, re-rendering them on the
 * scroll the fork's own scroll listener observes. So a fixed height both bounds
 * the preview for an arbitrarily long document and lets the user reach every
 * row by scrolling or with the fork's jump buttons — no height model of the
 * fork's private row/lane layout is needed, and only the viewport plus
 * react-list's off-screen buffer is ever mounted.
 *
 * Reason: this replaces a content-sized box whose height had to be estimated
 * from the fork's row model. The trade is that a document shorter than the
 * viewport (the small junction windows) does not fill it; the fixed bound is
 * what keeps a long product from stranding rows or mounting them all.
 */
const SEQUENCE_VIEWPORT_HEIGHT = 320;

/**
 * The rows show the bases and the document's own features and primers, the
 * layers these read-only viewers have always marked. The whole-molecule
 * layers (enzymes, translations, warnings, ORFs, parts) stay off by default:
 * they are not part of the shipped display, and OVE's axis numbers count
 * window-local bases on a clipped junction window. A clipped junction window
 * may opt into the complement strand and its local tick axis; the caller
 * labels the source/product coordinates of the window separately.
 */
const SEQUENCE_PREVIEW_VISIBILITY = {
  features: true,
  primers: true,
  cutsites: false,
  cutsitesInSequence: false,
  translations: false,
  aminoAcidNumbers: false,
  cdsFeatureTranslations: false,
  warnings: false,
  orfs: false,
  parts: false,
  axis: false,
  axisNumbers: false,
  sequence: true,
  reverseSequence: false,
  dnaColors: false,
  fivePrimeThreePrimeHints: false,
} as const;

/** Annotation names sit in the lists beside the rows, not on them. */
const SEQUENCE_PREVIEW_LABEL_VISIBILITY = { features: false, primers: false } as const;

/** Named codes this component renders as a refusal instead of rows. */
type StaticSequenceRefusalCode = "static-sequence.non-dna" | "static-sequence.projection-failed";

type StaticSequenceProjection =
  | { readonly ok: true; readonly sequenceData: OveSequenceData }
  | {
      readonly ok: false;
      readonly code: StaticSequenceRefusalCode;
      readonly reason: string;
    };

function projectionMessage(error: unknown): string {
  if (error instanceof AdapterDocumentError) {
    const detail = error.diagnostics[0]?.message;
    return detail === undefined ? error.message : `${error.message}: ${detail}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Project one document through the adapter, or name why it cannot be drawn.
 * The named refusals are observed through the rendered component's refusal
 * markup, so this helper stays private.
 */
function projectStaticSequence(
  document: MoleculeDocument,
  surfaceId = `static-sequence:${document.documentId}:${String(document.revision)}`,
): StaticSequenceProjection {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "static-sequence.non-dna",
      reason: `The sequence rows project DNA only; "${document.name}" is a ${document.molecule} document.`,
    };
  }
  try {
    const projected = projectDocument(document, { surfaceId });
    return { ok: true, sequenceData: projected.sequenceData };
  } catch (error) {
    return {
      ok: false,
      code: "static-sequence.projection-failed",
      reason: projectionMessage(error),
    };
  }
}

/** The measured width of the preview container. */
function usePreviewWidth(ref: RefObject<HTMLDivElement>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const update = (): void => {
      const next = element.getBoundingClientRect().width;
      setWidth((current) => (Math.abs(current - next) < 1 ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return (): void => {
      observer.disconnect();
    };
  }, [ref]);
  return width;
}

/**
 * The `data-*` facts the wrapper and canvas both publish, so a test or a
 * capture reads the numbers the host actually passed instead of parsing the
 * fork's SVG: the drawn document's length, the highlight passes and their
 * spans, and the point marks' positions.
 */
function sequencePreviewDataAttributes(
  document: MoleculeDocument,
  highlightGroups: readonly StaticMapHighlightGroup[] | undefined,
  markers: readonly StaticMapMarker[] | undefined,
  highlightRangeCount: number,
): Record<string, string | number> {
  const length = document.residues.length;
  return {
    "data-preview-length": length,
    "data-group-count": highlightGroups?.length ?? 0,
    "data-highlight-ranges": highlightRangeCount,
    "data-highlight-spans": (highlightGroups ?? [])
      .flatMap((group) => group.spans)
      .map((span) => `${String(span.start)}-${String(span.end)}`)
      .join(","),
    "data-marker-count": (markers ?? []).filter(
      (marker) => marker.position >= 0 && marker.position < length,
    ).length,
    "data-marker-positions": (markers ?? [])
      .filter((marker) => marker.position >= 0 && marker.position < length)
      .map((marker) => String(marker.position))
      .join(","),
  };
}

/** The panel profile plus the caller's explicit strand/axis presentation. */
function sequencePreviewVisibility(
  reverseStrand: boolean,
  showAxis: boolean,
  showAxisNumbers: boolean | undefined,
): Readonly<Record<string, boolean>> {
  return {
    ...SEQUENCE_PREVIEW_VISIBILITY,
    reverseSequence: reverseStrand,
    axis: showAxis,
    axisNumbers: showAxis && showAxisNumbers === true,
  };
}

interface StaticSequencePreviewProps {
  /** The document to draw. Only a DNA document projects. */
  readonly document: MoleculeDocument;
  /** Prefix for the wrapper, canvas and refusal test ids. */
  readonly testId: string;
  /** Visible caption above the rows; absent leaves the host's copy to carry it. */
  readonly label?: string;
  /**
   * Styled highlight passes, drawn with their own design tokens exactly like
   * the map preview's groups (e.g. the selected annotation's span).
   */
  readonly highlightGroups?: readonly StaticMapHighlightGroup[];
  /** Point marks drawn as the fork's selection carets (e.g. a fusion boundary). */
  readonly markers?: readonly StaticMapMarker[];
  /**
   * The adapter's controlled selection for this surface, e.g. the Focus
   * sequence request's point or span. It rides the surface's existing
   * `selection` channel: the fork scrolls its rows to the selection when the
   * value changes and draws the mark through its own layers. Absent or null
   * leaves the surface without a selection, exactly as before.
   */
  readonly selection?: AdapterSelection | null;
  /** Draw the complement strand in the passive rows (default off). */
  readonly reverseStrand?: boolean;
  /**
   * Draw OVE's axis line and ticks. Its numbers are window-local; the caller
   * that opts into them labels the source/product coordinates separately.
   */
  readonly showAxis?: boolean;
  /** Draw OVE's local axis numbers as well as the ticks (default off). */
  readonly showAxisNumbers?: boolean;
  /** Fixed row-viewport height in pixels; defaults to the shipped 320. */
  readonly viewportHeight?: number;
  /** Row strip character width; defaults to the shipped 9. */
  readonly rowCharWidth?: number;
  /**
   * Make the bounded passive row scroller a keyboard focus stop. A clipped
   * window shorter than its rows still has to reach row two by keyboard; the
   * main viewer's own surfaces keep their existing interaction ownership.
   */
  readonly focusableRows?: boolean;
}

/**
 * Reason: the groups and the points ride the fork's selection channel as
 * presentation layers, in source order; a row caret takes its colour from the
 * layer `style`, which the map view's channel colours from `color` instead.
 */
function sequenceSelectionLayers(
  highlightGroups: readonly StaticMapHighlightGroup[] | undefined,
  markers: readonly StaticMapMarker[] | undefined,
  length: number,
): readonly unknown[] {
  const groups = (highlightGroups ?? []).flatMap((group) =>
    inclusiveRangesForSpans(group.spans, length).map((range) => ({
      ...range,
      color: tokenValue(group.token),
      className: group.className,
      hideCarets: true,
      hideTitle: true,
      ...(group.style === undefined ? {} : { style: group.style }),
    })),
  );
  const points = (markers ?? []).flatMap((marker) => {
    if (marker.position < 0 || marker.position >= length) return [];
    const color = tokenValue(marker.token);
    return [
      {
        start: marker.position,
        end: marker.position,
        color,
        className: marker.className,
        // `false`, not `true`: the fork's two selection carets are the point
        // mark on the rows, exactly as on the map views.
        hideCarets: false,
        hideTitle: true,
        style: { background: color, ...(marker.style ?? {}) },
      },
    ];
  });
  return [...groups, ...points];
}

/**
 * The mount pipeline: the display projection is fixed at mount, so the snapshot
 * content is part of the mount identity, while the measured width and the layer
 * channels are the presentation fields a later render changes, and they travel
 * in the update delta instead. The rows mount into a fixed-height viewport
 * (`SEQUENCE_VIEWPORT_HEIGHT`), so the height is constant: the fork's own scroll
 * — and its jump buttons — is what reaches every row, not a box grown to fit
 * them.
 */
function useStaticSequenceMount(
  canvasHostRef: RefObject<HTMLDivElement | null>,
  document: MoleculeDocument,
  testId: string,
  projection: StaticSequenceProjection,
  styledLayers: readonly unknown[],
  containerWidth: number,
  selection: AdapterSelection | null | undefined,
  visibility: Readonly<Record<string, boolean>>,
  height: number,
  charWidth: number,
): { mountKey: string | null; height: number; availableWidth: number } {
  const availableWidth = Math.max(0, Math.floor(containerWidth) - PREVIEW_CANVAS_BORDER);
  // Reason: the product and junction-window previews reuse one synthetic
  // document id and revision 0 while their residues and annotations change,
  // so the snapshot content must be part of the identity.
  const mountKey =
    projection.ok && containerWidth > 0
      ? readOnlyMountIdentity(
          `${testId}:${document.documentId}:${String(document.revision)}`,
          projection.sequenceData,
        )
      : null;
  // The selection is controlled from the consumer's prop and this surface is
  // passive, so the delta carries it on every commit: an absent prop is an
  // explicit `null` (no selection), and a changed value is what the fork's own
  // scroll reacts to. An out-of-bounds value would be refused by the adapter
  // and leave the rendered selection untouched.
  const selectionField = selection ?? null;
  const mountOptions: ReadOnlySurfaceOptions | null =
    mountKey !== null && projection.ok
      ? {
          surfaceId: mountKey,
          presentation: "rows",
          sequenceData: projection.sequenceData,
          width: availableWidth,
          height,
          passive: true,
          rowCharWidth: charWidth,
          rowMarginWidth: ROW_MARGIN_WIDTH,
          annotationVisibility: visibility,
          annotationLabelVisibility: SEQUENCE_PREVIEW_LABEL_VISIBILITY,
          selectionLayers: styledLayers,
          selection: selectionField,
        }
      : null;
  const mountDelta: ReadOnlySurfaceUpdate | null =
    mountOptions === null
      ? null
      : {
          width: availableWidth,
          height,
          annotationVisibility: visibility,
          selectionLayers: styledLayers,
          selection: selectionField,
        };
  useReadOnlySurfaceMount(canvasHostRef, mountKey, mountOptions, mountDelta);
  return { mountKey, height, availableWidth };
}

/**
 * Make a passive bounded row scroller focusable so keyboard users can reach
 * its off-fold rows. The host owns its own tabindex lifecycle; this only marks
 * the mounted fork scroller when the caller opts in, and cleans up on unmount.
 */
function useFocusableRowView(
  hostRef: RefObject<HTMLDivElement | null>,
  enabled: boolean | undefined,
  mountKey: string | null,
  containerWidth: number,
): void {
  useEffect(() => {
    if (enabled !== true) return undefined;
    const host = hostRef.current;
    if (host === null) return undefined;
    // Reason: the adapter mounts its React root asynchronously after this
    // effect can run, so observe the host until the fork scroller exists.
    const apply = (): void => {
      const rowView = host.querySelector<HTMLElement>(".veRowView");
      if (rowView === null) return;
      rowView.tabIndex = 0;
      rowView.setAttribute("role", "group");
      rowView.setAttribute("aria-label", "Junction sequence window rows");
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(host, { childList: true, subtree: true });
    return (): void => {
      observer.disconnect();
      const rowView = host.querySelector<HTMLElement>(".veRowView");
      rowView?.removeAttribute("tabindex");
      rowView?.removeAttribute("role");
      rowView?.removeAttribute("aria-label");
    };
  }, [hostRef, enabled, mountKey, containerWidth]);
}

export function StaticSequencePreview({
  document,
  testId,
  label,
  highlightGroups,
  markers,
  selection,
  reverseStrand = false,
  showAxis = false,
  showAxisNumbers,
  viewportHeight = SEQUENCE_VIEWPORT_HEIGHT,
  rowCharWidth = ROW_CHAR_WIDTH,
  focusableRows,
}: StaticSequencePreviewProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const containerWidth = usePreviewWidth(containerRef);
  const projection = useMemo(
    () =>
      projectStaticSequence(
        document,
        `static-sequence:${document.documentId}:${String(document.revision)}`,
      ),
    [document],
  );
  const length = projection.ok ? projection.sequenceData.sequence.length : document.residues.length;
  const visibility = useMemo(
    () => sequencePreviewVisibility(reverseStrand, showAxis, showAxisNumbers),
    [reverseStrand, showAxis, showAxisNumbers],
  );

  const styledLayers = useMemo(
    () => sequenceSelectionLayers(highlightGroups, markers, length),
    [highlightGroups, markers, length],
  );
  const highlightRangeCount = useMemo(
    () =>
      (highlightGroups ?? []).reduce(
        (total, group) => total + inclusiveRangesForSpans(group.spans, length).length,
        0,
      ),
    [highlightGroups, length],
  );
  const highlightData = sequencePreviewDataAttributes(
    document,
    highlightGroups,
    markers,
    highlightRangeCount,
  );
  const { mountKey, height, availableWidth } = useStaticSequenceMount(
    canvasHostRef,
    document,
    testId,
    projection,
    styledLayers,
    containerWidth,
    selection,
    visibility,
    viewportHeight,
    rowCharWidth,
  );
  useFocusableRowView(canvasHostRef, focusableRows, mountKey, containerWidth);

  const classes = "static-sequence-preview";
  const caption =
    label === undefined ? null : <span className="static-sequence-preview__label">{label}</span>;

  if (!projection.ok) {
    return (
      <div ref={containerRef} className={classes} data-testid={testId} {...highlightData}>
        {caption}
        <p
          className="static-sequence-preview__refusal"
          data-testid={`${testId}-empty`}
          data-refusal-code={projection.code}
        >
          {`The sequence cannot be drawn: ${projection.reason}`}
        </p>
      </div>
    );
  }

  if (containerWidth <= 0) {
    return (
      <div
        ref={containerRef}
        className={classes}
        data-testid={testId}
        aria-busy="true"
        {...highlightData}
      />
    );
  }

  return (
    <div ref={containerRef} className={classes} data-testid={testId} {...highlightData}>
      {caption}
      {/* Reason: every mount key gets its own host element. A container that
          already hosted a torn-down surface can swallow the next root's first
          commit, so the surface never draws; a fresh element cannot. */}
      <div
        key={mountKey ?? "unmounted"}
        ref={canvasHostRef}
        className="static-sequence-preview__canvas"
        data-testid={`${testId}-canvas`}
        data-preview-width={availableWidth}
        data-preview-height={height}
        {...highlightData}
      />
    </div>
  );
}
