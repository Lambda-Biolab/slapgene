/**
 * The Vector step's designed-pair workbench (UI-7, GP7).
 *
 * It is the same editable row body the Fragment panel uses (`PrimerWorkbenchRow`
 * from `PrimerPairEditor.tsx`): the full 5'->3' oligo, the 5' tail / 5' site
 * extension / 3' annealing split, the binding footprint in *source*
 * coordinates, the strand, the annealing and overlap Tm, GC, the science's
 * best-effort signal, the primer name and the two edit fields. The Vector pair
 * is designed without Gibson extensions, so a 5' tail is reported as absent
 * when the published footprint covers the whole sequence; the site extension
 * slot says `none` for the same reason.
 *
 * Coordinates come from `vectorPrimerRows`, the same `originalSpan` remap the
 * preview's `vectorPrimerFootprints` draws, so the panel and the map cannot
 * disagree. GC is `gcPercent` from the science output, forwarded by
 * `designVectorPrimers`; the panel never derives it from the sequence. On a
 * reverse-complement plan the source coordinate cannot be named, but the pair's
 * sequence, Tm and GC are still published and shown.
 *
 * The panel does not revalidate. An edit is one `onEdit` patch per keystroke;
 * the parent revalidates through `revalidatePrimerPair`, stores the attempted
 * text and passes the refusal back in `editRefusal`. The parent also owns the
 * stale sentence: this component only renders what it is given and never falls
 * back to the generated pair.
 */
import type { JSX } from "react";

import type { AssemblyPrimerView } from "../../assembly-model";
import {
  vectorPrimerRows,
  type VectorPrimerFacts,
  type VectorPrimerRow,
} from "./gibson-preview-model";
import { EmptyPrimerRows, PrimerPairFlags, PrimerWorkbenchRow } from "./PrimerPairEditor";

export interface VectorPrimerPanelProps {
  readonly design: VectorPrimerFacts | null;
  /** The planned part's origin; the frame the design's bindings were measured in. */
  readonly origin: number;
  /** The source molecule's length; the frame the panel reports. */
  readonly sourceLength: number;
  readonly orientation?: "+" | "-";
  /** The caller's named refusal, rendered verbatim above the rows. */
  readonly error?: { readonly code: string; readonly message: string } | null;
  readonly designing?: boolean;
  /** Shown when no pair exists; the caller owns the sentence. */
  readonly emptyReason?: string | null;
  /** One patch per keystroke; the parent revalidates and owns the refusal. */
  readonly onEdit?:
    | ((
        side: "forward" | "reverse",
        patch: { readonly name?: string; readonly sequence?: string },
      ) => void)
    | undefined;
  /** The revalidation refusal for an edited pair; the typed text stays visible. */
  readonly editRefusal?: { readonly code: string; readonly message: string } | null | undefined;
  /** The science's nearest-candidate fallback for this pair. */
  readonly bestEffort?: boolean | null | undefined;
  /** The annealing target the pair was chosen against. */
  readonly targetTmCelsius?: number | null | undefined;
  /** Explicit text when the template/region moved since the design. */
  readonly staleReason?: string | null | undefined;
  /** True when the pair on screen came from a manual edit, not the design. */
  readonly edited?: boolean | undefined;
  /**
   * The last vector pair the science accepted. When the live pair is refused or
   * has been cleared, this is rendered read-only beside it and is never
   * editable or used as a create input.
   */
  readonly lastValid?: VectorPrimerFacts | null | undefined;
  readonly testId?: string;
}

/**
 * The designed pair in `PrimerWorkbenchRow`'s view shape.
 *
 * `VectorPrimerFacts` publishes the full sequence and the binding span, not the
 * split strings, so the split is recovered from the 3' end: the science's
 * binding footprint is the 3' annealer, and any published 5' difference is the
 * tail. This panel never measures a Tm or GC itself.
 */
