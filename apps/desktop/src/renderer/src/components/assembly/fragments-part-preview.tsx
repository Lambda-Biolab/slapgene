/**
 * The lower-left fragment preview: the shared part map with optional Golden
 * Gate preparation evidence.
 */

import { type JSX, useMemo } from "react";
import { type MoleculeDocument } from "@slapgene/core";
import { type NamedError, type RowDesign } from "../assembly/assembly-helpers";
import { type PlannedPart } from "../../assembly-wizard-model";
import { PREVIEW_TOKENS } from "../wizard/gibson-preview-model";
import { primerHighlightSpans } from "../wizard/primer-inspection";
import { PartPreview } from "../wizard/PartPreview";
import { type GoldenGateInsertPreparation, type GoldenGateOverlay } from "./assembly-derivations";
import { fragmentPreviewFeatures } from "./part-preview-annotations";

function partPreviewEmptyReason(part: PlannedPart | null, error: NamedError | null): string | null {
  if (part !== null) return null;
  return error?.message ?? "This row has no sequence";
}

/** The designed pair's annealing footprints, drawn on the row preview. */
function primerHighlightGroups(design: RowDesign | null): readonly {
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  readonly token: string;
  readonly className: string;
}[] {
  if (design?.pair == null) return [];
  return [
    {
      spans: [
        ...primerHighlightSpans(design.pair).forward,
        ...primerHighlightSpans(design.pair).reverse,
      ],
      token: PREVIEW_TOKENS.primer,
      className: "gibson-preview--primer",
    },
  ];
}

/** The source features this row's planned part keeps, in part coordinates. */
export function partPreviewFeatures(
  part: PlannedPart | null,
  source: MoleculeDocument | null,
): ReturnType<typeof fragmentPreviewFeatures> {
  // The part is the authority for its own residues: when it carries the PCR
  // amplicon, the template sits after the forward tail; when it is still the
  // source region, the features keep their source coordinates.
  const pair = part?.primers ?? null;
  const forwardTailLength =
    pair === null
      ? 0
      : Math.max(0, pair.forward.sequence.length - pair.forward.bindingRegion.length);
  return fragmentPreviewFeatures({
    part,
    source,
    amplicon: part?.amplicon ?? null,
    forwardTailLength,
  });
}

function fragmentPreviewHighlights(
  design: RowDesign | null,
  overlay: GoldenGateOverlay | null,
): readonly {
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  readonly token: string;
  readonly className: string;
}[] {
  return [...primerHighlightGroups(design), ...(overlay?.highlightGroups ?? [])];
}

function goldenGatePreviewMeasures(
  preparation: GoldenGateInsertPreparation,
  overlay: GoldenGateOverlay | null,
): Readonly<Record<string, string | number>> {
  return {
    "gg-state": preparation.state,
    "gg-piece-start": preparation.pieceStart ?? "",
    "gg-piece-end": preparation.pieceEnd ?? "",
    "gg-piece-length": preparation.pieceLength ?? "",
    "gg-cut-count": overlay?.markers.length ?? 0,
  };
}

function goldenGateFragmentStateText(
  preparation: GoldenGateInsertPreparation,
  enzyme: string,
): string {
  if (preparation.state === "refused" && preparation.refusal !== null) {
    return `${preparation.refusal.code}: ${preparation.refusal.message}`;
  }
  if (preparation.state === "resolved") {
    return `Resolved ${enzyme} insert preparation · kept piece ${String(
      (preparation.pieceStart ?? 0) + 1,
    )}–${String(preparation.pieceEnd ?? 0)} · ${String(preparation.pieceLength ?? 0)} bp`;
  }
  return (
    preparation.pendingReason ?? `Choose a fragment source to resolve the ${enzyme} preparation`
  );
}

function goldenGateExcludedText(preparation: GoldenGateInsertPreparation): string {
  if (preparation.excluded.length === 0) return "none";
  return preparation.excluded
    .map(
      (span) =>
        `${String(span.start + 1)}–${String(span.end)} (${String(span.end - span.start)} bp)`,
    )
    .join(" + ");
}

function GoldenGateFragmentEvidence({
  preparation,
  enzyme,
  overlay,
  sectionId,
}: {
  readonly preparation: GoldenGateInsertPreparation;
  readonly enzyme: string;
  readonly overlay: GoldenGateOverlay | null;
  readonly sectionId: string;
}): JSX.Element {
  const refused = preparation.state === "refused";
  return (
    <>
      <p
        className={refused ? "modal__error" : "modal__hint"}
        role={refused ? "alert" : "status"}
        data-testid={`assembly-row-gg-state-${sectionId}`}
        data-state={preparation.state}
      >
        {goldenGateFragmentStateText(preparation, enzyme)}
      </p>
      {preparation.state === "resolved" && overlay !== null ? (
        <ul className="golden-gate-prep__facts" data-testid={`assembly-row-gg-facts-${sectionId}`}>
          <li>Selected cuts: {overlay.markers.map((marker) => marker.label).join(" · ")}</li>
          <li>Excluded flanks: {goldenGateExcludedText(preparation)}</li>
        </ul>
      ) : null}
    </>
  );
}

// eslint-disable-next-line complexity -- one preview composes the shared map props and optional Golden Gate evidence
export function FragmentsPartPreview({
  part,
  error,
  design,
  source,
  sectionId,
  label = null,
  isGoldenGate = false,
  enzyme = "",
  goldenGatePreparation = null,
  goldenGateOverlay = null,
}: {
  readonly part: PlannedPart | null;
  readonly error: NamedError | null;
  readonly design: RowDesign | null;
  readonly source: MoleculeDocument | null;
  readonly sectionId: string;
  /** A caller-supplied map name; pending templates name their source region. */
  readonly label?: string | null;
  readonly isGoldenGate?: boolean;
  readonly enzyme?: string;
  readonly goldenGatePreparation?: GoldenGateInsertPreparation | null;
  readonly goldenGateOverlay?: GoldenGateOverlay | null;
}): JSX.Element {
  const features = useMemo(() => partPreviewFeatures(part, source), [part, source]);
  const preview = (
    <PartPreview
      label={label ?? `Fragment ${String(Math.max(Number(sectionId), 0) + 1)} preview`}
      residues={part?.residues ?? ""}
      topology={part?.topology ?? "linear"}
      features={features}
      emptyReason={partPreviewEmptyReason(part, error)}
      highlightGroups={fragmentPreviewHighlights(design, goldenGateOverlay)}
      {...(goldenGateOverlay === null ? {} : { markers: goldenGateOverlay.markers })}
      {...(goldenGatePreparation === null
        ? {}
        : { measures: goldenGatePreviewMeasures(goldenGatePreparation, goldenGateOverlay) })}
      showControls={!isGoldenGate}
      testId={`assembly-row-preview-${sectionId}`}
    />
  );
  if (!isGoldenGate || goldenGatePreparation === null) return preview;
  return (
    <div
      className="golden-gate-prep golden-gate-prep--fragment"
      data-testid={`assembly-row-gg-preparation-${sectionId}`}
      data-state={goldenGatePreparation.state}
    >
      {preview}
      <GoldenGateFragmentEvidence
        preparation={goldenGatePreparation}
        enzyme={enzyme}
        overlay={goldenGateOverlay}
        sectionId={sectionId}
      />
    </div>
  );
}
