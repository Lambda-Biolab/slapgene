/**
 * The junction panel's rendered surface (CU08 navigation).
 *
 * The panel is one selected ID across two mutually exclusive views of it. The
 * overview lists every displayed junction — the caller's schematic above the
 * summary rows — and opens the detail in place from a summary row or a
 * schematic marker. Each row is one native button, not a form field: it opens
 * another view with click, Enter or Space, and the wrapper keeps the row's
 * facts and test IDs. The detail names the inspected junction, carries the
 * bounded Back / Previous / Next controls and draws exactly the window this
 * panel has always drawn for the selection: nothing here recomputes a
 * boundary, a match or a fact, and the detail never renders a second junction
 * list. Previous and Next move the same selected ID within the visible
 * junctions and stay disabled at the ends, including a single-junction list;
 * Back returns to the overview and keeps the selection, restoring focus to the
 * control that opened the detail, so the caller's rows and the detail never
 * disagree about which junction is current.
 *
 * The selection state lives in the caller (`JunctionPanel`), which owns the
 * candidate-scoped identity: a candidate or input change must discard a stale
 * selected join and selected annotation, so the host remounts this surface
 * under its candidate key instead of carrying selection across products that
 * may reuse the same local `junction-N` ids. The Product sequence / Join
 * evidence view mode (VF06D) is the one local detail state: it stays across
 * Previous/Next inside one candidate and resets when that candidate identity
 * changes or evidence is replaced, because the detail is keyed by it.
 */
import { useState, type JSX } from "react";

import type { MoleculeDocument } from "@slapgene/core";

import type { GibsonProductJunction } from "../../assembly-workspace-model";
import { preparedEndLabelForDisplay } from "../../insert-ligation-presentation";
import { selectedHighlight } from "../assembly/junction-summary-model";
import { isClosingJunction, LinearJunctionHeader } from "../assembly/linear-junctions";
import type { ProductTopology } from "../assembly/linear-topology-choice";
import { StaticSequencePreview } from "../StaticSequencePreview";
import type { StaticMapHighlightGroup } from "../StaticMapPreview";
import { JunctionEvidenceView } from "./JunctionEvidenceView";
import { ReactionSchematic, type ReactionSchematicView } from "./ReactionSchematic";
import { PREVIEW_TOKENS } from "./gibson-preview-model";
import { junctionHeadingText } from "./junction-heading";
import {
  junctionWindowView,
  type JunctionWindowItem,
  type JunctionWindowView,
} from "./junction-window";

/** The item selected inside the chosen junction's detailed window. */
export interface SelectedJunctionItem {
  readonly junctionId: string;
  readonly key: string;
}

/** The detail's two in-place views of the selected junction. */
type JunctionDetailViewMode = "product-sequence" | "join-evidence";

/**
 * The compact junction window's presentation constants. The sequence window is
 * the visible detail: an 8 px row character width holds the 180-base window in
 * two rows at the desktop cell width, and the fixed viewport keeps the whole
 * detail inside the 240 px schematic cell without cell scrolling (the fork's
 * own rows still scroll for the second row).
 */
const JUNCTION_SEQUENCE_VIEWPORT_HEIGHT = 100;
const JUNCTION_ROW_CHAR_WIDTH = 8;
/** Shared-interval highlight: success token, distinct from the boundary marker and selection outline. */
const JUNCTION_HOMOLOGY_COLOR = "--og-color-success";
/** The existing default `junctionWindowView` flank; unchanged outside this display wrapper. */
const REFERENCE_DISPLAY_FLANK = 90;
const MIN_DISPLAY_FLANK = 1;

/**
 * The whole-window display flank for one junction, derived from the existing
 * window projection rather than a layout formula.
 *
 * The reference view is the existing 180-base `junctionWindowView` projection.
 * The compact view keeps every exact shared-interval span and every primer item
 * span it already listed, and keeps each listed feature item intersecting the
 * window. That is the evidence the compact display may not silently drop; on
 * the published 40 bp junction this gives the exact 40-base flank (80-base
 * window) so a 66-base primer renders completely in one passive row. Flank is
 * data-derived per junction, not fixed, and the underlying view helper's
 * default stays untouched. Junctions with no placed shared interval keep the
 * shipped display window unchanged.
 */