function vectorPrimerView(
  design: VectorPrimerFacts,
  side: "forward" | "reverse",
): AssemblyPrimerView {
  const primer = design[side];
  const bindingLength = Math.max(0, primer.bindingEnd - primer.bindingStart);
  const sequence = primer.sequence;
  const bindingRegion =
    bindingLength === 0
      ? sequence
      : sequence.length <= bindingLength
        ? sequence
        : sequence.slice(sequence.length - bindingLength);
  const tail = sequence.slice(0, sequence.length - bindingRegion.length);
  return {
    name: primer.name,
    sequence,
    bindingRegion,
    tail,
    // The vector pair is designed without a Gibson tail or a restored
    // restriction half-site; an empty segment is the published fact.
    siteExtension: "",
    overlapLength: tail.length,
    tmCelsius: primer.tmCelsius,
    // `pcr-primer-design` publishes no separate tail Tm for the vector pair.
    overlapTmCelsius: null,
    gcPercent: primer.gcPercent ?? Number.NaN,
    bindingStart: primer.bindingStart,
    bindingEnd: primer.bindingEnd,
    // `pcr-primer-design` has no phosphorylation parameter, so the vector pair
    // publishes no request rather than inventing one.
    phosphorylated5Prime: false,
  };
}

function BusyNote({
  designing,
  testId,
}: {
  readonly designing: boolean;
  readonly testId: string;
}): JSX.Element | null {
  if (!designing) return null;
  return (
    <p className="modal__hint" data-testid={`${testId}-busy`}>
      Designing the vector pair…
    </p>
  );
}

function ErrorNote({
  error,
  testId,
}: {
  readonly error: VectorPrimerPanelProps["error"];
  readonly testId: string;
}): JSX.Element | null {
  if (error === null || error === undefined) return null;
  return (
    <p className="gibson-primers__error" role="alert" data-testid={`${testId}-error`}>
      <span className="assembly-code" data-testid={`${testId}-error-code`}>
        {error.code}
      </span>
      : {error.message}
    </p>
  );
}

function EditErrorNote({
  refusal,
  testId,
}: {
  readonly refusal: VectorPrimerPanelProps["editRefusal"];
  readonly testId: string;
}): JSX.Element | null {
  if (refusal === null || refusal === undefined) return null;
  return (
    <p className="gibson-primers__error" role="alert" data-testid={`${testId}-edit-error`}>
      <span className="assembly-code" data-testid={`${testId}-edit-error-code`}>
        {refusal.code}
      </span>
      : {refusal.message}
    </p>
  );
}

function EmptyNote({
  show,
  emptyReason,
  testId,
}: {
  readonly show: boolean;
  readonly emptyReason: string | null | undefined;
  readonly testId: string;
}): JSX.Element | null {
  if (!show) return null;
  return (
    <p className="modal__hint" data-testid={`${testId}-empty`}>
      {emptyReason ?? "No vector pair is designed yet."}
    </p>
  );
}

function DesignedPrimers({
  design,
  rows,
  orientation,
  origin,
  sourceLength,
  onEdit,
  ampliconLabel,
  testId,
}: {
  readonly design: VectorPrimerFacts;
  readonly rows: readonly VectorPrimerRow[];
  readonly orientation: "+" | "-";
  readonly origin: number;
  readonly sourceLength: number;
  readonly onEdit: VectorPrimerPanelProps["onEdit"];
  /** `Amplified vector` for a live pair; `Last valid amplicon` after a refusal. */
  readonly ampliconLabel: string;
  readonly testId: string;
}): JSX.Element {
  return (
    <>
      {orientation === "-" ? (
        <p className="modal__hint" data-testid={`${testId}-reverse`}>
          The plan uses the reverse complement, so the designed pair binds the bottom strand and no
          top-strand source coordinate is published. The pair&apos;s sequence, Tm and GC are still
          shown; switch Vector orientation to Forward (+) to read the footprints.
        </p>
      ) : null}
      {rows.map((row, index) => (
        <PrimerWorkbenchRow
          key={row.side}
          side={row.side}
          position={index === 0 ? 0 : 1}
          primer={vectorPrimerView(design, row.side)}
          onChange={onEdit}
          sectionId="vector"
          rowTag="article"
          rowTestId={`${testId}-${row.side}`}
          splitTestId={`${testId}-split-${row.side}`}
          footprintTestId={`${testId}-footprint-${row.side}`}
          inspectionTestId={`${testId}-facts-${row.side}`}
          frameTestId={`${testId}-frame-${row.side}`}
          terminalTestId={`${testId}-terminal-${row.side}`}
          regionsTestId={`${testId}-regions-${row.side}`}
          nameFieldTestId={`${testId}-name-${row.side}`}
          sequenceFieldTestId={`${testId}-sequence-${row.side}`}
          reverseComplementTestId={`${testId}-reverse-complement-${row.side}`}
          segmentsTestId={`${testId}-segments-${row.side}`}
          source={orientation === "+" && sourceLength > 0 ? { origin, length: sourceLength } : null}
          sourceFrameLabel="original"
          /* The vector pair is designed on the vector plan; this panel has no
           * base-level template window, so it offers Copy but not Inspect. */
          showInspect={false}
        />
      ))}
      <p className="gibson-primers__amplified" data-testid={`${testId}-amplicon`}>
        {`${ampliconLabel}: ${design.amplicon.length.toLocaleString("en-US")} bp`}
      </p>
    </>
  );
}

