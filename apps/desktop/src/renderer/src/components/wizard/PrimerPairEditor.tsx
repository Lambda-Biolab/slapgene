/**
 * The editable primer-pair workbench shared by the Vector and Fragment panels.
 *
 * Structure and test ids only: every string comes from `primer-row-model.ts`
 * and `primer-inspection.ts` (so it can be tested without a mounted component)
 * and every science call stays with the caller. The editor applies one name or
 * sequence patch per keystroke through `onChange`; it never revalidates, never
 * decides that a pair is refused, and never blocks a run.
 *
 * `PrimerWorkbenchRow` is the one row body both panels use: the full 5'->3'
 * oligo, the 5' tail / 5' site extension / 3' annealer split, the source
 * binding coordinates and strand, the annealing and overlap Tm, GC, the
 * science's best-effort signal, the paired name and sequence fields, and the
 * named refusal that keeps the typed text on screen. The Vector panel passes a
 * `lead` line and its own test ids; the Fragment panel passes the default ids
 * its existing tests pin.
 *
 * Ids are derived from `sectionId` (today the active row's index) except the two
 * field ids, which the caller prefixes. The Gibson mount passes an empty prefix
 * so `assembly-primer-name-0` stays byte-identical; a mount that renders several
 * editors at once must pass a distinct prefix, because two editors with the same
 * field ids are indistinguishable.
 *
 * CU05/CU11 compact presentation: the two tall diagnostic blocks (the
 * template-frame sentence and the per-region split list) sit behind one
 * collapsed `Sequence regions and template frame` disclosure per row, styled by
 * the scoped `primer-workbench.css`. The measured-facts line and the GC/strand/
 * source line share one wrapping meta line, the two editable fields and the
 * Reverse Complement action share one compact line (the sequence field takes
 * the remaining width so a published oligo is never clipped), the row group is
 * named by the fieldset's accessible label instead of a legend that repeats the
 * facts prefix, and the facts line repeats neither the oligo (the editable
 * field is its single readout) nor the binding span (the inspection line and
 * the disclosure publish the same coordinates). The segment bar is accessible
 * and the already-published regions are also named with their lengths in a
 * visible legend beside the disclosure summary, so the 5' extension and
 * template-binding distinction never depends on colour or a collapsed
 * disclosure. The bar, legend, terminal-tail notice, pair state and both
 * editable fields stay visible; the disclosure only groups what was already
 * rendered, keeps every id, and adds no analysis.
 */
import { useState, type JSX, type RefObject } from "react";
import type { Feature } from "@slapgene/core";

import "./primer-workbench.css";

import type { AssemblyPrimerPairView, AssemblyPrimerView } from "../../assembly-model";
import type { PlannedPart } from "../../assembly-wizard-model";
import { ampliconRowText, primerRowFacts, type PrimerRowFacts } from "../../primer-row-model";
import { PrimerHybridizationPreview } from "../primer/PrimerHybridizationPreview";
import { PrimerSequenceEditor } from "../primer/PrimerSequenceEditor";
import type { PrimerFieldSegment } from "../primer/primer-field-segments";
import type { PrimerSequenceSelection } from "../primer/primer-contracts";
import {
  primerBindingPrimerContext,
  primerBindingPrimerReason,
  primerBindingFrameText,
} from "./primer-binding-context";
import {
  inspectPrimer,
  primerBindingInspectorFacts,
  primerDisplayFrame,
  primerFrameEnds,
  primerSegmentsInFrame,
  type PrimerInspectionRow,
  type PrimerSegment,
  type PrimerSegmentRow,
} from "./primer-inspection";
import { reverseComplementPatch } from "./primer-reverse-complement";
import { primerControlName } from "./wizard-a11y-model";

/** A primer pair's origin: the science design or the user's last edit. */
export type PrimerPairOrigin = "designed" | "edited";

/**
 * The last pair the science accepted, kept read-only beside a refused, stale
 * or cleared edit. Display-only: its amplicon is a record, not a create input.
 */
interface PrimerPairLastValid {
  readonly pair: AssemblyPrimerPairView;
  readonly amplicon: {
    readonly start: number;
    readonly end: number;
    readonly length: number;
  } | null;
}

export interface PrimerPairEditorProps {
  /** The pair to edit; null renders `missingReason` inside the container. */
  readonly pair: AssemblyPrimerPairView | null;
  readonly amplicon: {
    readonly start: number;
    readonly end: number;
    readonly length: number;
  } | null;
  readonly refusal: { readonly code: string; readonly message: string } | null;
  readonly origin: PrimerPairOrigin;
  readonly onChange: (
    side: "forward" | "reverse",
    patch: { readonly name?: string; readonly sequence?: string },
  ) => void;
  /** Container id suffix. Today the active row index. */
  readonly sectionId: string;
  /** Prefix for the two field ids; today "" so the ids keep their names. */
  readonly fieldIdPrefix?: string;
  readonly nameLabel?: string;
  readonly sequenceLabel?: string;
  /** Rendered when `pair` is null; the caller owns the copy. */
  readonly missingReason?: JSX.Element;
  /**
   * The planned part's origin and the source document's length. When supplied,
   * each primer's binding footprint is also reported in source coordinates
   * through the shared `originalSpan` remap; without it the row shows the
   * template frame only, as it always has.
   */
  readonly source?: {
    readonly origin: number;
    readonly length: number;
  } | null;
  /**
   * The declared product topology. Linear marks the last row's reverse primer
   * as the terminal primer that carries no closing homology tail.
   */
  readonly productTopology?: "circular" | "linear" | undefined;
  /** True when this pair belongs to the last fragment row of a linear product. */
  readonly terminalReverse?: boolean;
  /** The science's nearest-candidate fallback for the designed pair. */
  readonly bestEffort?: boolean | null;
  /** The annealing target the designed pair was chosen against. */
  readonly targetTmCelsius?: number | null;
  /**
   * The caller's explicit stale sentence. The parent owns detecting that the
   * template or region moved; this component only reports it and never silently
   * replaces the generated pair.
   */
  readonly staleReason?: string | null;
  /**
   * The last pair the science accepted. When the live pair is refused, stale or
   * cleared, this is rendered read-only beside it and is never editable or
   * usable as a create input.
   */
  readonly lastValid?: PrimerPairLastValid | null;
  /**
   * The side whose binding view the workspace is currently showing. The caller
   * owns that transient state; the workbench only reports and reflects it.
   */
  readonly inspectedSide?: "forward" | "reverse" | null | undefined;
  /**
   * Open the workspace's binding view for a side. The opener element is passed
   * so the caller can restore focus when the view closes.
   */
  readonly onInspect?:
    | ((side: "forward" | "reverse", opener: HTMLElement | null) => void)
    | undefined;
}

