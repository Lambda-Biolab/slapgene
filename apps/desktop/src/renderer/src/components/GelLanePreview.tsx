/**
 * The selected gel lane's source preview.
 *
 * The map itself is the shared read-only `StaticMapPreview` (a pinned OVE
 * `SimpleCircularOrLinearView` over an adapter projection). The standard
 * `Map | Sequence | Enzymes | Primers` strip is present, but only Map has a
 * renderer in this slice, so the other tabs are disabled by name rather than
 * opening an empty pane.
 *
 * Circular/linear and Display are the shared `ViewerControls`, bound to this
 * preview's own session state. They are the same control every map host uses,
 * so the gel preview cannot drift from the document maps or the dialog
 * previews; the static preview draws with the values the control publishes.
 *
 * The map host is measured rather than given a fixed height, so the gel tab's
 * right column can hand the preview all the room the lane controls leave. A
 * band selected in the gel figure passes its span here and the static map
 * draws it in the same read-only selection channel the History previews use.
 */
import { useLayoutEffect, useRef, useState, type JSX, type RefObject } from "react";
import type { GelLane, MoleculeDocument } from "@slapgene/core";
import { ViewerControls, useViewerControls, type ViewerControlsState } from "./PlasmidViewControls";
import {
  STATIC_PREVIEW_UNSUPPORTED_DISPLAY,
  StaticMapPreview,
  type StaticMapHighlightSpan,
} from "./StaticMapPreview";
import { gelLanePreviewDocument } from "../gel-model";

export interface GelLanePreviewProps {
  /** The selected lane; null or a marker lane shows the empty state. */
  readonly lane: GelLane | null;
  /** Open documents; a matching one supplies real annotations for the map. */
  readonly documents: readonly MoleculeDocument[];
  /** The selected band's source span, drawn without issuing a command. */
  readonly highlightSpans?: readonly StaticMapHighlightSpan[];
  /**
   * The selected fragment's position, size and span, e.g.
   * `Lane 1 · Fragment 2 of 5 · 689 bp · 1,234-1,923`. The map keeps the whole
   * source; this line is the only fragment framing.
   */
  readonly fragmentSummary?: string | null;
}

/** The preview pane keeps one control state while the selected lane changes. */
const GEL_PREVIEW_SURFACE = "preview:gel-lane";

const UNAVAILABLE_TAB_TITLE =
  "This slice draws the Map preview only; the shared map control owns the other views.";

/** Room for the map's caption above the measured canvas. */
const MAP_CAPTION_HEIGHT = 28;
const MAP_MIN_HEIGHT = 180;

export function GelLanePreview({
  lane,
  documents,
  highlightSpans = [],
  fragmentSummary = null,
}: GelLanePreviewProps): JSX.Element {
  const preview = gelLanePreviewDocument(lane, documents);
  const topology = preview?.document.topology ?? "circular";
  const [controls] = useViewerControls(GEL_PREVIEW_SURFACE, topology);
  const mapHostRef = useRef<HTMLDivElement>(null);
  const [mapHeight, setMapHeight] = useState(360);

  useLayoutEffect(() => {
    const element = mapHostRef.current;
    if (element === null) return undefined;
    const update = (): void => {
      const measured = Math.floor(element.getBoundingClientRect().height);
      const next = Math.max(MAP_MIN_HEIGHT, measured - MAP_CAPTION_HEIGHT);
      setMapHeight((current) => (Math.abs(current - next) < 1 ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return (): void => {
      observer.disconnect();
    };
  }, [preview?.document.documentId, preview?.document.revision]);

  return (
    <section
      className="gel-lane-preview"
      data-testid="gel-lane-preview"
      data-orientation={controls.orientation}
      data-display-features={controls.display.showFeatures ? "true" : "false"}
      data-display-primers={controls.display.showPrimers ? "true" : "false"}
      aria-label="Lane source preview"
    >
      <div className="gel-preview__tabs" role="tablist" aria-label="Lane preview view">
        <PreviewTabs />
      </div>
      {preview === null ? (
        <p className="modal__hint" data-testid="gel-lane-preview-empty">
          Select a sample lane with a source to preview its map.
        </p>
      ) : (
        <LanePreviewBody
          preview={preview}
          topology={topology}
          controls={controls}
          mapHostRef={mapHostRef}
          mapHeight={mapHeight}
          highlightSpans={highlightSpans}
          fragmentSummary={fragmentSummary}
        />
      )}
    </section>
  );
}

/** The Map tab plus the three views this slice does not draw. */
function PreviewTabs(): JSX.Element {
  return (
    <>
      <button
        type="button"
        role="tab"
        className="gel-preview__tab"
        aria-selected="true"
        data-testid="gel-preview-tab-map"
      >
        Map
      </button>
      {(["Sequence", "Enzymes", "Primers"] as const).map((tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          className="gel-preview__tab"
          aria-selected="false"
          disabled
          title={UNAVAILABLE_TAB_TITLE}
          data-testid={`gel-preview-tab-${tab.toLowerCase()}`}
        >
          {tab}
        </button>
      ))}
    </>
  );
}

/** The measured map, its controls and the snapshot note for a sourced lane. */
function LanePreviewBody({
  preview,
  topology,
  controls,
  mapHostRef,
  mapHeight,
  highlightSpans,
  fragmentSummary,
}: {
  readonly preview: NonNullable<ReturnType<typeof gelLanePreviewDocument>>;
  readonly topology: "linear" | "circular";
  readonly controls: ViewerControlsState;
  readonly mapHostRef: RefObject<HTMLDivElement>;
  readonly mapHeight: number;
  readonly highlightSpans: readonly StaticMapHighlightSpan[];
  readonly fragmentSummary: string | null;
}): JSX.Element {
  return (
    <>
      {fragmentSummary !== null && (
        <p className="modal__hint" data-testid="gel-fragment-summary">
          {fragmentSummary}
        </p>
      )}
      <div className="gel-lane-preview__controls">
        <ViewerControls
          surfaceKey={GEL_PREVIEW_SURFACE}
          topology={topology}
          compact
          unsupported={STATIC_PREVIEW_UNSUPPORTED_DISPLAY}
        />
      </div>
      <div className="gel-lane-preview__map" ref={mapHostRef}>
        <StaticMapPreview
          document={preview.document}
          label={preview.document.name}
          testId="gel-lane-preview-map"
          height={mapHeight}
          orientation={controls.orientation}
          display={controls.display}
          highlightSpans={highlightSpans}
        />
      </div>
      {!preview.fromOpenDocument && (
        <p className="modal__hint" data-testid="gel-lane-preview-snapshot">
          The source document is closed; the map is projected from the lane snapshot with no
          annotations.
        </p>
      )}
    </>
  );
}
