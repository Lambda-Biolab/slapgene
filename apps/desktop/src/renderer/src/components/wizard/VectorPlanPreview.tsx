/**
 * The Vector step's planned-vector preview: the source molecule, annotated.
 *
 * The old preview drew the planned part's residues, which for a linearisation
 * is a blank ruler: the vector's own features are outside the part and the
 * removed arc is simply absent. This component draws the *source* document with
 * its own features in their normal colours and layers the resolved preparation
 * on top:
 *
 * - the kept arcs in the backbone pass;
 * - the removed arc marked, not hidden, when `facts.removed` names one;
 * - the junction as a point marker where the molecule opens;
 * - both designed vector primers' 3' footprints in source coordinates (the
 *   shared `originalSpan` remap, so the panel and the map agree).
 *
 * Every value comes from `VectorPreparationFacts` or from `source`; the caption
 * sentence is `describeVectorPreparation`, the one sentence source. The map is
 * still the pinned OVE surface inside `StaticMapPreview`: nothing here draws,
 * transforms or re-implements it.
 */
import { useMemo, type JSX } from "react";
import type { MoleculeDocument } from "@slapgene/core";
import { type MapDisplayOptions, type MapOrientation } from "@slapgene/ove-adapter";

import type { VectorPreparationFacts } from "../../vector-preparation";
import { ViewerControls, useViewerControls } from "../PlasmidViewControls";
import { ASSEMBLY_PREVIEW_UNSUPPORTED_DISPLAY, StaticMapPreview } from "../StaticMapPreview";
import {
  PREVIEW_TOKENS,
  vectorPreviewAnnotation,
  vectorPreviewCaption,
  vectorPrimerFootprints,
  type VectorPrimerFacts,
} from "./gibson-preview-model";

/**
 * The preview's four pass tokens, resolved from the one token table. A renamed
 * token is one edit and the unit suite resolves every name before a dialog opens.
 */
const KEPT_TOKEN = PREVIEW_TOKENS.kept;
const REMOVED_TOKEN = PREVIEW_TOKENS.removed;
const PRIMER_TOKEN = PREVIEW_TOKENS.primer;
const JUNCTION_TOKEN = PREVIEW_TOKENS.junction;

export interface VectorPlanPreviewProps {
  /** The source molecule; the plan is drawn on top of it, never instead of it. */
  readonly source: MoleculeDocument | null;
  /** The resolved preparation. Null renders `emptyReason` instead of a map. */
  readonly facts: VectorPreparationFacts | null;
  /** The designed vector pair, when one exists; footprints are source-span. */
  readonly primer?: VectorPrimerFacts | null;
  /**
   * The plan's own orientation. A reverse-complement plan publishes no
   * top-strand footprint, exactly as the Vector tab's coordinate readout does.
   */
  readonly vectorOrientation?: "+" | "-";
  /** Map orientation override; otherwise the preview's own persisted choice. */
  readonly orientation?: MapOrientation;
  /** The shared Display checks; absent means the preview's own defaults. */
  readonly display?: MapDisplayOptions;
  readonly label?: string;
  /** Prefix for `-canvas`, `-caption`, `-empty` and `-facts`; default below. */
  readonly testId?: string;
  readonly fill?: boolean;
  /** A named, inert reason the plan cannot be drawn. */
  readonly emptyReason?: string | null;
}

