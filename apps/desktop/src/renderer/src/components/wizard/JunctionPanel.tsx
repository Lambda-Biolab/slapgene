/**
 * The per-junction inspector of a cloning wizard's product step.
 *
 * It renders the junctions the caller produced and nothing else: no position,
 * overlap or Tm is computed here. `resolvedGibsonJunctions` and `junctionView`
 * resolve those from the science's own junction facts, and publish a null
 * position (with no highlight window) when the science did not place a
 * junction inside the product, so the panel shows what the model knows rather
 * than inferring a boundary from residues.
 *
 * The panel is candidate-scoped navigation over one selected ID (CU08). It
 * opens in the overview: the caller's schematic above one native button per
 * junction. A summary row or a schematic marker opens the same existing detail
 * in place — the annotated window (map, marked sequence, features, primers) for
 * the selected junction only — and Back, Previous and Next all operate on that
 * one selected ID: Previous and Next are bounded by the visible junctions
 * (disabled at the ends, including a single-junction list), and Back returns to
 * the overview keeping the selection. Focus follows the view: opening moves it
 * to the detail heading, a step that lands on an endpoint moves it off the nav
 * button that step disables, and Back restores it to the very control that
 * opened the detail — its row button, schematic marker, or (CU09) the map
 * legend's action, which the shared owner records as the opener and this panel
 * recognizes even though the legend lives outside it. When that launcher is no
 * longer reachable — the user switched the inspector to Sequence, say — Back
 * falls through to the selected row's button, a reachable local control.
 *
 * The selection state is deliberately not this component's own (CU08): the
 * shared Product-step owner holds the selected ID, the detail-open flag and
 * the selected annotation, keyed by the candidate identity, so a candidate
 * change or any input invalidation discards a stale selected join and selected
 * annotation even when the replacement product reuses the same local
 * `junction-N` ids. The panel keeps the focus-move bookkeeping — it knows
 * which transition requested the move — and delegates every state change to
 * the owner's handlers. Nothing here compares products or recomputes facts to
 * detect staleness; the owner's keyed selection owns it.
 *
 * A circular product lists every junction including the origin closure, whose
 * two-interval window is drawn end-then-start rather than clipped; a linear
 * product lists its n-1 internal boundaries and the two free ends. The empty
 * state is the caller's copy: which wizard can show junctions at all is a mode
 * decision that belongs with the mode's other strings.
 */
import { useEffect, useRef, type JSX, type ReactNode } from "react";

import type { MoleculeDocument } from "@slapgene/core";

import type { GibsonProductJunction } from "../../assembly-workspace-model";
import { panelJunctions } from "../assembly/linear-junctions";
import type { ProductTopology } from "../assembly/linear-topology-choice";
import {
  JunctionPanelSurface,
  JunctionsEmpty,
  type SelectedJunctionItem,
} from "./JunctionPanelSurface";
import type { ReactionSchematicView } from "./ReactionSchematic";

export { sharedJunctionText } from "./JunctionPanelSurface";

interface JunctionPanelProps {
  readonly junctions: readonly GibsonProductJunction[];
  readonly productDocument: MoleculeDocument | null;
  /** Named, inert text when there is nothing to show; the caller owns it. */
  readonly emptyReason: string | null;
  /** Prefix for `-junctions` and `-junction-<i>`; defaults to `assembly`. */
  readonly testIdPrefix?: string;
  readonly heading?: string;
  /**
   * The declared product topology. Circular keeps the closing junction;
   * linear shows only the internal boundaries and two free ends. Omitted keeps
   * the circular rendering this panel always had.
   */
  readonly topology?: ProductTopology;
  /** Product length, for the free-end labels on a linear product. */
  readonly productLength?: number | null;
  /**
   * A science-derived coding-context reading at the selected junction. Null
   * means no reliable frame, which is stated plainly instead of guessing.
   */
  readonly cdsContext?: string | null | undefined;
  /**
   * The caller's projected result schematic (CU07), rendered above the junction
   * list as the compact overview. Its markers are native buttons for this
   * consumer: the panel supplies the explicit open handler, so a marker opens
   * the detail for its join. The row buttons stay the selection controls, so
   * the schematic never adds a second selectable list. Omitted keeps the
   * list-only panel; the empty-state rules above still own the no-junction
   * case.
   */
  readonly schematic?: ReactionSchematicView | null;
  /**
   * The selected junction ID, the detail-open flag and the selected annotation,
   * held by the shared Product-step owner (CU08) under the candidate key. The
   * panel renders them and delegates every change; it stores none of them.
   */
  readonly selectedId: string | null;
  readonly detailOpen: boolean;
  readonly selectedItem: SelectedJunctionItem | null;
  /**
   * The control that opened the detail, as stored by the shared owner (CU09):
   * one fresh object per open, carrying the opener's data-testid — an overview
   * row, a schematic marker, or the map legend's action. The panel reads it for
   * two focus moves: an open it did not itself recognize (the legend lives
   * outside this panel) still moves focus to the detail heading, and Back
   * restores focus to that exact launcher while it is still in the document.
   */
  readonly openerRequest?: { readonly testid: string } | null;
  readonly onOpenJunction: (id: string, openerTestid: string) => void;
  readonly onBack: () => void;
  readonly onStep: (delta: number) => void;
  readonly onSelectItem: (item: SelectedJunctionItem | null) => void;
  /**
   * The caller's planned assembly overview for the no-product state (CU11
   * revised). A pending plan is a request diagram, not a junction list, so the
   * caller supplies it whole; the panel renders it in place of the empty prose
   * while no product or junction exists and never invents one itself.
   */
  readonly planOverview?: ReactNode;
  readonly focusSequenceUnavailableReason?: string | undefined;
  /**
   * Whether Focus sequence may run for the selected junction. The owner gates
   * it from the published facts (a valid product plus a published junction
   * position or a resolved product region); the panel only carries it.
   */
  readonly focusSequenceEnabled?: boolean;
  readonly onFocusSequence?: (() => void) | undefined;
}