export interface PrimerWorkbenchRowProps {
  readonly side: "forward" | "reverse";
  readonly position: 0 | 1;
  readonly primer: AssemblyPrimerView;
  readonly onChange:
    | ((
        side: "forward" | "reverse",
        patch: { readonly name?: string; readonly sequence?: string },
      ) => void)
    | undefined;
  readonly sectionId: string;
  readonly fieldIdPrefix?: string;
  readonly nameLabel?: string;
  readonly sequenceLabel?: string;
  readonly source?: PrimerPairEditorProps["source"];
  readonly sourceFrameLabel?: "source" | "original";
  readonly productTopology?: PrimerPairEditorProps["productTopology"];
  readonly terminalReverse?: boolean;
  /** `article` lets the Vector panel keep its existing row element and ids. */
  readonly rowTag?: "fieldset" | "article";
  readonly rowTestId?: string;
  readonly splitTestId?: string;
  readonly footprintTestId?: string;
  readonly inspectionTestId?: string;
  readonly frameTestId?: string;
  readonly terminalTestId?: string;
  /** The regions/frame disclosure's id; derived from the row when omitted. */
  readonly regionsTestId?: string;
  readonly nameFieldTestId?: string;
  readonly sequenceFieldTestId?: string;
  /** The Reverse Complement action's id; derived from the row when omitted. */
  readonly reverseComplementTestId?: string;
  /** The visible segment legend's id; derived from the row when omitted. */
  readonly segmentsTestId?: string;
  /** Extra line above the shared body, e.g. the Vector panel's facts line. */
  readonly lead?: JSX.Element | null;
  /** Hide the shared facts paragraph when `lead` already carries it. */
  readonly showFactsLine?: boolean;
  /** Hide the shared GC/strand/source paragraph when `lead` already carries it. */
  readonly showInspectionLine?: boolean;
  /** Hide the template-frame sentence when the caller's lead owns the frame. */
  readonly showFrame?: boolean;
  /**
   * The side whose binding view the workspace is currently showing. The caller
   * owns that transient state; the row only reports and reflects it.
   */
  readonly inspectedSide?: "forward" | "reverse" | null | undefined;
  /**
   * Open the workspace's binding view for a side. The opener element is passed
   * so the caller can restore focus when the view closes.
   */
  readonly onInspect?:
    | ((side: "forward" | "reverse", opener: HTMLElement | null) => void)
    | undefined;
  /**
   * Whether this row offers the Inspect view. Defaults to true for an editable
   * row with a workspace view; the Vector panel has no planned template window,
   * so it declines it rather than offering a control that can never draw one.
   */
  readonly showInspect?: boolean | undefined;
}

/** The visible name of one primer segment: annealed template vs synthetic 5' part. */
function primerRegionLabel(kind: PrimerSegmentRow["kind"]): string {
  switch (kind) {
    case "tail":
      return "5′ homology tail";
    case "extension":
      return "5′ site extension";
    case "binding":
      return "3′ annealing";
  }
}

/**
 * The collapsed disclosure's label. It names exactly what is inside (the
 * template-frame sentence and the per-region split list) so opening it is never
 * a guess, and it repeats no measured fact.
 */
const PRIMER_REGIONS_SUMMARY = "Sequence regions and template frame";

/**
 * The published top-strand span of the annealing footprint, or null when the
 * science did not resolve one. It is shown in the same top-strand frame as the
 * sequence bar, so a reverse primer's footprint is not left to be read as if it
 * ran left to right in primer order.
 */
function bindingSpanText(primer: AssemblyPrimerView): string | null {
  const { bindingStart, bindingEnd } = primer;
  if (bindingStart === null || bindingEnd === null || bindingEnd <= bindingStart) return null;
  return `template bases ${String(bindingStart + 1)}–${String(bindingEnd)}`;
}

/**
 * The pair's explicit non-silent state: a stale template/region and the
 * science's best-effort fallback. Both are text, not colour or icon only.
 */
export function PrimerPairFlags({
  bestEffort = null,
  targetTmCelsius = null,
  staleReason = null,
  testIdPrefix,
}: {
  readonly bestEffort?: boolean | null;
  readonly targetTmCelsius?: number | null;
  readonly staleReason?: string | null;
  readonly testIdPrefix: string;
}): JSX.Element | null {
  if (!staleReason && bestEffort !== true) return null;
  return (
    <div className="gibson-primers__flags" data-testid={`${testIdPrefix}-flags`}>
      <StaleNote staleReason={staleReason} testIdPrefix={testIdPrefix} />
      <BestEffortNote
        bestEffort={bestEffort}
        targetTmCelsius={targetTmCelsius}
        testIdPrefix={testIdPrefix}
      />
    </div>
  );
}

function StaleNote({
  staleReason,
  testIdPrefix,
}: {
  readonly staleReason: string | null;
  readonly testIdPrefix: string;
}): JSX.Element | null {
  if (!staleReason) return null;
  return (
    <p
      className="gibson-primers__stale"
      role="status"
      data-testid={`${testIdPrefix}-stale`}
      data-state="stale"
    >
      <span className="assembly-code">Stale design</span>: {staleReason}
    </p>
  );
}

function BestEffortNote({
  bestEffort,
  targetTmCelsius,
  testIdPrefix,
}: {
  readonly bestEffort: boolean | null;
  readonly targetTmCelsius: number | null;
  readonly testIdPrefix: string;
}): JSX.Element | null {
  if (bestEffort !== true) return null;
  const target =
    targetTmCelsius === null
      ? "the requested annealing Tm"
      : `the requested ${targetTmCelsius.toFixed(1)} °C annealing Tm`;
  return (
    <p
      className="gibson-primers__best-effort"
      role="status"
      data-testid={`${testIdPrefix}-best-effort`}
      data-state="best-effort"
    >
      <span className="assembly-code">Best-effort pair</span>
      {`: no candidate met every requested Tm, GC and 3′ clamp rule, so the science used the nearest design (${target}).`}
    </p>
  );
}