export function VectorPlanPreview(props: VectorPlanPreviewProps): JSX.Element {
  const { primer, vectorOrientation, testId, fill, emptyReason } = previewSettings(props);
  const { orientation, display, source, facts } = props;
  /**
   * A linearised molecule reads linear: the junction and both kept arcs sit on
   * one row. A whole circular vector reads circular, because nothing opens it.
   * The choice stays the viewer's once made, like every other preview.
   */
  const defaultTopology = previewTopology(facts, source);
  const [controls] = useViewerControls(`preview:${testId}`, defaultTopology);
  const resolvedOrientation = orientation ?? controls.orientation;
  const resolvedDisplay = display ?? controls.display;

  const annotation = useMemo(
    () =>
      facts === null || source === null
        ? null
        : vectorPreviewAnnotation(facts, source.residues.length),
    [facts, source],
  );
  const footprints = useMemo(
    () =>
      source === null
        ? []
        : vectorPrimerFootprints(primer, {
            // The wizard's pair is designed on the original molecule, so its
            // bindings are source coordinates already; rotating them by the
            // junction again would move both footprints to the wrong arc.
            origin: 0,
            sourceLength: source.residues.length,
            orientation: vectorOrientation,
          }),
    [primer, source, vectorOrientation],
  );
  const caption = useMemo(
    () => (facts === null || source === null ? null : vectorPreviewCaption(facts, source)),
    [facts, source],
  );

  if (source === null || facts === null || annotation === null || caption === null) {
    return <EmptyVectorPlan testId={testId} emptyReason={emptyReason} />;
  }

  const groups = vectorGroups(annotation, footprints);
  const markers = vectorMarkers(annotation);

  return (
    <div className="assembly-preview" data-testid={`${testId}-frame`}>
      <div className="assembly-preview__controls">
        <ViewerControls
          surfaceKey={`preview:${testId}`}
          topology={defaultTopology}
          compact
          unsupported={ASSEMBLY_PREVIEW_UNSUPPORTED_DISPLAY}
        />
      </div>
      <StaticMapPreview
        document={source}
        label={previewLabel(props.label, source)}
        testId={testId}
        className="assembly-preview__map"
        orientation={resolvedOrientation}
        display={resolvedDisplay}
        highlightGroups={groups}
        markers={markers}
        measures={{
          "source-length": source.residues.length,
          "planned-length": caption.plannedLength,
          "planned-origin": caption.plannedOrigin,
          "kept-count": annotation.kept.length,
          "removed-length": caption.removedLength,
          "junction-position": junctionPosition(facts),
          "primer-footprints": footprints.length,
          "feature-count": source.features.length,
        }}
        fill={fill}
        captionDetail={
          <VectorCaption
            caption={caption}
            facts={facts}
            footprints={footprints}
            vectorOrientation={vectorOrientation}
            hasPrimer={primer !== null}
            testId={testId}
          />
        }
      />
    </div>
  );
}

/** The preview's optional props with the documented defaults applied. */
function previewSettings(props: VectorPlanPreviewProps): {
  readonly primer: VectorPrimerFacts | null;
  readonly vectorOrientation: "+" | "-";
  readonly testId: string;
  readonly fill: boolean;
  readonly emptyReason: string | null;
} {
  return {
    primer: props.primer ?? null,
    vectorOrientation: props.vectorOrientation ?? "+",
    testId: props.testId ?? "assembly-vector-preview",
    fill: props.fill ?? false,
    emptyReason: props.emptyReason ?? null,
  };
}

/** A linearised plan reads linear; a whole circular vector reads circular. */
function previewTopology(
  facts: VectorPreparationFacts | null,
  source: MoleculeDocument | null,
): "linear" | "circular" {
  if (facts !== null && facts.junction !== null) return "linear";
  return source?.topology ?? "linear";
}

/** The map's caption under the label. */
function previewLabel(label: string | undefined, source: MoleculeDocument): string {
  return label ?? `Planned vector · ${source.name}`;
}

/** The junction's position as a measure, or an empty string before it exists. */
function junctionPosition(facts: VectorPreparationFacts): number | "" {
  return facts.junction?.position ?? "";
}

/** The inert empty state for a plan that is not resolved yet. */
function EmptyVectorPlan({
  testId,
  emptyReason,
}: {
  readonly testId: string;
  readonly emptyReason: string | null;
}): JSX.Element {
  return (
    <div className="assembly-preview" data-testid={testId}>
      <p className="modal__hint" data-testid={`${testId}-empty`}>
        {emptyReason ?? "No vector plan is resolved yet."}
      </p>
    </div>
  );
}