function containedFlank(
  current: number,
  boundary: number,
  length: number,
  span: { readonly start: number; readonly end: number },
): number {
  const start = Math.min(Math.max(span.start, 0), length);
  const end = Math.min(Math.max(span.end, start), length);
  if (end <= start) return current;
  return Math.max(current, boundary - start, end - boundary);
}

function intersectingFeatureFlank(
  current: number,
  boundary: number,
  length: number,
  item: { readonly start: number; readonly end: number },
): number {
  const start = Math.min(Math.max(item.start, 0), length);
  const end = Math.min(Math.max(item.end, start), length);
  if (end <= start) return current;
  if (end <= boundary) return Math.max(current, boundary - end + 1);
  if (start >= boundary) return Math.max(current, start - boundary + 1);
  return current;
}

function compactDisplayFlank(reference: JunctionWindowView): number {
  if (reference.homology.length === 0) return REFERENCE_DISPLAY_FLANK;
  const length = reference.sequence.length;
  if (length <= 0) return REFERENCE_DISPLAY_FLANK;
  // Reason: the degenerate whole-product closure has no tail to shrink around.
  if (reference.closure && reference.boundary === 0 && reference.productStart === 0) {
    return REFERENCE_DISPLAY_FLANK;
  }
  const boundary = Math.min(Math.max(reference.boundary, 0), length);
  let flank = MIN_DISPLAY_FLANK;
  for (const span of reference.homology) {
    flank = containedFlank(flank, boundary, length, span);
  }
  for (const item of reference.primers) {
    flank = containedFlank(flank, boundary, length, item);
  }
  for (const item of reference.features) {
    flank = intersectingFeatureFlank(flank, boundary, length, item);
  }
  return Math.min(REFERENCE_DISPLAY_FLANK, Math.max(MIN_DISPLAY_FLANK, Math.ceil(flank)));
}

/** The compact display projection over the existing `junctionWindowView` helper. */
function junctionDisplayWindowView(
  productDocument: MoleculeDocument | null,
  junction: GibsonProductJunction,
): JunctionWindowView | null {
  const reference = junctionWindowView(productDocument, junction);
  if (reference === null) return null;
  const flank = compactDisplayFlank(reference);
  if (flank >= REFERENCE_DISPLAY_FLANK) return reference;
  return junctionWindowView(productDocument, junction, flank) ?? reference;
}

interface JunctionPanelSurfaceProps {
  /** The junctions the overview lists for the declared topology. */
  readonly junctions: readonly GibsonProductJunction[];
  readonly topology: ProductTopology;
  readonly productDocument: MoleculeDocument | null;
  readonly productLength: number | null;
  readonly testIdPrefix: string;
  /** The caller's overview heading; null keeps the topology default. */
  readonly heading: string | null;
  readonly cdsContext: string | null;
  readonly schematic: ReactionSchematicView | null;
  readonly selectedId: string | null;
  readonly detailOpen: boolean;
  readonly selectedItem: SelectedJunctionItem | null;
  /**
   * Opens the detail for one junction, from a summary row or a marker. The
   * second argument is the data-testid of the control that opened it, so the
   * caller can restore focus to that same control on Back.
   */
  readonly onOpenJunction: (id: string, openerTestid: string) => void;
  readonly onBack: () => void;
  /** Moves the selected ID by one visible junction; the surface bounds it. */
  readonly onStep: (delta: number) => void;
  readonly onSelectItem: (item: SelectedJunctionItem | null) => void;
  /**
   * Why Focus sequence is unavailable, when the caller has a more specific
   * truthful reason than the default published-position sentence.
   */
  readonly focusSequenceUnavailableReason?: string | undefined;
  /**
   * Whether Focus sequence may run for the selected junction (CU08). The owner
   * gates it from facts already published: a valid existing product plus either
   * the junction's exact product position or a resolved selected product
   * region. When false the button stays and renders disabled, naming the
   * absence instead of hiding the action.
   */
  readonly focusSequenceEnabled?: boolean;
  /** Raises the one Focus sequence request for this interaction. */
  readonly onFocusSequence?: (() => void) | undefined;
}