function PrimerFields({
  primer,
  side,
  position,
  onChange,
  nameLabel,
  sequenceLabel,
  nameFieldTestId,
  sequenceFieldTestId,
  reverseComplementTestId,
  fieldSegments,
}: {
  readonly primer: AssemblyPrimerView;
  readonly side: "forward" | "reverse";
  readonly position: 0 | 1;
  readonly onChange: PrimerWorkbenchRowProps["onChange"];
  readonly nameLabel: string;
  readonly sequenceLabel: string;
  readonly nameFieldTestId: string;
  readonly sequenceFieldTestId: string;
  readonly reverseComplementTestId: string;
  readonly fieldSegments: readonly PrimerFieldSegment[];
}): JSX.Element {
  const readOnly = onChange === undefined;
  const reversePatch = reverseComplementPatch(primer.sequence);
  const [selection, setSelection] = useState<PrimerSequenceSelection>(() => ({
    start: primer.sequence.length,
    end: primer.sequence.length,
  }));
  return (
    <div className="gibson-primer__fields">
      <label className="modal__field primer-field primer-field--name">
        {/* The row's side and facts line already name the primer; the label
         * stays its accessible name without crowding the compact name field. */}
        <span className="visually-hidden">{nameLabel}</span>
        <input
          value={primer.name}
          spellCheck={false}
          readOnly={readOnly}
          aria-label={primerControlName("name", position)}
          onChange={(event) => {
            onChange?.(side, { name: event.target.value });
          }}
          data-testid={nameFieldTestId}
        />
      </label>
      <div className="primer-field primer-field--sequence">
        <PrimerSequenceEditor
          sequence={primer.sequence}
          selection={selection}
          segments={fieldSegments}
          readOnly={readOnly}
          labelText={sequenceLabel}
          editorTestId={`${sequenceFieldTestId}-editor`}
          inputTestId={sequenceFieldTestId}
          readoutTestId={`${sequenceFieldTestId}-readout`}
          errorTestId={`${sequenceFieldTestId}-error`}
          idPrefix={`${sequenceFieldTestId}-`}
          segmentSummaryId={`${sequenceFieldTestId}-segment-summary`}
          readoutMode="selection"
          hideReadout
          onSelect={setSelection}
          onReplaceSequence={(sequence, nextSelection) => {
            setSelection(nextSelection);
            onChange?.(side, { sequence });
          }}
        />
      </div>
      <button
        type="button"
        className="link-button"
        disabled={readOnly || reversePatch === null}
        onClick={() => {
          if (reversePatch !== null) onChange?.(side, reversePatch);
        }}
        data-testid={reverseComplementTestId}
      >
        Reverse Complement
      </button>
    </div>
  );
}

/**
 * The row's compact structured metrics.
 *
 * Every value is a published fact from `primer-row-model.ts` or
 * `primer-inspection.ts`; the oligo itself stays only in the editable field
 * above, and the pair/amplicon remains the single status line below the rows.
 * `dt`/`dd` pairs keep each fact addressable without concatenated prose, including
 * the explicit coordinate frame and the orientation.
 */
function PrimerRowMetric({
  metric,
  label,
  value,
  testId,
  valueTestId,
}: {
  readonly metric: string;
  readonly label: string;
  readonly value: string;
  readonly testId: string;
  readonly valueTestId?: string;
}): JSX.Element {
  return (
    <div className="primer-row__metric" data-metric={metric} data-testid={testId}>
      <dt>{label}</dt> <dd data-testid={valueTestId}>{value}</dd>
    </div>
  );
}

function PrimerRowMetrics({
  facts,
  inspection,
  ids,
  showFactsLine,
  showInspectionLine,
}: {
  readonly facts: PrimerRowFacts;
  readonly inspection: PrimerInspectionRow;
  readonly ids: ResolvedWorkbenchIds;
  readonly showFactsLine: boolean;
  readonly showInspectionLine: boolean;
}): JSX.Element {
  const testId = (metric: string): string => `assembly-primer-metric-${ids.suffix}-${metric}`;
  return (
    <dl
      className="primer-row__metrics"
      data-testid={ids.inspectionTestId}
      aria-label={`${inspection.heading} ${inspection.name} measured facts`}
    >
      {showFactsLine ? (
        <>
          <PrimerRowMetric
            metric="length"
            label="length"
            value={facts.lengthText}
            testId={testId("length")}
            valueTestId={`${ids.sequenceFieldTestId}-length`}
          />
          <PrimerRowMetric
            metric="binding-tm"
            label="binding Tm"
            value={facts.tmValueText}
            testId={testId("binding-tm")}
          />
          {facts.overlapTmValueText === null ? null : (
            <PrimerRowMetric
              metric="overlap-tm"
              label="overlap Tm"
              value={facts.overlapTmValueText}
              testId={testId("overlap-tm")}
            />
          )}
          <PrimerRowMetric
            metric="tail-length"
            label="5' tail"
            value={facts.tailLengthText}
            testId={testId("tail-length")}
          />
          <PrimerRowMetric
            metric="binding-length"
            label="binding length"
            value={facts.bindingLengthText}
            testId={testId("binding-length")}
          />
          {facts.siteExtensionText === null ? null : (
            <PrimerRowMetric
              metric="site-extension"
              label="site extension"
              value={facts.siteExtensionText}
              testId={testId("site-extension")}
            />
          )}
        </>
      ) : null}
      {showInspectionLine ? (
        <>
          <PrimerRowMetric
            metric="gc"
            label="binding GC"
            value={inspection.gcValueText}
            testId={testId("gc")}
          />
          <PrimerRowMetric
            metric="orientation"
            label="orientation"
            value={inspection.orientationText}
            testId={testId("orientation")}
          />
          <PrimerRowMetric
            metric="binding-coords"
            label="template binding"
            value={inspection.bindingValueText}
            testId={testId("binding-coords")}
          />
          {inspection.sourceValueText === null ? null : (
            <PrimerRowMetric
              metric="source"
              label="source"
              value={inspection.sourceValueText}
              testId={testId("source")}
            />
          )}
        </>
      ) : null}
    </dl>
  );
}

function segmentDescription(segments: readonly PrimerSegment[]): string {
  const visible = segments.filter((segment) => segment.length > 0);
  if (visible.length === 0) return "no resolved segments";
  return visible
    .map((segment) => `${primerRegionLabel(segment.kind)} ${String(segment.length)} nt`)
    .join(", ");
}

function PrimerFootprintBar({
  segments,
  frame,
  label,
  testId,
}: {
  readonly segments: readonly PrimerSegment[];
  readonly frame: ReturnType<typeof primerDisplayFrame>;
  readonly label: string;
  readonly testId: string;
}): JSX.Element {
  return (
    <div
      className="gibson-primer__footprint"
      data-testid={testId}
      data-frame={frame}
      role="img"
      aria-label={`${label} sequence segments in ${frame} order: ${segmentDescription(segments)}`}
    >
      {segments.map((segment) => (
        <span
          className={`gibson-primer__segment gibson-primer__segment--${segment.kind}`}
          key={segment.kind}
          data-segment={segment.kind}
          style={{ flexGrow: segment.length }}
          title={`${primerRegionLabel(segment.kind)} ${String(segment.length)} nt`}
        />
      ))}
    </div>
  );
}