/**
 * The no-junction state: the caller's planned assembly overview when it
 * supplies one, otherwise its empty copy. Never an invented schematic.
 */
function emptyJunctionView(
  emptyReason: string | null,
  planOverview: ReactNode,
  testIdPrefix: string,
): JSX.Element {
  if (planOverview === undefined || planOverview === null) {
    return <JunctionsEmpty emptyReason={emptyReason} testIdPrefix={testIdPrefix} />;
  }
  return <>{planOverview}</>;
}

export function JunctionPanel(props: JunctionPanelProps): JSX.Element {
  const topology = props.topology ?? "circular";
  const testIdPrefix = props.testIdPrefix ?? "assembly";
  const productLength = props.productLength ?? null;
  const { selectedId, detailOpen, selectedItem } = props;
  // The one-shot focus move the next commit must perform: the detail heading
  // when the detail opens (or when a step lands on an endpoint that disables
  // the nav button the user just activated), or the opener's control when Back
  // restores focus. A ref, not state: the move is a side effect of one
  // transition, consumed by the effect below. The selection itself lives in
  // the owner; only the focus bookkeeping stays here, because this panel is
  // where the transitions are recognized.
  const focusTarget = useRef<JunctionFocusMove | null>(null);
  // The opener this panel has already seen (CU09). The owner stores the
  // control that opened the detail as one fresh object per open, so a change
  // this panel did not request — the map legend's action, which lives outside
  // this panel — is recognized as an open and its focus move follows the view
  // to the detail heading like any other. An absent opener request (no owner
  // supplies one) simply never changes, so nothing is ever recorded.
  const seenOpener = useRef(props.openerRequest);

  const visible = panelJunctions(props.junctions, topology);
  const selected = visible.find((junction) => junction.id === selectedId) ?? null;

  const openJunction = (id: string, opener: string): void => {
    // Defensive: a schematic join the visible list does not carry (a topology
    // guard divergence) opens nothing rather than selecting an invisible id.
    if (!visible.some((junction) => junction.id === id)) return;
    focusTarget.current = { kind: "heading" };
    props.onOpenJunction(id, opener);
  };
  const closeDetail = (): void => {
    // Back keeps the selected ID: the overview row stays selected and the next
    // open continues from this junction. Focus returns to the opener.
    focusTarget.current = { kind: "opener" };
    props.onBack();
  };
  const stepSelection = (delta: number): void => {
    const position = visible.findIndex((junction) => junction.id === selectedId);
    if (position < 0) return;
    if (visible[position + delta] === undefined) return;
    // A step that lands on an endpoint disables the nav button the user just
    // activated, and a disabled control cannot keep focus: move it to the
    // detail heading instead of letting it fall to the document body.
    if (stepDisablesFocusedNavButton(position, delta, visible.length, testIdPrefix)) {
      focusTarget.current = { kind: "heading" };
    }
    props.onStep(delta);
  };

  useEffect(() => {
    recordExternalOpen(focusTarget, seenOpener, props.openerRequest, detailOpen);
    applyJunctionFocus(focusTarget, props.openerRequest, selected, visible, testIdPrefix);
  }, [detailOpen, props.openerRequest, selected, visible, testIdPrefix]);

  // Nothing to summarize: the caller's planned assembly overview when it
  // supplies one, otherwise its empty copy. Never an invented schematic. A
  // chosen linear product keeps its free ends even with no internal junction.
  if (junctionsAreEmpty(topology, props.junctions.length, productLength)) {
    return emptyJunctionView(props.emptyReason, props.planOverview, testIdPrefix);
  }
  return (
    <JunctionPanelSurface
      junctions={visible}
      topology={topology}
      productDocument={props.productDocument}
      productLength={productLength}
      testIdPrefix={testIdPrefix}
      heading={props.heading ?? null}
      cdsContext={props.cdsContext ?? null}
      schematic={props.schematic ?? null}
      selectedId={selectedId}
      detailOpen={detailOpen}
      selectedItem={selectedItem}
      onOpenJunction={openJunction}
      onBack={closeDetail}
      onStep={stepSelection}
      onSelectItem={props.onSelectItem}
      focusSequenceEnabled={props.focusSequenceEnabled ?? false}
      focusSequenceUnavailableReason={props.focusSequenceUnavailableReason}
      onFocusSequence={props.onFocusSequence}
    />
  );
}