/** The kept, removed and primer-footprint highlight groups. */
function vectorGroups(
  annotation: ReturnType<typeof vectorPreviewAnnotation>,
  footprints: readonly ReturnType<typeof vectorPrimerFootprints>[number][],
): readonly {
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  readonly token: string;
  readonly className: string;
}[] {
  return [
    {
      spans: annotation.kept,
      token: KEPT_TOKEN,
      className: "gibson-preview--kept",
    },
    ...(annotation.removed.length === 0
      ? []
      : [
          {
            spans: annotation.removed,
            token: REMOVED_TOKEN,
            className: "gibson-preview--removed",
          },
        ]),
    ...(footprints.length === 0
      ? []
      : [
          {
            spans: footprints.flatMap((footprint) => footprint.arcs),
            token: PRIMER_TOKEN,
            className: "gibson-preview--primer",
          },
        ]),
  ];
}

/** The junction's point marker, or none when nothing opens the vector. */
function vectorMarkers(
  annotation: ReturnType<typeof vectorPreviewAnnotation>,
): readonly { readonly position: number; readonly token: string; readonly className: string }[] {
  if (annotation.junction === null) return [];
  return [
    {
      position: annotation.junction.start,
      token: JUNCTION_TOKEN,
      className: "gibson-preview--junction",
    },
  ];
}

/** The sentence, facts and colour legend under the map. */
function VectorCaption({
  caption,
  facts,
  footprints,
  vectorOrientation,
  hasPrimer,
  testId,
}: {
  readonly caption: ReturnType<typeof vectorPreviewCaption>;
  readonly facts: VectorPreparationFacts;
  readonly footprints: readonly ReturnType<typeof vectorPrimerFootprints>[number][];
  readonly vectorOrientation: "+" | "-";
  readonly hasPrimer: boolean;
  readonly testId: string;
}): JSX.Element {
  return (
    <div className="gibson-preview" data-testid={`${testId}-caption`}>
      <p className="gibson-preview__sentence" data-testid={`${testId}-sentence`}>
        {caption.sentence}
      </p>
      <dl className="gibson-preview__facts" data-testid={`${testId}-facts`}>
        {caption.rows.map((row) => (
          <div className="gibson-preview__fact" key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      <ul className="gibson-preview__legend" data-testid={`${testId}-legend`}>
        <li className="gibson-preview__legend-item">
          <span
            aria-hidden="true"
            className="gibson-preview__swatch gibson-preview__swatch--kept"
          />
          kept backbone ({caption.keptLabel})
        </li>
        {caption.removedLength === 0 ? null : (
          <li className="gibson-preview__legend-item">
            <span
              aria-hidden="true"
              className="gibson-preview__swatch gibson-preview__swatch--removed"
            />
            removed arc ({caption.removedLabel})
          </li>
        )}
        {facts.junction === null ? null : (
          <li className="gibson-preview__legend-item">
            <span
              aria-hidden="true"
              className="gibson-preview__swatch gibson-preview__swatch--junction"
            />
            junction opens at {caption.junctionLabel}
          </li>
        )}
        {footprints.length === 0 ? null : (
          <li className="gibson-preview__legend-item">
            <span
              aria-hidden="true"
              className="gibson-preview__swatch gibson-preview__swatch--primer"
            />
            primer footprints{" "}
            {footprints
              .map((footprint) => `${footprint.name} ${footprint.label} (${footprint.strand})`)
              .join(" · ")}
          </li>
        )}
      </ul>
      {vectorOrientation === "-" && hasPrimer ? (
        <p className="modal__hint" data-testid={`${testId}-reverse`}>
          The plan uses the reverse complement, so the designed pair binds the bottom strand and no
          top-strand source footprint is drawn; the panel reports the coordinates as unavailable
          rather than mirroring them.
        </p>
      ) : null}
    </div>
  );
}