/** The visible, accessible legend for the segments the bar above reports. */
function PrimerSegmentLegend({
  rows,
  fieldSegments,
  heading,
  frame,
  testId,
  summaryId,
}: {
  readonly rows: readonly PrimerSegmentRow[];
  readonly fieldSegments: readonly PrimerFieldSegment[];
  readonly heading: string;
  readonly frame: ReturnType<typeof primerDisplayFrame>;
  readonly testId: string;
  readonly summaryId: string;
}): JSX.Element | null {
  const present = rows.filter((segment) => segment.present);
  if (present.length === 0) return null;
  const rangeOf = (kind: PrimerSegment["kind"]): PrimerFieldSegment | null =>
    fieldSegments.find((segment) => segment.kind === kind) ?? null;
  return (
    <ul
      className="gibson-primer__segments"
      id={summaryId}
      data-testid={testId}
      data-frame={frame}
      aria-label={`${heading} sequence segments`}
    >
      {present.map((segment) => {
        const range = rangeOf(segment.kind);
        return (
          <li
            className="gibson-primer__segment-item"
            key={segment.kind}
            data-segment={segment.kind}
          >
            <span
              className={`gibson-primer__swatch gibson-primer__swatch--${segment.kind}`}
              aria-hidden="true"
            />
            <span>{`${primerRegionLabel(segment.kind)} · ${String(segment.length)} nt`}</span>
            {range === null ? null : (
              <span className="visually-hidden">
                {` bases ${String(range.start + 1)}–${String(range.end)}`}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function PrimerFrameLine({
  side,
  rows,
  frame,
  testId,
}: {
  readonly side: "forward" | "reverse";
  readonly rows: readonly PrimerSegmentRow[];
  readonly frame: ReturnType<typeof primerDisplayFrame>;
  readonly testId: string;
}): JSX.Element {
  return (
    <p className="gibson-primer__frame" data-testid={testId} data-frame={frame}>
      {`Oligo 5′→3′ order (${primerFrameEnds(side)}): ${rows
        .map((segment) => primerRegionLabel(segment.kind))
        .join(" · ")}`}
    </p>
  );
}

function PrimerRegionList({
  primer,
  inspection,
  rows,
  frame,
  testId,
}: {
  readonly primer: AssemblyPrimerView;
  readonly inspection: PrimerInspectionRow;
  readonly rows: readonly PrimerSegmentRow[];
  readonly frame: ReturnType<typeof primerDisplayFrame>;
  readonly testId: string;
}): JSX.Element {
  return (
    <dl
      className="gibson-primer__split"
      data-testid={testId}
      data-frame={frame}
      aria-label={`${inspection.heading} ${inspection.name} sequence regions`}
    >
      {rows.map((segment) => (
        <div className="gibson-primer__region" key={segment.kind} data-segment={segment.kind}>
          <dt>{primerRegionLabel(segment.kind)}</dt>
          <dd>
            {segment.present ? <code>{segment.bases}</code> : <span>none</span>}
            {segment.kind === "binding" && bindingSpanText(primer) !== null && (
              <span className="gibson-primer__span">{bindingSpanText(primer)}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PrimerTerminalNotice({
  inspection,
  testId,
}: {
  readonly inspection: PrimerInspectionRow;
  readonly testId: string;
}): JSX.Element | null {
  if (inspection.terminalTailText === null) return null;
  return (
    <p
      className={
        inspection.terminalTailState === "expected-absent" ? "modal__hint" : "modal__error"
      }
      role={inspection.terminalTailState === "expected-absent" ? "status" : "alert"}
      data-testid={testId}
      data-state={inspection.terminalTailState ?? "unknown"}
    >
      {inspection.terminalTailText}
    </p>
  );
}

interface ResolvedWorkbenchIds {
  readonly suffix: string;
  readonly splitTestId: string;
  readonly footprintTestId: string;
  readonly inspectionTestId: string;
  readonly frameTestId: string;
  readonly terminalTestId: string;
  readonly regionsTestId: string;
  readonly nameFieldTestId: string;
  readonly sequenceFieldTestId: string;
  readonly reverseComplementTestId: string;
  readonly segmentsTestId: string;
  readonly copyTestId: string;
  readonly copyStatusTestId: string;
  readonly inspectTestId: string;
}

/** The caller's explicit id, or the row-derived one when omitted. */
function derivedId(explicit: string | undefined, derived: string): string {
  return explicit ?? derived;
}

function resolveWorkbenchIds(props: PrimerWorkbenchRowProps): ResolvedWorkbenchIds {
  const suffix = `${props.sectionId}-${String(props.position)}`;
  const prefix = props.fieldIdPrefix ?? "";
  const position = String(props.position);
  return {
    suffix,
    splitTestId: derivedId(props.splitTestId, `assembly-primer-split-${suffix}`),
    footprintTestId: derivedId(props.footprintTestId, `assembly-primer-footprint-${suffix}`),
    inspectionTestId: derivedId(props.inspectionTestId, `assembly-primer-inspection-${suffix}`),
    frameTestId: derivedId(props.frameTestId, `assembly-primer-frame-${suffix}`),
    terminalTestId: derivedId(props.terminalTestId, `assembly-primer-terminal-tail-${suffix}`),
    regionsTestId: derivedId(props.regionsTestId, `assembly-primer-regions-${suffix}`),
    nameFieldTestId: derivedId(props.nameFieldTestId, `${prefix}assembly-primer-name-${position}`),
    sequenceFieldTestId: derivedId(
      props.sequenceFieldTestId,
      `${prefix}assembly-primer-sequence-${position}`,
    ),
    reverseComplementTestId: derivedId(
      props.reverseComplementTestId,
      `${prefix}assembly-primer-reverse-complement-${suffix}`,
    ),
    segmentsTestId: derivedId(props.segmentsTestId, `assembly-primer-segments-${suffix}`),
    copyTestId: `assembly-primer-copy-${suffix}`,
    copyStatusTestId: `assembly-primer-copy-status-${suffix}`,
    inspectTestId: `assembly-primer-inspect-${suffix}`,
  };
}

interface ResolvedWorkbenchText {
  readonly fieldIdPrefix: string;
  readonly nameLabel: string;
  readonly sequenceLabel: string;
  readonly source: PrimerPairEditorProps["source"];
  readonly sourceFrameLabel: "source" | "original";
  readonly productTopology: PrimerPairEditorProps["productTopology"];
  readonly terminalReverse: boolean;
}

function resolveWorkbenchText(props: PrimerWorkbenchRowProps): ResolvedWorkbenchText {
  return {
    fieldIdPrefix: props.fieldIdPrefix ?? "",
    nameLabel: props.nameLabel ?? "Name",
    sequenceLabel: props.sequenceLabel ?? "Sequence (5′→3′)",
    source: props.source ?? null,
    sourceFrameLabel: props.sourceFrameLabel ?? "source",
    productTopology: props.productTopology,
    terminalReverse: props.terminalReverse ?? false,
  };
}

interface ResolvedWorkbenchLayout {
  readonly rowTag: "fieldset" | "article";
  readonly rowTestId: string | undefined;
  readonly lead: JSX.Element | null;
  readonly showFactsLine: boolean;
  readonly showInspectionLine: boolean;
  readonly showFrame: boolean;
}

function resolveWorkbenchLayout(props: PrimerWorkbenchRowProps): ResolvedWorkbenchLayout {
  return {
    rowTag: props.rowTag ?? "fieldset",
    rowTestId: props.rowTestId,
    lead: props.lead ?? null,
    showFactsLine: props.showFactsLine ?? true,
    showInspectionLine: props.showInspectionLine ?? true,
    showFrame: props.showFrame ?? true,
  };
}

type ResolvedWorkbenchPresentation = ResolvedWorkbenchText & ResolvedWorkbenchLayout;

function resolveWorkbenchPresentation(
  props: PrimerWorkbenchRowProps,
): ResolvedWorkbenchPresentation {
  return { ...resolveWorkbenchText(props), ...resolveWorkbenchLayout(props) };
}

function resolveWorkbenchRow(
  props: PrimerWorkbenchRowProps,
): ResolvedWorkbenchIds & ResolvedWorkbenchPresentation {
  return { ...resolveWorkbenchIds(props), ...resolveWorkbenchPresentation(props) };
}

/** The row's inspection value, with only the supplied options object keys. */
function rowInspection(
  primer: AssemblyPrimerView,
  side: "forward" | "reverse",
  source: PrimerPairEditorProps["source"],
  sourceFrameLabel: "source" | "original",
  productTopology: PrimerPairEditorProps["productTopology"],
  terminalReverse: boolean,
): PrimerInspectionRow {
  const options = {
    source: source ?? null,
    sourceFrameLabel,
    ...(productTopology === undefined ? {} : { productTopology }),
    ...(terminalReverse ? { terminalReverse } : {}),
  };
  return inspectPrimer(primer, side, options);
}

/**
 * Copy one oligo through the one write-only bridge command.
 *
 * This is the same system-clipboard entry point the primer design dialog and the
 * shell's copy command use: the sandboxed renderer never reaches the clipboard
 * directly and the main process owns the write. The workbench adds no clipboard
 * authority, buffer or fallback.
 */
async function copyPrimerSequence(text: string): Promise<boolean> {
  const bridge = window.slapgene;
  if (bridge === undefined) return false;
  const result = await bridge.copyText({ text });
  return result.ok;
}

interface CopyStatus {
  readonly copied: boolean;
  readonly text: string;
}

function PrimerCopyStatus({
  status,
  testId,
}: {
  readonly status: CopyStatus | null;
  readonly testId: string;
}): JSX.Element | null {
  if (status === null) return null;
  return (
    <p
      className={
        status.copied
          ? "modal__hint primer-row__copy-status"
          : "modal__error primer-row__copy-status"
      }
      role="status"
      data-testid={testId}
      data-state={status.copied ? "copied" : "refused"}
    >
      {status.text}
    </p>
  );
}

/**
 * The distinct binding inspector, rendered by the Fragment workspace's DNA
 * quadrant (see `fragments-step.tsx`), not beside the rows.
 *
 * It is a view of the published fields only. The template drawing comes from
 * `primer-binding-context.ts` through the same OVE-backed
 * `PrimerHybridizationPreview` the Add/Edit Primer dialog uses; when the caller
 * supplied no planned row or the science published no single-line footprint,
 * the named reason is shown and no template is fabricated. GC, mismatch and
 * model conditions live under the native keyboard-operable `Advanced analysis`
 * disclosure, which also states that this build publishes no further analysis
 * instead of leaving a dead control or inventing values.
 *
 * Ids are stable because only one inspector is on screen at a time; the caller
 * owns open/close state and focus restoration.
 */
const PRIMER_BINDING_INSPECTOR_ID = "assembly-primer-inspector";

interface PrimerBindingInspectorProps {
  readonly primer: AssemblyPrimerView;
  readonly side: "forward" | "reverse";
  /** `undefined` means the caller supplied no part; `null` means there is none. */
  readonly part: PlannedPart | null | undefined;
  /** View-only source annotations already in the planned template frame. */
  readonly templateFeatures?: readonly Feature[];
  readonly headingRef: RefObject<HTMLHeadingElement>;
  readonly onBack: () => void;
}

export function PrimerBindingInspector({
  primer,
  side,
  part,
  templateFeatures = [],
  headingRef,
  onBack,
}: PrimerBindingInspectorProps): JSX.Element {
  const facts = primerBindingInspectorFacts(primer, side);
  const context = primerBindingPrimerContext(part ?? null, primer, side, templateFeatures);
  // Reason: an unsupplied planned row is a caller wiring gap, not a row without
  // a template, so it gets its own true sentence instead of claiming the row
  // has no planned sequence.
  const reason =
    context !== null
      ? null
      : part === undefined
        ? "This workbench view was not given the row's planned template, so no base-level binding window is drawn."
        : primerBindingPrimerReason(part, primer, side);
  const testId = PRIMER_BINDING_INSPECTOR_ID;
  const templateStrand = side === "forward" ? "+" : "-";
  return (
    <section
      id={testId}
      className="primer-inspector"
      data-testid={testId}
      data-side={side}
      data-coordinate-frame="template"
      data-orientation={side}
      data-template-strand={templateStrand}
      aria-label={`${facts.label} binding inspector`}
    >
      <div className="primer-inspector__head">
        <h3
          className="primer-inspector__heading"
          tabIndex={-1}
          ref={headingRef}
          data-testid={`${testId}-heading`}
        >
          {`Primer binding · ${facts.label}`}
        </h3>
        <button
          type="button"
          className="link-button"
          onClick={onBack}
          data-testid={`${testId}-back`}
        >
          Back to map
        </button>
      </div>
      {/* The published span is in the planned template's local frame, not the
       * source molecule's coordinates; the label keeps the frame explicit. */}
      <p className="primer-inspector__context">
        <span>Template frame</span>
        <span data-testid={`${testId}-context`}>{facts.contextText ?? "unavailable"}</span>
      </p>
      <p className="primer-inspector__frame" data-testid={`${testId}-frame`}>
        {primerBindingFrameText(side)}
      </p>
      {context === null ? (
        <p className="modal__hint" data-testid={`${testId}-unavailable`}>
          {reason ?? "The binding context is unavailable for this primer."}
        </p>
      ) : (
        <PrimerHybridizationPreview
          document={context.document}
          hybridization={context.hybridization}
          siteIndex={0}
          primerName={facts.label}
          showExtensionTail={false}
        />
      )}
      <dl className="primer-inspector__facts" data-testid={`${testId}-facts`}>
        <div>
          <dt>Binding direction</dt>
          <dd data-testid={`${testId}-facts-direction`}>{facts.directionText}</dd>
        </div>
        <div>
          <dt>Binding Tm</dt>
          <dd data-testid={`${testId}-facts-tm`}>{facts.tmText}</dd>
        </div>
        <div>
          <dt>Binding length</dt>
          <dd data-testid={`${testId}-facts-length`}>{facts.lengthText}</dd>
        </div>
        <div>
          <dt>Binding sites</dt>
          <dd data-testid={`${testId}-facts-sites`}>{facts.sitesText}</dd>
        </div>
        <div>
          <dt>Unpaired 5′ extension</dt>
          <dd data-testid={`${testId}-facts-extension`}>{facts.extensionText}</dd>
        </div>
      </dl>
      <details className="primer-inspector__advanced">
        <summary>Advanced analysis</summary>
        <dl className="primer-inspector__advanced-facts">
          <div>
            <dt>Binding GC</dt>
            <dd data-testid={`${testId}-facts-gc`}>{facts.gcValueText}</dd>
          </div>
          <div>
            <dt>Mismatches</dt>
            <dd data-testid={`${testId}-facts-mismatch`}>{facts.mismatchText}</dd>
          </div>
          <div>
            <dt>Tm model</dt>
            <dd data-testid={`${testId}-facts-model`}>{facts.modelText}</dd>
          </div>
        </dl>
        <p className="modal__hint">{facts.advancedReason}</p>
      </details>
      {facts.selectedText === null ? null : (
        <p className="modal__hint" data-testid={`${testId}-selected`}>
          {facts.selectedText}
        </p>
      )}
    </section>
  );
}

/** Copy state and the one write path, kept out of the row's render branches. */
function usePrimerCopy(
  sideLabel: string,
  sequence: string,
): { readonly status: CopyStatus | null; readonly copy: () => void } {
  const [status, setStatus] = useState<CopyStatus | null>(null);
  const copy = (): void => {
    setStatus(null);
    const refused =
      "The system clipboard refused the copy; select the sequence and copy it manually.";
    void copyPrimerSequence(sequence).then(
      (copied) => {
        setStatus(
          copied
            ? { copied, text: `${sideLabel} primer sequence copied.` }
            : { copied, text: refused },
        );
      },
      () => {
        setStatus({ copied: false, text: refused });
      },
    );
  };
  return { status, copy };
}

/** The row's two keyboard-operable actions. */
function PrimerRowActions({
  ids,
  sideLabel,
  copyDisabled,
  inspectOpen,
  showInspect,
  onCopy,
  onInspect,
  canvasId,
}: {
  readonly ids: ResolvedWorkbenchIds;
  readonly sideLabel: string;
  readonly copyDisabled: boolean;
  readonly inspectOpen: boolean;
  readonly showInspect: boolean;
  readonly onCopy: () => void;
  readonly onInspect: (opener: HTMLElement | null) => void;
  readonly canvasId: string;
}): JSX.Element {
  return (
    <span className="primer-row__actions">
      <button
        type="button"
        className="link-button"
        disabled={copyDisabled}
        aria-label={`Copy ${sideLabel} primer sequence`}
        onClick={onCopy}
        data-testid={ids.copyTestId}
      >
        Copy
      </button>
      {showInspect ? (
        /* Inspect opens the DNA quadrant's binding view; `aria-controls` names
         * that view while it is on screen, and `aria-expanded` carries the
         * state when it is not. */
        <button
          type="button"
          className="link-button"
          aria-label={`Inspect ${sideLabel} primer binding`}
          aria-expanded={inspectOpen}
          aria-controls={inspectOpen ? canvasId : undefined}
          onClick={(event) => {
            onInspect(event.currentTarget);
          }}
          data-testid={ids.inspectTestId}
        >
          Inspect
        </button>
      ) : null}
    </span>
  );
}

/**
 * One primer's complete workbench row.
 *
 * Both rows draw their bar, legend and region list in the primer's own 5'->3'
 * order, directly beneath the editable 5'->3' oligo field, so a reverse row
 * cannot be mistaken for a mirrored template drawing. Template-frame binding
 * coordinates stay named as template facts in the facts line and inspector. A
 * reverse-complement plan with no resolved footprint still shows the full
 * oligo and the fields, because editing is what the panel is for.
 *
 * The two tall diagnostic blocks (the template-frame sentence and the per-region
 * split list) are grouped behind one collapsed disclosure so both panels' rows
 * stay compact and identical in shape at desktop size. The disclosure holds no
 * state: the facts line, footprint bar, GC/strand/source line, terminal-tail
 * notice, flags and both editable fields stay outside it and keep their ids.
 */
export function PrimerWorkbenchRow(props: PrimerWorkbenchRowProps): JSX.Element {
  const ids = resolveWorkbenchRow(props);
  const inspection = rowInspection(
    props.primer,
    props.side,
    ids.source,
    ids.sourceFrameLabel,
    ids.productTopology,
    ids.terminalReverse,
  );
  const facts = primerRowFacts(props.primer, props.position, null);
  const sideLabel = props.side === "forward" ? "Forward" : "Reverse";
  const primerName = props.primer.name.trim();
  const rowIdentity = primerName === "" ? sideLabel : `${sideLabel} · ${primerName}`;
  const { status: copyStatus, copy } = usePrimerCopy(sideLabel, props.primer.sequence);
  const inspectOpen = props.inspectedSide === props.side;
  const onInspect = props.onInspect;
  const frame = primerDisplayFrame(props.side);
  const displayRows = primerSegmentsInFrame(inspection.segmentRows, props.side);
  const barSegments = primerSegmentsInFrame(inspection.segments, props.side);
  const Wrapper = ids.rowTag === "article" ? "article" : "fieldset";
  return (
    <Wrapper
      className="assembly-primer"
      /* The visible facts line already opens with the same "Primer 1 …" prefix,
       * so a visible legend would repeat it; the group keeps its name for
       * assistive tech through the fieldset's accessible label instead. */
      aria-label={ids.rowTag === "fieldset" ? `Primer ${String(props.position + 1)}` : undefined}
      data-testid={ids.rowTestId}
      data-primer-side={props.side}
    >
      {ids.lead}
      {/* One wrapping meta line per row: the side, the measured facts, the
       * GC/strand/source line and the row's Copy/Inspect actions share a single
       * flex line and wrap together instead of stacking separate blocks. */}
      <div className="primer-row__meta">
        <span className="gibson-primer__side">{rowIdentity}</span>
        <PrimerRowMetrics
          facts={facts}
          inspection={inspection}
          ids={ids}
          showFactsLine={ids.showFactsLine}
          showInspectionLine={ids.showInspectionLine}
        />
        <PrimerRowActions
          ids={ids}
          sideLabel={sideLabel}
          copyDisabled={props.primer.sequence.length === 0}
          inspectOpen={inspectOpen}
          /* The retained last-valid and other read-only snapshots have no live
           * template to inspect, the Vector panel exposes none, and a row with
           * no workspace binding view has nothing to open, so none of them gets
           * a dead Inspect control. */
          showInspect={
            props.onChange !== undefined && props.showInspect !== false && onInspect !== undefined
          }
          onCopy={copy}
          onInspect={(opener) => {
            onInspect?.(props.side, opener);
          }}
          canvasId={PRIMER_BINDING_INSPECTOR_ID}
        />
      </div>
      <PrimerFields
        primer={props.primer}
        side={props.side}
        position={props.position}
        onChange={props.onChange}
        nameLabel={ids.nameLabel}
        sequenceLabel={ids.sequenceLabel}
        nameFieldTestId={ids.nameFieldTestId}
        sequenceFieldTestId={ids.sequenceFieldTestId}
        reverseComplementTestId={ids.reverseComplementTestId}
        fieldSegments={inspection.fieldSegments}
      />
      <PrimerFootprintBar
        segments={barSegments}
        frame={frame}
        label={inspection.heading}
        testId={ids.footprintTestId}
      />
      <div className="primer-row__regions-line">
        <PrimerSegmentLegend
          rows={displayRows}
          fieldSegments={inspection.fieldSegments}
          heading={inspection.heading}
          frame={frame}
          testId={ids.segmentsTestId}
          summaryId={`${ids.sequenceFieldTestId}-segment-summary`}
        />
        <details className="primer-row__regions" data-testid={ids.regionsTestId}>
          <summary>{PRIMER_REGIONS_SUMMARY}</summary>
          <div className="primer-row__regions-body">
            {ids.showFrame ? (
              <PrimerFrameLine
                side={props.side}
                rows={displayRows}
                frame={frame}
                testId={ids.frameTestId}
              />
            ) : null}
            <PrimerRegionList
              primer={props.primer}
              inspection={inspection}
              rows={displayRows}
              frame={frame}
              testId={ids.splitTestId}
            />
          </div>
        </details>
        {/* Copy feedback shares this already-occupied line (the disclosure
         * summary owns its 24 px target there), so a confirmation adds no net
         * vertical flow and cannot push the pair status or the best-effort
         * notice out of the fixed 1280x800 lower-left quadrant. */}
        <PrimerCopyStatus status={copyStatus} testId={ids.copyStatusTestId} />
      </div>
      <PrimerTerminalNotice inspection={inspection} testId={ids.terminalTestId} />
    </Wrapper>
  );
}

function AmpliconStatus({
  amplicon,
  refusal,
  sectionId,
  bestEffort,
  staleReason,
}: {
  readonly amplicon: PrimerPairEditorProps["amplicon"];
  readonly refusal: PrimerPairEditorProps["refusal"];
  readonly sectionId: string;
  readonly bestEffort: boolean | null;
  readonly staleReason: string | null;
}): JSX.Element {
  if (amplicon === null) {
    return (
      <p
        className="modal__error primer-pair__status"
        role="alert"
        data-testid={`assembly-primer-edit-error-${sectionId}`}
      >
        <span
          className="assembly-code"
          data-testid={`assembly-primer-edit-error-code-${sectionId}`}
        >
          {refusal?.code ?? "assembly.wizard.primers-required"}
        </span>
        : {refusal?.message ?? "The edited pair has no amplified product yet"}
      </p>
    );
  }
  const satisfies = staleReason === null && bestEffort === false;
  return (
    <p
      className="assembly-wizard__facts primer-pair__status"
      data-testid={`assembly-row-amplicon-${sectionId}`}
      data-state={satisfies ? "satisfied" : undefined}
      data-constraint-state={satisfies ? "satisfied" : undefined}
    >
      {satisfies ? "Satisfies requested constraints · " : ""}
      {ampliconRowText(amplicon)}
    </p>
  );
}

/**
 * True only when a retained pair exists and the live pair cannot stand for it:
 * the live pair is refused, stale, or has been cleared outright.
 */
function showsLastValid(args: {
  readonly lastValid: PrimerPairLastValid | null;
  readonly livePair: AssemblyPrimerPairView | null;
  readonly refusal: PrimerPairEditorProps["refusal"];
  readonly staleReason: string | null;
}): boolean {
  if (args.lastValid === null) return false;
  if (args.livePair === null) return true;
  return args.refusal !== null || args.staleReason !== null;
}

/**
 * The retained pair, read-only.
 *
 * It reuses `PrimerWorkbenchRow` with no `onChange`, which is the same markup
 * the editable rows use with both fields `readOnly`; nothing here re-measures,
 * revalidates or offers the pair to the run. A distinct section id and field id
 * prefix keep its ids apart from the live pair's.
 */
function LastValidPairView({
  lastValid,
  sectionId,
  productTopology,
  terminalReverse,
  testIdPrefix,
}: {
  readonly lastValid: PrimerPairLastValid;
  readonly sectionId: string;
  readonly productTopology?: PrimerPairEditorProps["productTopology"];
  readonly terminalReverse: boolean;
  readonly testIdPrefix: string;
}): JSX.Element {
  const rowSectionId = `${sectionId}-last-valid`;
  return (
    <div
      className="assembly-primers"
      data-testid={`${testIdPrefix}-last-valid`}
      data-state="last-valid"
    >
      <p className="assembly-wizard__facts">
        <span className="assembly-code">Last valid design</span>: kept read-only for reference; it
        is not the edited pair and cannot be assembled from here.
      </p>
      {(["forward", "reverse"] as const).map((side, position) => (
        <PrimerWorkbenchRow
          key={side}
          side={side}
          position={position === 0 ? 0 : 1}
          primer={lastValid.pair[side]}
          onChange={undefined}
          sectionId={rowSectionId}
          fieldIdPrefix={`${rowSectionId}-`}
          source={null}
          productTopology={productTopology}
          terminalReverse={terminalReverse}
        />
      ))}
      {lastValid.amplicon === null ? null : (
        <p className="assembly-wizard__facts" data-testid={`${testIdPrefix}-last-valid-amplicon`}>
          {ampliconRowText(lastValid.amplicon)}
        </p>
      )}
    </div>
  );
}

interface PrimerPairEditorDefaults {
  readonly fieldIdPrefix: string;
  readonly nameLabel: string;
  readonly sequenceLabel: string;
  readonly source: PrimerPairEditorProps["source"];
  readonly terminalReverse: boolean;
  readonly bestEffort: boolean | null;
  readonly targetTmCelsius: number | null;
  readonly staleReason: string | null;
  readonly lastValid: PrimerPairLastValid | null;
}

function primerPairDefaults(props: PrimerPairEditorProps): PrimerPairEditorDefaults {
  return {
    fieldIdPrefix: props.fieldIdPrefix ?? "",
    nameLabel: props.nameLabel ?? "Name",
    sequenceLabel: props.sequenceLabel ?? "Sequence (5′→3′)",
    source: props.source ?? null,
    terminalReverse: props.terminalReverse ?? false,
    bestEffort: props.bestEffort ?? null,
    targetTmCelsius: props.targetTmCelsius ?? null,
    staleReason: props.staleReason ?? null,
    lastValid: props.lastValid ?? null,
  };
}

interface PrimerPairEditorBodyProps extends PrimerPairEditorDefaults {
  readonly pair: AssemblyPrimerPairView;
  readonly amplicon: PrimerPairEditorProps["amplicon"];
  readonly refusal: PrimerPairEditorProps["refusal"];
  readonly origin: PrimerPairOrigin;
  readonly onChange: PrimerPairEditorProps["onChange"];
  readonly sectionId: string;
  readonly productTopology?: PrimerPairEditorProps["productTopology"];
  readonly inspectedSide?: "forward" | "reverse" | null | undefined;
  readonly onInspect?: PrimerPairEditorProps["onInspect"];
}

function PrimerPairEditorBody({
  pair,
  amplicon,
  refusal,
  origin,
  onChange,
  sectionId,
  productTopology,
  inspectedSide,
  onInspect,
  fieldIdPrefix,
  nameLabel,
  sequenceLabel,
  source,
  terminalReverse,
  bestEffort,
  targetTmCelsius,
  staleReason,
  lastValid,
}: PrimerPairEditorBodyProps): JSX.Element {
  return (
    <div className="assembly-primers" data-testid={`assembly-row-primers-${sectionId}`}>
      {(["forward", "reverse"] as const).map((side, position) => (
        <PrimerWorkbenchRow
          key={side}
          side={side}
          position={position === 0 ? 0 : 1}
          primer={pair[side]}
          onChange={onChange}
          sectionId={sectionId}
          fieldIdPrefix={fieldIdPrefix}
          nameLabel={nameLabel}
          sequenceLabel={sequenceLabel}
          source={source}
          productTopology={productTopology}
          terminalReverse={terminalReverse}
          inspectedSide={inspectedSide}
          onInspect={onInspect}
        />
      ))}
      <AmpliconStatus
        amplicon={amplicon}
        refusal={refusal}
        sectionId={sectionId}
        bestEffort={bestEffort}
        staleReason={staleReason}
      />
      <PrimerPairFlags
        bestEffort={bestEffort}
        targetTmCelsius={targetTmCelsius}
        staleReason={staleReason}
        testIdPrefix={`assembly-primer-${sectionId}`}
      />
      {origin === "edited" ? (
        <p className="assembly-wizard__facts" data-testid={`assembly-primer-origin-${sectionId}`}>
          Pair edited by hand and revalidated by the science; there is no fallback to the designed
          pair.
        </p>
      ) : null}
      {showsLastValid({ lastValid, livePair: pair, refusal, staleReason }) && lastValid !== null ? (
        <LastValidPairView
          lastValid={lastValid}
          sectionId={sectionId}
          productTopology={productTopology}
          terminalReverse={terminalReverse}
          testIdPrefix={`assembly-primer-${sectionId}`}
        />
      ) : null}
    </div>
  );
}

/** Reserve the two workbench positions without implying an editable pair. */
export function EmptyPrimerRows(): JSX.Element {
  return (
    <>
      {(["forward", "reverse"] as const).map((side) => (
        <div key={side} className="assembly-primer primer-row--empty" data-primer-side={side}>
          <span className="gibson-primer__side">{side === "forward" ? "Forward" : "Reverse"}</span>
          <span className="modal__hint">No sequence</span>
        </div>
      ))}
    </>
  );
}

export function PrimerPairEditor(props: PrimerPairEditorProps): JSX.Element {
  if (props.pair === null) {
    return (
      <div className="assembly-primers" data-testid={`assembly-row-primers-${props.sectionId}`}>
        <PrimerPairFlags
          staleReason={props.staleReason ?? null}
          testIdPrefix={`assembly-primer-${props.sectionId}`}
        />
        {props.missingReason ?? null}
        {showsLastValid({
          lastValid: props.lastValid ?? null,
          livePair: null,
          refusal: props.refusal,
          staleReason: props.staleReason ?? null,
        }) && props.lastValid != null ? (
          <LastValidPairView
            lastValid={props.lastValid}
            sectionId={props.sectionId}
            productTopology={props.productTopology}
            terminalReverse={props.terminalReverse ?? false}
            testIdPrefix={`assembly-primer-${props.sectionId}`}
          />
        ) : props.missingReason !== undefined ? (
          <EmptyPrimerRows />
        ) : null}
      </div>
    );
  }
  return <PrimerPairEditorBody {...props} {...primerPairDefaults(props)} pair={props.pair} />;
}