/**
 * The retained vector pair, read-only.
 *
 * The live design can hold a typed oligo the science refused while its
 * amplicon still names the last accepted product; this block is the pair that
 * amplicon actually belongs to, so the two can never be read as one design.
 */
function LastValidVectorPair({
  design,
  orientation,
  origin,
  sourceLength,
  testId,
  showAmplicon,
}: {
  readonly design: VectorPrimerFacts;
  readonly orientation: "+" | "-";
  readonly origin: number;
  readonly sourceLength: number;
  readonly testId: string;
  readonly showAmplicon: boolean;
}): JSX.Element {
  return (
    <div className="gibson-primers" data-testid={`${testId}-last-valid`} data-state="last-valid">
      <p className="modal__hint">
        <span className="assembly-code">Last valid design</span>: kept read-only for reference; it
        is not the edited pair and cannot be assembled from here.
      </p>
      {(["forward", "reverse"] as const).map((side, index) => (
        <PrimerWorkbenchRow
          key={side}
          side={side}
          position={index === 0 ? 0 : 1}
          primer={vectorPrimerView(design, side)}
          onChange={undefined}
          sectionId="vector-last-valid"
          rowTag="article"
          rowTestId={`${testId}-last-valid-${side}`}
          splitTestId={`${testId}-last-valid-split-${side}`}
          footprintTestId={`${testId}-last-valid-footprint-${side}`}
          inspectionTestId={`${testId}-last-valid-facts-${side}`}
          frameTestId={`${testId}-last-valid-frame-${side}`}
          terminalTestId={`${testId}-last-valid-terminal-${side}`}
          regionsTestId={`${testId}-last-valid-regions-${side}`}
          nameFieldTestId={`${testId}-last-valid-name-${side}`}
          sequenceFieldTestId={`${testId}-last-valid-sequence-${side}`}
          reverseComplementTestId={`${testId}-last-valid-reverse-complement-${side}`}
          segmentsTestId={`${testId}-last-valid-segments-${side}`}
          source={orientation === "+" && sourceLength > 0 ? { origin, length: sourceLength } : null}
          sourceFrameLabel="original"
          showInspect={false}
        />
      ))}
      {showAmplicon ? (
        <p className="gibson-primers__amplified" data-testid={`${testId}-last-valid-amplicon`}>
          {`Last valid amplicon: ${design.amplicon.length.toLocaleString("en-US")} bp`}
        </p>
      ) : null}
    </div>
  );
}

interface VectorPrimerDefaults {
  readonly orientation: "+" | "-";
  readonly origin: number;
  readonly sourceLength: number;
  readonly error: VectorPrimerPanelProps["error"];
  readonly designing: boolean;
  readonly emptyReason: string | null;
  readonly onEdit: VectorPrimerPanelProps["onEdit"];
  readonly editRefusal: VectorPrimerPanelProps["editRefusal"];
  readonly bestEffort: boolean | null;
  readonly targetTmCelsius: number | null;
  readonly staleReason: string | null;
  readonly edited: boolean;
  readonly lastValid: VectorPrimerFacts | null;
}

/** The panel's own chrome and edit wiring. */
function vectorPanelDefaults(
  props: VectorPrimerPanelProps,
): Pick<
  VectorPrimerDefaults,
  | "orientation"
  | "origin"
  | "sourceLength"
  | "error"
  | "designing"
  | "emptyReason"
  | "onEdit"
  | "editRefusal"