/** The one-shot focus move consumed after the transition that requested it. */
type JunctionFocusMove = { readonly kind: "heading" } | { readonly kind: "opener" };

/**
 * Records the focus move for an open this panel did not itself recognize
 * (CU09): the map legend's action lives outside this panel, so a changed
 * opener request from the shared owner is that open's signal. An open this
 * panel did recognize already recorded its move, so an existing one is kept;
 * a close (no detail heading to focus) requests nothing.
 */
function recordExternalOpen(
  focusTarget: { current: JunctionFocusMove | null },
  seenOpener: { current: { readonly testid: string } | null | undefined },
  openerRequest: { readonly testid: string } | null | undefined,
  detailOpen: boolean,
): void {
  if (openerRequest === seenOpener.current) return;
  seenOpener.current = openerRequest;
  if (detailOpen && focusTarget.current === null) {
    focusTarget.current = { kind: "heading" };
  }
}

/**
 * Moves focus for the one-shot view transition recorded in `focusTarget`. The
 * detail opening — or a step that lands on an endpoint and disables the nav
 * button the user just activated — focuses the detail heading. Back restores
 * focus to the control that opened the detail (its row button, schematic
 * marker, or the map legend's action, by the opener the owner recorded),
 * falling back to the selected row's button and then the first row's button
 * when that launcher is no longer in the document. The ref is cleared so the
 * move runs once per transition, not on every commit.
 */
function applyJunctionFocus(
  focusTarget: { current: JunctionFocusMove | null },
  openerRequest: { readonly testid: string } | null | undefined,
  selected: GibsonProductJunction | null,
  visible: readonly GibsonProductJunction[],
  testIdPrefix: string,
): void {
  const move = focusTarget.current;
  if (move === null) return;
  focusTarget.current = null;
  if (move.kind === "heading") {
    document.getElementById(`${testIdPrefix}-junction-detail-heading`)?.focus();
    return;
  }
  const anchor =
    overviewControl(openerRequest?.testid ?? null) ??
    overviewButton(selected ?? visible[0], testIdPrefix) ??
    overviewButton(visible[0], testIdPrefix);
  anchor?.focus();
}

/** The overview row button for one junction, by its stable test ID. */
function overviewButton(
  junction: GibsonProductJunction | null | undefined,
  testIdPrefix: string,
): HTMLElement | null {
  if (junction === null || junction === undefined) return null;
  return document.querySelector<HTMLElement>(
    `[data-testid="${testIdPrefix}-junction-select-${String(junction.index)}"]`,
  );
}

/** The control with one data-testid, when it is in the document. */
function overviewControl(testid: string | null): HTMLElement | null {
  if (testid === null) return null;
  return document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
}

/**
 * True when a step from `position` lands on an endpoint whose nav button the
 * user just activated: that button becomes disabled by the step, and a
 * disabled control cannot keep focus, so the focus move must not be skipped.
 */
function stepDisablesFocusedNavButton(
  position: number,
  delta: number,
  count: number,
  testIdPrefix: string,
): boolean {
  const landsOnEndpoint = delta > 0 ? position + delta === count - 1 : position + delta === 0;
  if (!landsOnEndpoint) return false;
  const activated = delta > 0 ? "next" : "previous";
  return (
    document.activeElement?.getAttribute("data-testid") === `${testIdPrefix}-junction-${activated}`
  );
}

/**
 * True when the panel has nothing to summarize and must show the caller's
 * empty copy instead of an invented schematic: a linear product before a
 * candidate exists (no junction and no length to draw free ends for), or a
 * circular product with no junction at all. A chosen linear product always has
 * its own length, so it keeps the free ends even with no internal junction.
 */
function junctionsAreEmpty(
  topology: ProductTopology,
  junctionCount: number,
  productLength: number | null,
): boolean {
  if (junctionCount > 0) return false;
  return topology === "linear" ? productLength === null : true;
}