export function JunctionPanelSurface(props: JunctionPanelSurfaceProps): JSX.Element {
  const {
    junctions: visible,
    topology,
    testIdPrefix,
    selectedId,
    detailOpen,
    onOpenJunction,
    onBack,
    onStep,
  } = props;
  const selected = visible.find((junction) => junction.id === selectedId) ?? null;
  const position = selected === null ? -1 : visible.indexOf(selected);
  return (
    <div
      className="assembly-junctions"
      data-testid={`${testIdPrefix}-junctions`}
      data-topology={topology}
      data-junction-count={visible.length}
    >
      {detailOpen && selected !== null ? (
        <JunctionDetailView
          key={selected.evidence?.candidateKey ?? "__no-junction-candidate__"}
          selected={selected}
          position={position}
          count={visible.length}
          productDocument={props.productDocument}
          testIdPrefix={testIdPrefix}
          selectedItem={props.selectedItem}
          onSelectItem={props.onSelectItem}
          cdsContext={props.cdsContext}
          onBack={onBack}
          onStep={onStep}
          focusSequenceEnabled={props.focusSequenceEnabled ?? false}
          focusSequenceUnavailableReason={props.focusSequenceUnavailableReason}
          onFocusSequence={props.onFocusSequence}
        />
      ) : (
        <div
          className="assembly-junction__overview"
          data-testid={`${testIdPrefix}-junction-overview`}
        >
          <SchematicOverview
            schematic={props.schematic}
            selectedId={selectedId}
            testIdPrefix={testIdPrefix}
            // The linear header below paints the product's coordinate-bearing
            // free-end pair, so this panel's schematic omits its own generic
            // ends instead of duplicating them. A circular panel keeps the
            // default: the schematic draws no ends either way, and a consumer
            // without this header (the restriction summary) is unaffected.
            showFreeEnds={topology !== "linear"}
            onOpenJunction={onOpenJunction}
          />
          <div className="assembly-junction__overview-facts">
            <div className="assembly-junction__overview-heading">
              <h3>
                {props.heading ?? (topology === "linear" ? "Internal junctions" : "Junctions")}
              </h3>
              <OverviewJunctionControls
                junctions={visible}
                selectedId={selectedId}
                testIdPrefix={testIdPrefix}
                onOpenJunction={onOpenJunction}
              />
            </div>
            <LinearEnds
              topology={topology}
              count={visible.length}
              productLength={props.productLength}
              testIdPrefix={testIdPrefix}
            />
            <ol className="assembly-junction-list">
              {visible.map((junction) => (
                <JunctionSummary
                  key={junction.id}
                  junction={junction}
                  selected={junction.id === selectedId}
                  testIdPrefix={testIdPrefix}
                  onOpen={onOpenJunction}
                />
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * CU11: one compact inspect control per junction in the overview header.
 *
 * The summary rows remain the detailed list; these chips are the same selection
 * expressed as one bounded, always-reachable control row, so the last junction
 * of a long list can be inspected without scrolling the panel. Each chip opens
 * that junction's existing detail through the caller's one open handler and
 * carries its own opener test ID, so Back restores focus to the chip. The
 * controls are inert when only one junction exists: there is nothing to choose
 * and the row is already the whole overview.
 */
function OverviewJunctionControls({
  junctions,
  selectedId,
  testIdPrefix,
  onOpenJunction,
}: {
  readonly junctions: readonly GibsonProductJunction[];
  readonly selectedId: string | null;
  readonly testIdPrefix: string;
  readonly onOpenJunction: (id: string, openerTestid: string) => void;
}): JSX.Element | null {
  if (junctions.length < 2) return null;
  return (
    <div
      className="assembly-junction__overview-controls"
      role="group"
      aria-label="Inspect a junction"
    >
      {junctions.map((junction) => {
        const testid = `${testIdPrefix}-junction-chip-${String(junction.index)}`;
        const selected = junction.id === selectedId;
        return (
          <button
            key={junction.id}
            type="button"
            className="assembly-junction__chip"
            data-testid={testid}
            aria-current={selected ? "true" : undefined}
            aria-label={`J${String(junction.index + 1)}: inspect ${junctionHeadingText(junction)}`}
            onClick={() => {
              onOpenJunction(junction.id, testid);
            }}
          >
            J{String(junction.index + 1)}
          </button>
        );
      })}
    </div>
  );
}

/** The caller's projected result schematic, when it supplied one. */
function SchematicOverview({
  schematic,
  selectedId,
  testIdPrefix,
  showFreeEnds,
  onOpenJunction,
}: {
  readonly schematic: ReactionSchematicView | null;
  readonly selectedId: string | null;
  readonly testIdPrefix: string;
  /**
   * Whether the schematic may paint the product's free ends. The overview
   * passes false exactly when the linear header beside it paints the
   * coordinate-bearing pair, so one product never shows two pairs of ends.
   */
  readonly showFreeEnds: boolean;
  readonly onOpenJunction: (id: string, openerTestid: string) => void;
}): JSX.Element | null {
  if (schematic === null) return null;
  // The panel is a schematic consumer with an explicit handler: the ready
  // overview reuses the shared graphical reaction composition (CU11 revised),
  // and its join markers stay visible as one labeled strip. Each marker is one
  // native button opening that join's detail, so keyboard activation is visible
  // and no hidden tab stop is added; Back can restore focus to the marker. The
  // join key is the junction id, so a marker opens the very row the overview
  // lists, and the marker's own test ID rides along.
  return (
    <ReactionSchematic
      view={schematic}
      testIdPrefix={testIdPrefix}
      composition="reaction"
      joinMarkers="visible"
      selectedKey={selectedId}
      showCaption={false}
      showFreeEnds={showFreeEnds}
      onSelectJoin={(key) => {
        onOpenJunction(key, `${testIdPrefix}-schematic-join-${key}`);
      }}
    />
  );
}

/** The linear schematic's count sentence and free ends, or nothing. */
function LinearEnds({
  topology,
  count,
  productLength,
  testIdPrefix,
}: {
  readonly topology: ProductTopology;
  readonly count: number;
  readonly productLength: number | null;
  readonly testIdPrefix: string;
}): JSX.Element | null {
  if (topology !== "linear") return null;
  return (
    <LinearJunctionHeader count={count} productLength={productLength} testIdPrefix={testIdPrefix} />
  );
}

/** The caller's copy when there is nothing to show; it owns the sentence. */
export function JunctionsEmpty({
  emptyReason,
  testIdPrefix,
}: {
  readonly emptyReason: string | null;
  readonly testIdPrefix: string;
}): JSX.Element {
  return emptyReason === null ? (
    <></>
  ) : (
    <p className="modal__hint" data-testid={`${testIdPrefix}-junctions-empty`}>
      {emptyReason}
    </p>
  );
}

/**
 * One compact overview row: its title, the two sources and the designed
 * overlap, inside one native button. The button is the row's only control —
 * click, Enter and Space all open that junction's detail — so there is no
 * hidden click target and no duplicated event path. The wrapper article keeps
 * the row's shipped facts (`data-closing`, `data-selected`) and test ID, and
 * the button keeps the row's selection test ID; `aria-current` carries the
 * selection state the radio's checked state used to expose. Re-opening the
 * already-selected row is allowed: the detail opens again from the same ID.
 */
function JunctionSummary({
  junction,
  selected,
  testIdPrefix,
  onOpen,
}: {
  readonly junction: GibsonProductJunction;
  readonly selected: boolean;
  readonly testIdPrefix: string;
  readonly onOpen: (id: string, openerTestid: string) => void;
}): JSX.Element {
  const rowTestid = `${testIdPrefix}-junction-select-${String(junction.index)}`;
  return (
    <li>
      <article
        className="assembly-junction"
        data-testid={`${testIdPrefix}-junction-${String(junction.index)}`}
        data-closing={isClosingJunction(junction)}
        data-selected={selected ? "true" : "false"}
      >
        <button
          type="button"
          className="assembly-junction__facts"
          data-testid={rowTestid}
          aria-current={selected ? "true" : undefined}
          onClick={() => {
            onOpen(junction.id, rowTestid);
          }}
        >
          <strong className="assembly-junction__title">{junctionHeadingText(junction)}</strong>
          <span className="assembly-wizard__facts">
            {junction.leftLabel} → {junction.rightLabel}
          </span>
          <span
            className="assembly-wizard__facts"
            data-testid={`${testIdPrefix}-junction-overlap-${String(junction.index)}`}
          >
            {overlapText(junction)}
          </span>
        </button>
      </article>
    </li>
  );
}

/**
 * The detail view: the inspected junction's name, the bounded navigation and
 * the one annotated window this panel has always drawn. The header is the
 * focus target when the detail opens in place of the overview; Back returns to
 * the overview without dropping the selection.
 */
function JunctionDetailView({
  selected,
  position,
  count,
  productDocument,
  testIdPrefix,
  selectedItem,
  onSelectItem,
  cdsContext,
  onBack,
  onStep,
  focusSequenceEnabled,
  focusSequenceUnavailableReason,
  onFocusSequence,
}: {
  readonly selected: GibsonProductJunction;
  readonly position: number;
  readonly count: number;
  readonly productDocument: MoleculeDocument | null;
  readonly testIdPrefix: string;
  readonly selectedItem: SelectedJunctionItem | null;
  readonly onSelectItem: (item: SelectedJunctionItem | null) => void;
  readonly cdsContext: string | null;
  readonly onBack: () => void;
  readonly onStep: (delta: number) => void;
  readonly focusSequenceEnabled: boolean;
  readonly focusSequenceUnavailableReason: string | undefined;
  readonly onFocusSequence?: (() => void) | undefined;
}): JSX.Element {
  // The view toggle is local to the selected junction detail and preserved
  // across Previous/Next within one candidate. The surface remounts this
  // detail under the candidate identity (`selected.evidence?.candidateKey`),
  // so a candidate change or replacement resets to the Product sequence view
  // instead of showing stale evidence under another candidate.
  const [detailView, setDetailView] = useState<JunctionDetailViewMode>("product-sequence");
  const windowView = junctionDisplayWindowView(productDocument, selected);
  const selectedItemKey =
    selectedItem !== null && selectedItem.junctionId === selected.id ? selectedItem.key : null;
  return (
    <div
      className="assembly-junction__detail"
      data-testid={`${testIdPrefix}-junction-detail`}
      data-junction-index={selected.index}
      data-junction-view={detailView}
    >
      <div className="assembly-junction__detail-header">
        <h4
          className="assembly-junction__detail-heading"
          id={`${testIdPrefix}-junction-detail-heading`}
          tabIndex={-1}
          data-testid={`${testIdPrefix}-junction-detail-heading`}
        >
          {junctionHeadingText(selected)}
        </h4>
        {windowView === null ? null : (
          <details className="assembly-junction__cds-disclosure">
            <summary>Coding context</summary>
            <p
              className="modal__hint"
              data-testid={`${testIdPrefix}-junction-cds-${String(selected.index)}`}
            >
              {cdsContext === null || cdsContext === ""
                ? "Coding context unavailable. No in-frame claim is made without strand and phase facts."
                : cdsContext}
            </p>
          </details>
        )}
        {/* The toggle shares the single header row: a second control row would
            add 22 px beyond the compact schematic cell's fixed height. */}
        <div
          className="assembly-junction__view-tabs"
          role="group"
          aria-label="Junction detail view"
          data-testid={`${testIdPrefix}-junction-view-tabs`}
        >
          <button
            type="button"
            data-testid={`${testIdPrefix}-junction-view-product-sequence`}
            aria-pressed={detailView === "product-sequence"}
            onClick={() => {
              setDetailView("product-sequence");
            }}
          >
            Product sequence
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-junction-view-join-evidence`}
            aria-pressed={detailView === "join-evidence"}
            onClick={() => {
              setDetailView("join-evidence");
            }}
          >
            Join evidence
          </button>
        </div>
        <div
          className="assembly-junction__detail-nav"
          role="group"
          aria-label="Junction detail navigation"
        >
          <button type="button" data-testid={`${testIdPrefix}-junction-back`} onClick={onBack}>
            Back
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-junction-previous`}
            disabled={position <= 0}
            onClick={() => {
              onStep(-1);
            }}
          >
            Previous
          </button>
          <button
            type="button"
            data-testid={`${testIdPrefix}-junction-next`}
            disabled={position >= count - 1}
            onClick={() => {
              onStep(1);
            }}
          >
            Next
          </button>
          {/* The Focus action (CU08): one request per interaction, switching the
              shared Product inspector to its Sequence view. It stays rendered
              while unavailable and names the absence in its title, so a missing
              position is stated rather than hidden. */}
          <button
            type="button"
            data-testid={`${testIdPrefix}-junction-focus-sequence`}
            disabled={!focusSequenceEnabled}
            title={
              focusSequenceEnabled
                ? "Switch the Product inspector to its Sequence view and scroll to the focus target."
                : (focusSequenceUnavailableReason ??
                  "Requires a valid product and either a published junction position or a selected product region.")
            }
            onClick={() => {
              onFocusSequence?.();
            }}
          >
            Focus sequence
          </button>
        </div>
      </div>
      {detailView === "join-evidence" ? (
        <JunctionEvidenceView evidence={selected.evidence} testIdPrefix={testIdPrefix} />
      ) : windowView === null ? (
        <p
          className="modal__hint"
          data-testid={`${testIdPrefix}-junction-window-unavailable-${String(selected.index)}`}
        >
          The junction&apos;s product position is unknown, so no window is drawn. The junction
          summary still states the sources and the designed overlap.
        </p>
      ) : (
        <JunctionWindow
          view={windowView}
          junction={selected}
          testIdPrefix={testIdPrefix}
          selectedItemKey={selectedItemKey}
          onSelectItem={(key) => {
            onSelectItem({ junctionId: selected.id, key });
          }}
        />
      )}
    </div>
  );
}

/** One circular offset stays qualified separately from the one-based coordinate. */

/**
 * The annotated window around the fusion point: the selected sequence window
 * is the visible detail, with the already-projected shared interval highlighted
 * on the passive OVE rows, the fusion boundary marked through the point channel
 * and each clicked item drawn in its own outline. The features and primers that
 * meet the window stay listed and reachable in a compact strip. A whole-window
 * product-coordinate strip states the source/product intervals explicitly; the
 * passive OVE rows show their own local tick axis, and no per-row product
 * alignment is implied because the renderer's row layout is not exposed here.
 */
function JunctionWindow({
  view,
  junction,
  testIdPrefix,
  selectedItemKey,
  onSelectItem,
}: {
  readonly view: JunctionWindowView;
  readonly junction: GibsonProductJunction;
  readonly testIdPrefix: string;
  readonly selectedItemKey: string | null;
  readonly onSelectItem: (key: string) => void;
}): JSX.Element {
  const boundary = Math.min(Math.max(view.boundary, 0), view.sequence.length);
  const items = [...view.features, ...view.primers];
  const chosen = items.find((item) => itemKey(item) === selectedItemKey) ?? null;
  const selectionHighlight = selectedHighlight(chosen);
  const homologyHighlight: readonly StaticMapHighlightGroup[] =
    view.homology.length === 0
      ? []
      : [
          {
            spans: view.homology,
            token: JUNCTION_HOMOLOGY_COLOR,
            className: "gibson-preview--junction-homology",
          },
        ];
  return (
    <div className="assembly-junction__window">
      <div className="assembly-junction__facts-row">
        <p
          className="assembly-wizard__facts"
          data-testid={`${testIdPrefix}-junction-shared-${String(junction.index)}`}
        >
          {sharedJunctionText(junction)}
        </p>
      </div>
      <JunctionProductStrip
        view={view}
        testIdPrefix={testIdPrefix}
        index={junction.index}
        boundary={boundary}
      />
      {/* The legacy preview test ids stay on the window's own sequence frame so
          existing openers and geometry checks keep their named window surface;
          the redundant stacked map is gone. */}
      <div
        className="assembly-junction__sequence-frame"
        data-testid={`${testIdPrefix}-junction-preview-${String(junction.index)}`}
      >
        <div
          className="assembly-junction__sequence-canvas"
          data-testid={`${testIdPrefix}-junction-preview-${String(junction.index)}-canvas`}
        >
          <StaticSequencePreview
            document={view.document}
            testId={`${testIdPrefix}-junction-sequence-${String(junction.index)}`}
            highlightGroups={[...homologyHighlight, ...selectionHighlight]}
            markers={[
              {
                position: boundary,
                token: PREVIEW_TOKENS.junction,
                className: "gibson-preview--junction",
              },
            ]}
            reverseStrand
            showAxis
            showAxisNumbers
            focusableRows
            viewportHeight={JUNCTION_SEQUENCE_VIEWPORT_HEIGHT}
            rowCharWidth={JUNCTION_ROW_CHAR_WIDTH}
          />
        </div>
      </div>
      {chosen === null ? null : (
        <p
          className="modal__hint assembly-junction__marked"
          data-testid={`${testIdPrefix}-junction-marked`}
        >
          Marked {chosen.kind} {chosen.name} at window bases {String(chosen.start + 1)}–
          {String(chosen.end)}.
        </p>
      )}
      <div className="assembly-junction__items-row">
        <JunctionItems
          title="Features"
          items={view.features}
          testId={`${testIdPrefix}-junction-features-${String(junction.index)}`}
          selectedItemKey={selectedItemKey}
          onSelectItem={onSelectItem}
        />
        <JunctionItems
          title="Primers"
          items={view.primers}
          testId={`${testIdPrefix}-junction-primers-${String(junction.index)}`}
          selectedItemKey={selectedItemKey}
          onSelectItem={onSelectItem}
        />
      </div>
    </div>
  );
}

/** One window offset mapped to its 1-based product base (closure-aware). */
function productBaseAtOffset(view: JunctionWindowView, offset: number): number {
  if (view.closure && view.boundary > 0 && offset >= view.boundary) {
    return offset - view.boundary + 1;
  }
  return view.productStart + offset + 1;
}

/** One already-projected window span labeled in product coordinates. */
function productIntervalLabel(
  view: JunctionWindowView,
  span: { readonly start: number; readonly end: number },
): string {
  const boundary = Math.min(Math.max(view.boundary, 0), view.sequence.length);
  const start = Math.min(Math.max(span.start, 0), view.sequence.length);
  const end = Math.min(Math.max(span.end, start), view.sequence.length);
  if (end <= start) return "";
  if (view.closure && boundary > 0 && start < boundary && end > boundary) {
    const tailStart = view.productStart + start + 1;
    const tailEnd = view.productStart + boundary;
    return `${String(tailStart)}–${String(tailEnd)} + 1–${String(end - boundary)}`;
  }
  return `${String(productBaseAtOffset(view, start))}–${String(productBaseAtOffset(view, end - 1))}`;
}

/** The shared interval's product coordinates, or the named absence. */
function sharedIntervalFacts(view: JunctionWindowView): string {
  const labels = view.homology
    .map((span) => productIntervalLabel(view, span))
    .filter((label) => label !== "");
  return labels.length === 0
    ? "Shared interval unavailable"
    : `Shared interval ${labels.join(" + ")}`;
}

/** The whole-window product interval in 1-based product coordinates. */
function windowProductIntervals(view: JunctionWindowView): string {
  const windowEnd = view.productStart + view.sequence.length;
  if (!view.closure) {
    return `${String(view.productStart + 1)}–${String(windowEnd)}`;
  }
  if (view.boundary === 0) return `1–${String(windowEnd)}`;
  return `${String(view.productStart + 1)}–${String(
    view.productStart + view.boundary,
  )} + 1–${String(view.sequence.length - view.boundary)}`;
}

/**
 * The compact whole-window product-coordinate strip above the passive rows:
 * the track marks the shared interval and the fusion boundary in window order,
 * while the labels state the real product intervals and explicitly mark the
 * OVE row axis as local. It never claims a per-row product alignment.
 */
function JunctionProductStrip({
  view,
  testIdPrefix,
  index,
  boundary,
}: {
  readonly view: JunctionWindowView;
  readonly testIdPrefix: string;
  readonly index: number;
  readonly boundary: number;
}): JSX.Element {
  const length = Math.max(view.sequence.length, 1);
  const percent = (offset: number): string =>
    `${String((Math.min(Math.max(offset, 0), length) / length) * 100)}%`;
  const fusion = view.closure
    ? "origin"
    : String(view.productStart + Math.min(Math.max(view.boundary, 0), view.sequence.length) + 1);
  return (
    <div
      className="assembly-junction__product-strip"
      data-testid={`${testIdPrefix}-junction-product-strip-${String(index)}`}
      data-window-product={windowProductIntervals(view)}
      data-fusion={fusion}
      data-closure={view.closure ? "true" : "false"}
    >
      <div className="assembly-junction__product-strip-track" aria-hidden="true">
        {view.homology.map((span, spanIndex) => (
          <span
            key={`${String(span.start)}:${String(span.end)}:${String(spanIndex)}`}
            className="assembly-junction__product-strip-shared"
            style={{ left: percent(span.start), width: percent(span.end - span.start) }}
          />
        ))}
        <span
          className="assembly-junction__product-strip-boundary"
          style={{ left: percent(boundary) }}
        />
      </div>
      <div className="assembly-junction__product-strip-labels">
        <span
          className="assembly-wizard__facts"
          data-testid={`${testIdPrefix}-junction-window-${String(index)}`}
        >
          {windowFacts(view)}
        </span>
        <span
          className="assembly-wizard__facts"
          data-testid={`${testIdPrefix}-junction-product-strip-shared-${String(index)}`}
        >
          {sharedIntervalFacts(view)}
        </span>
        <span
          className="assembly-wizard__facts assembly-junction__product-strip-axis"
          data-testid={`${testIdPrefix}-junction-product-strip-axis-${String(index)}`}
        >
          Row axis: local
        </span>
      </div>
    </div>
  );
}

/**
 * The window's product coordinates and the fusion point, in words. The shared
 * sequence itself is carried once by `sharedJunctionText` beside this line.
 */
function windowFacts(view: JunctionWindowView): string {
  // A closure covers the product end and then its start, so its window is two
  // product intervals, not the single out-of-range span those offsets suggest.
  // The degenerate whole-product closure (the flank reached or exceeded the
  // product length) has an empty tail interval, so it states the one valid
  // interval and keeps the origin explicit instead of printing an empty span.
  return view.closure
    ? `Window product ${windowProductIntervals(view)} · fusion at origin (base 1)`
    : `Window product ${windowProductIntervals(view)} · fusion at ${String(
        view.productStart + view.boundary + 1,
      )}`;
}

/**
 * The stable identity of one row inside a junction window: the source
 * annotation's exact id plus its clipped product span, never its display name,
 * so two annotations sharing a name stay distinct rows. The window offsets are
 * part of the key because one segment can contribute several pieces (both
 * sides of a closure window), which share the source's product span.
 */
function itemKey(item: JunctionWindowItem): string {
  return `${item.kind}:${item.sourceId}:${String(item.productStart)}:${String(
    item.productEnd,
  )}:${String(item.start)}:${String(item.end)}`;
}

function JunctionItems({
  title,
  items,
  testId,
  selectedItemKey,
  onSelectItem,
}: {
  readonly title: string;
  readonly items: readonly JunctionWindowItem[];
  readonly testId: string;
  readonly selectedItemKey: string | null;
  readonly onSelectItem: (key: string) => void;
}): JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div className="assembly-junction__items" data-testid={testId}>
      <span className="assembly-junction__items-title">{title}</span>
      <ul>
        {items.map((item, index) => {
          const key = itemKey(item);
          return (
            <li key={`${key}:${String(index)}`}>
              <button
                type="button"
                className="assembly-junction__item"
                aria-pressed={key === selectedItemKey}
                onClick={() => {
                  onSelectItem(key);
                }}
                data-testid={`${testId}-item-${String(index)}`}
              >
                <strong>{item.name}</strong> · product {String(item.productStart + 1)}–
                {String(item.productEnd)} · {item.strand === "-" ? "reverse (−)" : "forward (+)"}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The one selected junction's shared facts, all read from the science junction:
 * the shared residues, their length, the duplex Tm and the product position.
 * Nothing here joins or measures DNA again.
 */
function physicalEnds(
  junction: GibsonProductJunction,
): { readonly left: string; readonly right: string } | null {
  const evidence = junction.evidence?.evidence;
  if (evidence === undefined || evidence.kind !== "physical-ends") return null;
  return {
    left: preparedEndLabelForDisplay(evidence.left),
    right: preparedEndLabelForDisplay(evidence.right),
  };
}

export function sharedJunctionText(junction: GibsonProductJunction): string {
  const physical = physicalEnds(junction);
  if (physical !== null) {
    const position =
      junction.position === null
        ? "position unavailable"
        : junction.evidence?.closure === true
          ? "product position 1 (circular closing join)"
          : `product position ${String(junction.position + 1)}`;
    return `Prepared ends: ${physical.left} → ${physical.right} · ${position}`;
  }
  const sequence = junction.overlap === "" ? "sequence unavailable" : junction.overlap;
  const length =
    junction.overlapLength === null ? "length unavailable" : `${String(junction.overlapLength)} bp`;
  const tm =
    junction.tmCelsius === null
      ? "Tm unavailable"
      : `Tm ${String(Math.round(junction.tmCelsius))} °C`;
  const position =
    junction.position === null
      ? "position unavailable"
      : `product position ${String(junction.position + 1)}`;
  return `Shared junction: ${sequence} · ${length} · ${tm} · ${position}`;
}

/** `40 bp homology · Tm 52 °C`, or the named absence of a designed overlap. */
function overlapText(junction: GibsonProductJunction): string {
  const physical = physicalEnds(junction);
  if (physical !== null) {
    const ends = `${physical.left} → ${physical.right}`;
    return junction.evidence?.closure === true ? `circular closing join · ${ends}` : ends;
  }
  if (junction.overlapLength === null) return "no designed overlap";
  const tm =
    junction.tmCelsius === null
      ? "Tm unavailable"
      : `Tm ${String(Math.round(junction.tmCelsius))} °C`;
  return `${String(junction.overlapLength)} bp homology · ${tm}`;
}