> {
  return {
    orientation: props.orientation ?? "+",
    origin: props.origin,
    sourceLength: props.sourceLength,
    error: props.error ?? null,
    designing: props.designing ?? false,
    emptyReason: props.emptyReason ?? null,
    onEdit: props.onEdit,
    editRefusal: props.editRefusal ?? null,
  };
}

/** The pair's flags and its retained last-valid snapshot. */
function vectorPairDefaults(
  props: VectorPrimerPanelProps,
): Pick<
  VectorPrimerDefaults,
  "bestEffort" | "targetTmCelsius" | "staleReason" | "edited" | "lastValid"
> {
  return {
    bestEffort: props.bestEffort ?? null,
    targetTmCelsius: props.targetTmCelsius ?? null,
    staleReason: props.staleReason ?? null,
    edited: props.edited ?? false,
    lastValid: props.lastValid ?? null,
  };
}

function vectorPrimerDefaults(props: VectorPrimerPanelProps): VectorPrimerDefaults {
  return { ...vectorPanelDefaults(props), ...vectorPairDefaults(props) };
}

function VectorPrimerEmpty({
  testId,
  ...defaults
}: { readonly testId: string } & VectorPrimerDefaults): JSX.Element {
  return (
    <section className="gibson-primers" aria-label="Designed vector primers">
      <h3 className="gibson-primers__title">Vector primers</h3>
      <BusyNote designing={defaults.designing} testId={testId} />
      <ErrorNote error={defaults.error} testId={testId} />
      <PrimerPairFlags staleReason={defaults.staleReason} testIdPrefix={testId} />
      <EmptyNote
        show={!defaults.designing && defaults.error === null}
        emptyReason={defaults.emptyReason}
        testId={testId}
      />
      {defaults.lastValid === null ? (
        <EmptyPrimerRows />
      ) : (
        <LastValidVectorPair
          design={defaults.lastValid}
          orientation={defaults.orientation}
          origin={defaults.origin}
          sourceLength={defaults.sourceLength}
          testId={testId}
          showAmplicon
        />
      )}
    </section>
  );
}

function VectorPrimerBody({
  design,
  testId,
  ...defaults
}: {
  readonly design: VectorPrimerFacts;
  readonly testId: string;
} & VectorPrimerDefaults): JSX.Element {
  const rows = vectorPrimerRows(design, {
    origin: defaults.origin,
    sourceLength: defaults.sourceLength,
    orientation: defaults.orientation,
  });
  return (
    <section className="gibson-primers" aria-label="Designed vector primers" data-testid={testId}>
      <h3 className="gibson-primers__title">Vector primers</h3>
      <BusyNote designing={defaults.designing} testId={testId} />
      <ErrorNote error={defaults.error} testId={testId} />
      <PrimerPairFlags
        bestEffort={defaults.bestEffort}
        targetTmCelsius={defaults.targetTmCelsius}
        staleReason={defaults.staleReason}
        testIdPrefix={testId}
      />
      <EditErrorNote refusal={defaults.editRefusal} testId={testId} />
      <DesignedPrimers
        design={design}
        rows={rows}
        orientation={defaults.orientation}
        origin={defaults.origin}
        sourceLength={defaults.sourceLength}
        onEdit={defaults.onEdit}
        ampliconLabel={defaults.editRefusal === null ? "Amplified vector" : "Last valid amplicon"}
        testId={testId}
      />
      {defaults.lastValid === null || defaults.editRefusal === null ? null : (
        <LastValidVectorPair
          design={defaults.lastValid}
          orientation={defaults.orientation}
          origin={defaults.origin}
          sourceLength={defaults.sourceLength}
          testId={testId}
          showAmplicon={false}
        />
      )}
      {defaults.edited ? (
        <p className="assembly-wizard__facts" data-testid={`${testId}-origin`}>
          Pair edited by hand and revalidated by the science; there is no fallback to the designed
          pair.
        </p>
      ) : null}
    </section>
  );
}

export function VectorPrimerPanel(props: VectorPrimerPanelProps): JSX.Element {
  const testId = props.testId ?? "assembly-gibson-vector-primers";
  const defaults = vectorPrimerDefaults(props);
  if (props.design === null) {
    return <VectorPrimerEmpty testId={testId} {...defaults} />;
  }
  return <VectorPrimerBody design={props.design} testId={testId} {...defaults} />;
}
