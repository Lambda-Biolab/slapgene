/**
 * Read-only map preview for one planned assembly part (vector, fragment or
 * product).
 *
 * The static-map recipe lives in `StaticMapPreview`; this wrapper keeps the
 * assembly dialog's props, empty reason and test ids unchanged.
 */
import { useMemo, type JSX } from "react";
import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";

import { ViewerControls, useViewerControls } from "../PlasmidViewControls";
import {
  ASSEMBLY_PREVIEW_UNSUPPORTED_DISPLAY,
  StaticMapPreview,
  type StaticMapHighlightGroup,
  type StaticMapHighlightSpan,
  type StaticMapMarker,
} from "../StaticMapPreview";

export interface PartPreviewProps {
  /** The part's label, e.g. `Vector preview` or `Fragment 2 preview`. */
  readonly label: string;
  /** The planned residues; empty renders the named empty state instead. */
  readonly residues: string;
  readonly topology: "linear" | "circular";
  /** Source annotations mapped onto these residues, when the caller has them. */
  readonly features?: readonly Feature[];
  /** A named, inert reason when the part cannot be planned at all. */
  readonly emptyReason: string | null;
  readonly testId: string;
  /** Fill the host quadrant's height instead of a fixed thumbnail height. */
  readonly fill?: boolean;
  /** Footprint spans drawn in the preview's selection channel. */
  readonly highlightSpans?: readonly StaticMapHighlightSpan[];
  /** Styled highlight passes, one design token each. */
  readonly highlightGroups?: readonly StaticMapHighlightGroup[];
  /** Point marks drawn as selection carets. */
  readonly markers?: readonly StaticMapMarker[];
  /** Fact rendered as `data-*`, e.g. a primer's plan coordinates. */
  readonly measures?: Readonly<Record<string, string | number>>;
  /**
   * Whether this preview renders its own shape/Display controls. A host whose
   * sibling workspace already carries the one shared toolbar opts out instead
   * of showing the same-view controls twice.
   */
  readonly showControls?: boolean;
}

function previewDocument(
  residues: string,
  topology: "linear" | "circular",
  features: readonly Feature[],
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "assembly-preview",
    name: "Assembly preview",
    molecule: "dna",
    topology,
    residues,
    features,
  });
}

/** The annotations' content identity, for memoizing the preview document. */
function featureContentKey(features: readonly Feature[]): string {
  return JSON.stringify(features);
}

export function PartPreview({
  label,
  residues,
  topology,
  features = [],
  emptyReason,
  testId,
  fill = false,
  highlightSpans,
  highlightGroups,
  markers,
  measures,
  showControls = true,
}: PartPreviewProps): JSX.Element {
  const featuresKey = useMemo(() => featureContentKey(features), [features]);
  const document = useMemo(
    () => previewDocument(residues, topology, features),
    // Reason: the plan rebuilds its feature array on every dialog render, and
    // StaticMapPreview rebuilds OVE's whole editor when the document identity
    // changes; key the document by the annotations' content, not their array.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- features is keyed by its serialized content
    [featuresKey, residues, topology],
  );
  const previewMeasures = useMemo(
    () => ({ ...(measures ?? {}), "preview-features": features.length }),
    [features.length, measures],
  );
  // The preview keeps its own circular/linear and Display choice for the
  // session, keyed by the part's test id so the three previews stay independent.
  const [controls] = useViewerControls(`preview:${testId}`, topology);

  if (emptyReason !== null) {
    return (
      <div className="assembly-preview" data-testid={testId}>
        <p className="modal__hint" data-testid={`${testId}-empty`}>
          {emptyReason}
        </p>
      </div>
    );
  }

  return (
    <div className="assembly-preview" data-testid={`${testId}-frame`}>
      {showControls ? (
        <div className="assembly-preview__controls">
          <ViewerControls
            surfaceKey={`preview:${testId}`}
            topology={topology}
            compact
            unsupported={ASSEMBLY_PREVIEW_UNSUPPORTED_DISPLAY}
          />
        </div>
      ) : null}
      <StaticMapPreview
        document={document}
        label={label}
        testId={testId}
        className="assembly-preview__map"
        orientation={controls.orientation}
        display={controls.display}
        fill={fill}
        {...(highlightSpans === undefined ? {} : { highlightSpans })}
        {...(highlightGroups === undefined ? {} : { highlightGroups })}
        {...(markers === undefined ? {} : { markers })}
        measures={previewMeasures}
      />
    </div>
  );
}
