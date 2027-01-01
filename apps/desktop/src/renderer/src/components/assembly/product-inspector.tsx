/**
 * The selected product inspector: Map, Sequence, Enzymes and Primers.
 *
 * It is read-only and reads one value, the create payload the Product step's
 * `ProductPreviewQuadrant` already holds (`previewPayload`), plus the derived
 * junctions. The Map tab is the shipped `ProductPreview` unchanged; the other
 * tabs read the same payload instead of recomputing the molecule. Selecting a
 * feature or primer row marks its span in the sequence view, and the marks are
 * derived from the same spans the details list, so the row and the marked bases
 * cannot disagree. Nothing here writes, drags or edits.
 *
 * Since CU08 the feature/primer selection, the Focus sequence request and the
 * current junction are controlled by the shared Product-step owner: the
 * selection arrives as a prop, one Focus request switches to the Sequence tab
 * and hands its target to the sequence surface's own `selection` channel, and
 * the current junction marks the map and the sequence in one synchronized
 * pass. The inspector still derives every mark; it stores none of this itself.
 *
 * CU09 compacts the Map tab and finishes its keyboard navigation: the secondary
 * diagnostics and explanatory prose (the detailed primer list, the creation
 * assurance, the requested/achieved list and the topology explanation) share
 * one keyboard-accessible `<details>` disclosure under the compact caption,
 * which keeps the primary size/topology facts and the actionable junction
 * legend visible. A Focus request versions the sequence surface's mount so a
 * repeated Focus on the same junction re-centers through the existing passive
 * selection channel, and a queued tab-focus move is cancelled when its
 * candidate disappears.
 */
import { useEffect, useMemo, useState, type JSX, type ReactNode } from "react";
import { rangeSpan } from "@slapgene/core";
import type { AdapterSelection } from "@slapgene/ove-adapter";
import { TabStrip } from "@slapgene/ui";

import type { CreateDocumentPayload } from "../../../../shared/ipc";
import type { GibsonProductJunction } from "../../assembly-workspace-model";
import { achievedOverlapReport } from "../../assembly-overlap";
import { StaticSequencePreview } from "../StaticSequencePreview";
import { sharedJunctionText } from "../wizard/JunctionPanel";
import { ProductPreview } from "../wizard/ProductPreview";
import { PREVIEW_TOKENS, productPreviewDocument } from "../wizard/gibson-preview-model";
import type { CreatePlan } from "./assembly-helpers";
import {
  PRODUCT_INSPECTOR_TABS,
  productClippedRows,
  productEnzymeRowId,
  productEnzymeRows,
  productEnzymeSites,
  productFeatureRows,
  productIdentityRows,
  productPrimerRows,
  productSelectionDetail,
  selectionHighlightGroups,
  type ProductClippedRow,
  type ProductEnzymeRow,
  type ProductFeatureRow,
  type ProductIdentityRow,
  type ProductInspectorTab,
  type ProductPrimerRow,
  type ProductSelection,
} from "./product-inspection-model";

const INSPECTOR_ID_PREFIX = "assembly-product-inspector";

/**
 * One Focus sequence request's target: the current junction's published exact
 * product position, or the already-resolved spans of the selected product
 * region. Both are facts the panel already draws; neither is measured here.
 */
type SequenceFocusTarget =
  | { readonly kind: "point"; readonly position: number }
  | {
      readonly kind: "region";
      readonly spans: readonly { readonly start: number; readonly end: number }[];
    };

/**
 * One Focus sequence request per interaction: the candidate it was raised on,
 * a sequence number so the same target raised twice is still one request each,
 * and the resolved target. The owner raises it from the junction detail's
 * Focus button; the inspector consumes it to switch to its Sequence tab.
 */
export interface SequenceFocusRequest {
  readonly candidateKey: string;
  readonly sequence: number;
  readonly target: SequenceFocusTarget;
}

/**
 * Whether Focus sequence may run, and the one target it would focus. The gate
 * is the packet's: a valid existing product, and either the current junction's
 * published exact position or an already-resolved selected product region. A
 * junction without a position falls through to the region; a stale or refused
 * selection resolves no spans and disables the action. Nothing here measures,
 * infers or extends a position.
 */
export function sequenceFocusAvailability(args: {
  readonly productValid: boolean;
  readonly junction: GibsonProductJunction | null;
  readonly payload: CreateDocumentPayload | null;
  readonly selection: ProductSelection | null;
}): { readonly enabled: boolean; readonly target: SequenceFocusTarget | null } {
  if (!args.productValid || args.payload === null) return { enabled: false, target: null };
  const junction = args.junction;
  if (junction !== null && junction.position !== null) {
    return { enabled: true, target: { kind: "point", position: junction.position } };
  }
  const spans = selectionHighlightGroups(args.payload, args.selection).flatMap(
    (group) => group.spans,
  );
  if (spans.length === 0) return { enabled: false, target: null };
  return { enabled: true, target: { kind: "region", spans } };
}

/** The current junction's windows as one synchronized highlight pass, or none. */
function currentJunctionHighlight(currentJunction: GibsonProductJunction | null): readonly {
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  readonly token: string;
  readonly className: string;
}[] {
  if (currentJunction === null || currentJunction.windows.length === 0) return [];
  return [
    {
      spans: currentJunction.windows,
      token: PREVIEW_TOKENS.junction,
      className: "assembly-product-preview__current-junction",
    },
  ];
}

interface ProductInspectorProps {
  /** The exact payload `create()` submits; null until the orchestrator builds it. */
  readonly payload: CreateDocumentPayload | null;
  /** The derived junction model, passed through to the Map tab unchanged. */
  readonly junctions: readonly GibsonProductJunction[];
  /**
   * The create projection the payload came from. The Provenance tab reads the
   * annotation remap's clipped windows and feature identities from it; the
   * other tabs never need it.
   */
  readonly plan?: CreatePlan | null;
  /**
   * The overlap semantics of the committed design. Absent keeps the legacy
   * per-primer reading; the coordinator supplies this from the design outcome.
   */
  readonly overlapSemantics?: "v1-arm" | "v2-shared" | undefined;
  /**
   * The committed request number: a shared target for v2, a per-primer arm for
   * v1. Null means no request was published, so none is shown beside the fact.
   */
  readonly requestedShared?: number | null | undefined;
  /** The tab the panel opens on; Map unless a host or test asks otherwise. */
  readonly initialTab?: ProductInspectorTab;
  /**
   * A science-derived coding-context reading at the selected junction. Null
   * means no reliable frame can be asserted, so the Sequence tab says so rather
   * than claiming an in-frame fusion.
   */
  readonly cdsContext?: string | null | undefined;
  /**
   * The controlled feature/primer selection (CU08). The shared Product-step
   * owner holds it, so the marks survive a tab switch, the Focus gate reads
   * the same value the map and sequence draw, and a candidate change discards
   * it with the rest of the inspection state.
   */
  readonly selection: ProductSelection | null;
  /** Stores the toggled selection: the same row again clears it, another replaces it. */
  readonly onSelectionChange: (next: ProductSelection | null) => void;
  /**
   * One Focus sequence request per interaction; null keeps the current tab.
   * The inspector switches to its Sequence tab and hands the target to the
   * sequence surface's own `selection` channel, which scrolls to it.
   */
  readonly focusRequest?: SequenceFocusRequest | null;
  /**
   * The junction the shared selection names as current. Its windows and
   * position mark the map and the sequence in one synchronized pass, and the
   * pass survives a trip to the Sequence tab and back. Null hides it.
   */
  readonly currentJunction?: GibsonProductJunction | null;
  /**
   * The map legend's per-junction open action. Present, each legend entry is
   * one native button opening that junction's detail; absent, the legend
   * renders exactly the facts it always did.
   */
  readonly onOpenJunction?: ((id: string, openerTestid: string) => void) | undefined;
  /**
   * Test id of the lower-left junction row that is the accessible equivalent
   * of a map marker. Defaults to the assembly prefix used by the wizard.
   */
  readonly junctionOpenerTestId?: ((junction: GibsonProductJunction) => string) | undefined;
}

// eslint-disable-next-line complexity -- one inspector owns its five tabs and the shared map strip
export function ProductInspector({
  payload,
  junctions,
  plan = null,
  overlapSemantics = "v1-arm",
  requestedShared = null,
  initialTab = "map",
  cdsContext = null,
  selection,
  onSelectionChange,
  focusRequest = null,
  currentJunction = null,
  onOpenJunction,
  junctionOpenerTestId = (junction) => `assembly-junction-select-${String(junction.index)}`,
}: ProductInspectorProps): JSX.Element {
  const [tab, setTab] = useState<ProductInspectorTab>(initialTab);
  const panelId = `${INSPECTOR_ID_PREFIX}-panel`;
  // Reason: one Focus request per interaction switches the inspector to its
  // Sequence tab. The focus move waits one frame so the tab control is the
  // committed one, mirroring the remedy-focus pattern the dialog uses. The
  // cleanup cancels a frame still queued when the request is masked away — a
  // candidate disappearing must not leave a focus move to fire after it.
  useEffect(() => {
    if (focusRequest === null) return;
    setTab("sequence");
    const frame = window.requestAnimationFrame(() => {
      // Reason: the Sequence tab is sticky and already visible once the panel
      // switches; focusing it must not scroll the compact modal body, because
      // the row surface's own selection channel owns the Focus sequence scroll.
      document
        .querySelector<HTMLElement>(`[data-testid="${INSPECTOR_ID_PREFIX}-tab-sequence"]`)
        ?.focus({ preventScroll: true });
    });
    return (): void => {
      window.cancelAnimationFrame(frame);
    };
  }, [focusRequest]);
  // The request's target rides the read-only surface's own `selection`
  // channel: the fork scrolls its rows to the point or span when the value
  // changes. The request's sequence number also versions the surface's mount
  // (CU09): re-raising an unchanged target after a manual scroll remounts the
  // passive surface once, so the mount-time selection re-centers through that
  // same existing channel instead of a private DOM scroller.
  const focusSelection = useMemo<AdapterSelection | null>(() => {
    if (focusRequest === null) return null;
    const target = focusRequest.target;
    if (target.kind === "point") return { kind: "caret", position: target.position };
    return {
      kind: "ranges",
      spans: target.spans.map((span) => rangeSpan(span.start, span.end)),
    };
  }, [focusRequest]);
  const focusSequenceVersion = focusRequest === null ? null : focusRequest.sequence;
  const tabStrip = (
    <TabStrip
      label="Product inspector"
      idPrefix={INSPECTOR_ID_PREFIX}
      activeId={tab}
      onSelect={(id) => {
        setTab(tabOf(id));
      }}
      items={PRODUCT_INSPECTOR_TABS.map((item) => ({
        id: item.id,
        label: item.label,
        controls: panelId,
        testId: `${INSPECTOR_ID_PREFIX}-tab-${item.id}`,
      }))}
    />
  );
  return (
    <div className="product-inspector" data-testid={INSPECTOR_ID_PREFIX}>
      {tab === "map" ? null : tabStrip}
      <div
        className={`product-inspector__panel product-inspector__panel--${tab}`}
        role="tabpanel"
        id={panelId}
        aria-labelledby={`${INSPECTOR_ID_PREFIX}-tab-${tab}`}
        data-testid={`${INSPECTOR_ID_PREFIX}-content`}
      >
        <InspectorPanel
          tab={tab}
          payload={payload}
          plan={plan}
          overlapSemantics={overlapSemantics}
          requestedShared={requestedShared}
          junctions={junctions}
          selection={selection}
          cdsContext={cdsContext}
          currentJunction={currentJunction}
          focusSelection={focusSelection}
          focusSequenceVersion={focusSequenceVersion}
          onOpenJunction={onOpenJunction}
          markerOpenerTestId={junctionOpenerTestId}
          mapTabStrip={tab === "map" ? tabStrip : undefined}
          onSelect={(next) => {
            onSelectionChange(toggleSelection(selection, next));
          }}
        />
      </div>
    </div>
  );
}

/** A tab id from the strip, or Map when a caller hands back something unknown. */
function tabOf(id: string): ProductInspectorTab {
  return PRODUCT_INSPECTOR_TABS.find((item) => item.id === id)?.id ?? "map";
}

/** Selecting the same row again clears it; a different row replaces it. */
function toggleSelection(
  current: ProductSelection | null,
  next: ProductSelection,
): ProductSelection | null {
  return sameSelection(current, next) ? null : next;
}

function sameSelection(current: ProductSelection | null, next: ProductSelection): boolean {
  return current !== null && current.kind === next.kind && current.id === next.id;
}

function InspectorPanel({
  tab,
  payload,
  plan,
  overlapSemantics,
  requestedShared,
  junctions,
  selection,
  cdsContext,
  currentJunction,
  focusSelection,
  focusSequenceVersion,
  onOpenJunction,
  markerOpenerTestId,
  mapTabStrip,
  onSelect,
}: {
  readonly tab: ProductInspectorTab;
  readonly payload: CreateDocumentPayload | null;
  readonly plan: CreatePlan | null;
  readonly overlapSemantics: "v1-arm" | "v2-shared";
  readonly requestedShared: number | null;
  readonly junctions: readonly GibsonProductJunction[];
  readonly selection: ProductSelection | null;
  readonly cdsContext: string | null;
  readonly currentJunction: GibsonProductJunction | null;
  readonly focusSelection: AdapterSelection | null;
  readonly focusSequenceVersion: number | null;
  readonly onOpenJunction?: ((id: string, openerTestid: string) => void) | undefined;
  readonly markerOpenerTestId: (junction: GibsonProductJunction) => string;
  readonly mapTabStrip: ReactNode;
  readonly onSelect: (next: ProductSelection) => void;
}): JSX.Element {
  if (tab === "map") {
    return (
      <ProductMapPanel
        payload={payload}
        junctions={junctions}
        selection={selection}
        currentJunction={currentJunction}
        tabStrip={mapTabStrip}
        markerOpenerTestId={markerOpenerTestId}
        onOpenJunction={onOpenJunction}
        onSelectionChange={onSelect}
      />
    );
  }
  if (tab === "provenance") {
    return (
      <ProductProvenancePanel
        payload={payload}
        plan={plan}
        junctions={junctions}
        overlapSemantics={overlapSemantics}
        requestedShared={requestedShared}
      />
    );
  }
  if (payload === null) return <InspectorIdle tab={tab} />;
  if (tab === "sequence") {
    return (
      <ProductSequencePanel
        payload={payload}
        selection={selection}
        cdsContext={cdsContext}
        currentJunction={currentJunction}
        focusSelection={focusSelection}
        focusSequenceVersion={focusSequenceVersion}
        onSelect={onSelect}
      />
    );
  }
  if (tab === "enzymes") {
    return <ProductEnzymesPanel payload={payload} selection={selection} onSelect={onSelect} />;
  }
  return <ProductPrimersPanel payload={payload} selection={selection} onSelect={onSelect} />;
}

/** A tab that needs the payload before a product exists. */
function InspectorIdle({ tab }: { readonly tab: ProductInspectorTab }): JSX.Element {
  return (
    <p className="modal__hint" data-testid={`${INSPECTOR_ID_PREFIX}-${tab}-idle`}>
      The {tab} view reads the payload the create call submits. Choose a product whose create
      payload is available; the Map tab still shows the reason a map cannot be drawn.
    </p>
  );
}

/**
 * One tab's permanent "how to read this view" prose, folded behind the same
 * keyboard-accessible Details pattern the Map caption uses (CU09/CU11). The
 * visible facts stay above it; nothing is removed, so the text remains
 * available to keyboard and assistive-technology users on demand.
 */
function InspectorNotes({
  testId,
  children,
}: {
  readonly testId: string;
  readonly children: string;
}): JSX.Element {
  return (
    <details className="product-inspector__notes" data-testid={testId}>
      <summary>About this view</summary>
      <p className="modal__hint">{children}</p>
    </details>
  );
}

/** The selected product's map tab: shared viewer full height with junction overlays. */
function ProductMapPanel({
  payload,
  junctions,
  selection,
  currentJunction,
  tabStrip,
  markerOpenerTestId,
  onOpenJunction,
  onSelectionChange,
}: {
  readonly payload: CreateDocumentPayload | null;
  readonly junctions: readonly GibsonProductJunction[];
  readonly selection: ProductSelection | null;
  readonly currentJunction: GibsonProductJunction | null;
  readonly tabStrip: ReactNode;
  readonly markerOpenerTestId: (junction: GibsonProductJunction) => string;
  readonly onOpenJunction?: ((id: string, openerTestid: string) => void) | undefined;
  readonly onSelectionChange?: ((next: ProductSelection) => void) | undefined;
}): JSX.Element {
  const detail = payload === null ? null : productSelectionDetail(payload, selection);
  const mapEnzymes = useMemo(
    () =>
      payload === null
        ? undefined
        : [...new Set(productEnzymeRows(payload).map((row) => row.enzyme))],
    [payload],
  );
  const mapSites = useMemo(
    () => (payload === null ? undefined : productEnzymeSites(payload)),
    [payload],
  );
  const selectedSiteKeys = useMemo(
    () => (selection !== null && selection.kind === "enzyme" ? [selection.id] : undefined),
    [selection],
  );
  const selectedMarkerIds = useMemo(
    () => (currentJunction === null ? undefined : [currentJunction.id]),
    [currentJunction],
  );
  const highlight = [
    ...(payload === null ? [] : selectionHighlightGroups(payload, selection)),
    // The current junction's windows ride one more pass, so the map marks the
    // junction the shared selection names and the mark survives a trip to the
    // Sequence tab and back.
    ...currentJunctionHighlight(currentJunction),
  ];
  const selectionStatus =
    detail === null
      ? undefined
      : {
          testId: `${INSPECTOR_ID_PREFIX}-map-selection`,
          text: `Selected ${detail.kind} ${detail.name} · ${detail.spanLabel}; its span is marked on this map and in the Sequence view.`,
        };
  return (
    <div className="product-inspector__map" data-testid={`${INSPECTOR_ID_PREFIX}-map`}>
      <ProductPreview
        payload={payload}
        junctions={junctions}
        label="Product"
        emptyReason={null}
        testId="assembly-product-preview"
        fill
        mapEnzymes={mapEnzymes}
        sites={mapSites}
        selectedSiteKeys={selectedSiteKeys}
        onSiteSelect={(key) => {
          onSelectionChange?.({ kind: "enzyme", id: key });
        }}
        selectedMarkerIds={selectedMarkerIds}
        selectionHighlight={highlight}
        stripLeading={tabStrip}
        stripStatus={selectionStatus}
        markerOpenerTestId={markerOpenerTestId}
        onOpenJunction={onOpenJunction}
      />
    </div>
  );
}

function ProductSequencePanel({
  payload,
  selection,
  cdsContext,
  currentJunction,
  focusSelection,
  focusSequenceVersion,
  onSelect,
}: {
  readonly payload: CreateDocumentPayload;
  readonly selection: ProductSelection | null;
  readonly cdsContext: string | null;
  readonly currentJunction: GibsonProductJunction | null;
  readonly focusSelection: AdapterSelection | null;
  readonly focusSequenceVersion: number | null;
  readonly onSelect: (next: ProductSelection) => void;
}): JSX.Element {
  const featureRows = useMemo(() => productFeatureRows(payload), [payload]);
  const primerRows = useMemo(() => productPrimerRows(payload), [payload]);
  // Reason: the sequence view draws the same exact product document the Map tab
  // draws, through the adapter's read-only surface; the selection's spans are
  // the ones `selectionHighlightGroups` resolved, so a marked row and the
  // marked bases cannot disagree. The current junction's windows and published
  // position ride the same passes the map draws, so both views mark the one
  // junction the shared selection names.
  const productDocument = useMemo(() => productPreviewDocument(payload), [payload]);
  const highlightGroups = useMemo(
    () => [
      ...selectionHighlightGroups(payload, selection),
      ...currentJunctionHighlight(currentJunction),
    ],
    [payload, selection, currentJunction],
  );
  const junctionMarkers = useMemo(
    () =>
      currentJunction === null || currentJunction.position === null
        ? []
        : [
            {
              position: currentJunction.position,
              token: PREVIEW_TOKENS.junction,
              className: "gibson-preview--junction",
            },
          ],
    [currentJunction],
  );
  const detail = productSelectionDetail(payload, selection);
  return (
    <div className="product-inspector__body" data-testid={`${INSPECTOR_ID_PREFIX}-sequence`}>
      <p className="modal__hint">
        {payload.residues.length.toLocaleString("en-US")} bases as stored in the create payload.
      </p>
      <InspectorNotes testId={`${INSPECTOR_ID_PREFIX}-notes-sequence`}>
        Features and primers are drawn on the sequence rows; choosing a row marks its span here.
      </InspectorNotes>
      <SelectionStatus detail={detail} />
      <p className="modal__hint" data-testid={`${INSPECTOR_ID_PREFIX}-cds-context`}>
        {cdsContext === null || cdsContext === ""
          ? "Coding context unavailable. No in-frame claim is made from residues alone."
          : cdsContext}
      </p>
      {/* Reason (CU09): the surface is keyed by the Focus request's sequence
          number, so each explicit Focus action mounts the passive surface once
          with its selection already set — the mount-time selection is what
          makes the fork re-center even when the same junction is focused again
          after a manual scroll. Between Focus actions the key is stable, so no
          other render remounts the surface and no private DOM scroller is
          reached for. */}
      <StaticSequencePreview
        key={focusSequenceVersion === null ? "focus-idle" : `focus-${String(focusSequenceVersion)}`}
        document={productDocument}
        testId={`${INSPECTOR_ID_PREFIX}-residues`}
        viewportHeight={210}
        highlightGroups={highlightGroups}
        markers={junctionMarkers}
        selection={focusSelection}
      />
      <details className="product-inspector__notes">
        <summary data-testid="assembly-product-annotation-summary">Features and primers</summary>
        <InspectorFeatureList rows={featureRows} selection={selection} onSelect={onSelect} />
        <InspectorPrimerList rows={primerRows} selection={selection} onSelect={onSelect} />
      </details>
    </div>
  );
}

function SelectionStatus({
  detail,
}: {
  readonly detail: ReturnType<typeof productSelectionDetail>;
}): JSX.Element {
  return (
    <p className="product-inspector__selection" data-testid={`${INSPECTOR_ID_PREFIX}-selection`}>
      {detail === null
        ? "No feature or primer is selected; every mapped span is marked."
        : `Selected ${detail.kind} ${detail.name} · ${detail.spanLabel}${
            detail.strand === null ? "" : ` · ${detail.strand} strand`
          }`}
    </p>
  );
}

function InspectorFeatureList({
  rows,
  selection,
  onSelect,
}: {
  readonly rows: readonly ProductFeatureRow[];
  readonly selection: ProductSelection | null;
  readonly onSelect: (next: ProductSelection) => void;
}): JSX.Element {
  return (
    <div className="product-inspector__group" data-testid={`${INSPECTOR_ID_PREFIX}-feature-list`}>
      <h4>Features on the product</h4>
      {rows.length === 0 ? (
        <p className="modal__hint">No feature is mapped onto this product.</p>
      ) : (
        <ul className="product-inspector__list">
          {rows.map((row, index) => (
            <li key={row.id}>
              <button
                type="button"
                className="product-inspector__row"
                aria-pressed={isSelected(selection, "feature", row.id)}
                onClick={() => {
                  onSelect({ kind: "feature", id: row.id });
                }}
                data-testid={`${INSPECTOR_ID_PREFIX}-feature-${String(index)}`}
              >
                <strong>{row.name}</strong> · {row.type} · {row.label} · {row.strand} strand
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InspectorPrimerList({
  rows,
  selection,
  onSelect,
}: {
  readonly rows: readonly ProductPrimerRow[];
  readonly selection: ProductSelection | null;
  readonly onSelect: (next: ProductSelection) => void;
}): JSX.Element {
  return (
    <div className="product-inspector__group" data-testid={`${INSPECTOR_ID_PREFIX}-primer-list`}>
      <h4>Primers on the product</h4>
      {rows.length === 0 ? (
        <p className="modal__hint">The payload carries no primer.</p>
      ) : (
        <ul className="product-inspector__list">
          {rows.map((row, index) => (
            <li key={row.id}>
              <button
                type="button"
                className="product-inspector__row"
                aria-pressed={isSelected(selection, "primer", row.id)}
                disabled={row.span === null}
                onClick={() => {
                  onSelect({ kind: "primer", id: row.id });
                }}
                data-testid={`${INSPECTOR_ID_PREFIX}-primer-${String(index)}`}
              >
                <strong>{row.name}</strong> · <PrimerPlacement row={row} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The primer's span and strand, or the adapter's named refusal. */
function PrimerPlacement({ row }: { readonly row: ProductPrimerRow }): JSX.Element {
  if (row.label === null) {
    return (
      <span data-testid={`${INSPECTOR_ID_PREFIX}-primer-refusal`}>
        not drawn ({row.refusalCode ?? "binding unavailable"})
      </span>
    );
  }
  return (
    <>
      {row.label} · {row.strand ?? "?"} strand
    </>
  );
}

function isSelected(
  selection: ProductSelection | null,
  kind: ProductSelection["kind"],
  id: string,
): boolean {
  return selection !== null && selection.kind === kind && selection.id === id;
}

function ProductEnzymesPanel({
  payload,
  selection,
  onSelect,
}: {
  readonly payload: CreateDocumentPayload;
  readonly selection: ProductSelection | null;
  readonly onSelect: (next: ProductSelection) => void;
}): JSX.Element {
  const rows = useMemo(() => productEnzymeRows(payload), [payload]);
  return (
    <div className="product-inspector__body" data-testid={`${INSPECTOR_ID_PREFIX}-enzymes`}>
      <p className="modal__hint">
        {rows.length} recognition site{rows.length === 1 ? "" : "s"} from the curated enzyme
        catalog, on the product residues as stored.
      </p>
      <InspectorNotes testId={`${INSPECTOR_ID_PREFIX}-notes-enzymes`}>
        Positions are 1-based; the cut is the top-strand nick. Choosing a row selects the site on
        the map by its stable occurrence and coordinate.
      </InspectorNotes>
      {rows.length === 0 ? (
        <p className="modal__hint" data-testid={`${INSPECTOR_ID_PREFIX}-enzymes-empty`}>
          None of the curated enzymes recognizes this product.
        </p>
      ) : (
        <table className="product-inspector__table">
          <caption className="visually-hidden">
            Curated enzyme sites on the selected product
          </caption>
          <thead>
            <tr>
              <th scope="col">Enzyme</th>
              <th scope="col">Site</th>
              <th scope="col">Strand</th>
              <th scope="col">Cut</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <EnzymeRow
                row={row}
                index={index}
                selected={isSelected(selection, "enzyme", productEnzymeRowId(row))}
                onSelect={onSelect}
                key={productEnzymeRowId(row)}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function EnzymeRow({
  row,
  index,
  selected,
  onSelect,
}: {
  readonly row: ProductEnzymeRow;
  readonly index: number;
  readonly selected: boolean;
  readonly onSelect: (next: ProductSelection) => void;
}): JSX.Element {
  const id = productEnzymeRowId(row);
  return (
    <tr
      data-testid={`${INSPECTOR_ID_PREFIX}-enzyme-${String(index)}`}
      data-site-key={id}
      data-selected={selected ? "true" : undefined}
    >
      <td>
        <button
          type="button"
          className="product-inspector__row"
          aria-pressed={selected}
          aria-current={selected ? "true" : undefined}
          data-testid={`${INSPECTOR_ID_PREFIX}-enzyme-select-${String(index)}`}
          onClick={() => {
            onSelect({ kind: "enzyme", id });
          }}
        >
          {row.enzyme}
        </button>
      </td>
      <td>{String(row.siteStart + 1)}</td>
      <td>{row.strand}</td>
      <td>{String(row.cut + 1)}</td>
    </tr>
  );
}

function ProductPrimersPanel({
  payload,
  selection,
  onSelect,
}: {
  readonly payload: CreateDocumentPayload;
  readonly selection: ProductSelection | null;
  readonly onSelect: (next: ProductSelection) => void;
}): JSX.Element {
  const rows = useMemo(() => productPrimerRows(payload), [payload]);
  return (
    <div className="product-inspector__body" data-testid={`${INSPECTOR_ID_PREFIX}-primers-tab`}>
      <InspectorNotes testId={`${INSPECTOR_ID_PREFIX}-notes-primers`}>
        The binding the product map draws for each payload primer. A row whose binding the adapter
        refuses is named, not guessed.
      </InspectorNotes>
      <InspectorPrimerList rows={rows} selection={selection} onSelect={onSelect} />
    </div>
  );
}

/**
 * The Provenance tab: the annotation remap's own report, not a second mapping.
 *
 * A clipped feature shows the product windows it survives on; a feature
 * identity shows the occurrence-scoped key the remap placed it under, joined to
 * its product row when the payload still carries it.
 */
function ProvenanceJunctionFacts({
  junctions,
  overlapSemantics,
  requestedShared,
}: {
  readonly junctions: readonly GibsonProductJunction[];
  readonly overlapSemantics: "v1-arm" | "v2-shared";
  readonly requestedShared: number | null;
}): JSX.Element | null {
  if (junctions.length === 0) return null;
  return (
    <ul className="modal__hint" data-testid={`${INSPECTOR_ID_PREFIX}-junction-facts`}>
      {junctions.map((junction, index) => {
        const report = achievedOverlapReport({
          semantics: overlapSemantics,
          ...(requestedShared === null ? {} : { perPrimerArm: requestedShared, requestedShared }),
          actualShared: junction.overlapLength ?? 0,
        });
        const request =
          report.semantics === "v2-shared" ? report.requestedShared : report.perPrimerArm;
        const achievedShared = junction.overlapLength;
        const indexLabel = String(index);
        return (
          <li key={`junction-${indexLabel}`}>
            {sharedJunctionText(junction)} ·{" "}
            {request === null ? null : (
              <>
                <span data-testid={`${INSPECTOR_ID_PREFIX}-junction-requested-${indexLabel}`}>
                  {report.semantics === "v2-shared"
                    ? `requested shared ${String(request)} bp`
                    : `${String(request)} bp added per primer`}
                </span>{" "}
                ·{" "}
              </>
            )}
            <span data-testid={`${INSPECTOR_ID_PREFIX}-junction-achieved-${indexLabel}`}>
              {achievedShared === null
                ? "achieved unavailable"
                : `achieved ${request === null ? "shared " : ""}${String(report.achievedShared)} bp`}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function ProductProvenancePanel({
  payload,
  plan,
  junctions,
  overlapSemantics,
  requestedShared,
}: {
  readonly payload: CreateDocumentPayload | null;
  readonly plan: CreatePlan | null;
  readonly junctions: readonly GibsonProductJunction[];
  readonly overlapSemantics: "v1-arm" | "v2-shared";
  readonly requestedShared: number | null;
}): JSX.Element {
  const mapped = plan?.ok === true ? plan : null;
  const clipped =
    mapped === null ? [] : productClippedRows(mapped.clipped, payload?.residues.length ?? 0);
  const features = payload === null ? [] : productFeatureRows(payload);
  const identities = mapped === null ? [] : productIdentityRows(mapped.identities, features);
  return (
    <div className="product-inspector__body" data-testid={`${INSPECTOR_ID_PREFIX}-provenance`}>
      <InspectorNotes testId={`${INSPECTOR_ID_PREFIX}-notes-provenance`}>
        What the assembly&apos;s own annotation remap recorded: the surviving product windows of a
        feature a junction clipped, and the occurrence-scoped identity of every source feature
        placed on the product.
      </InspectorNotes>
      {clipped.length === 0 && identities.length === 0 ? (
        <p className="modal__hint" data-testid={`${INSPECTOR_ID_PREFIX}-provenance-empty`}>
          No clipped feature and no feature identity is recorded: no source annotation was cut at a
          product junction, and no feature was remapped onto this product.
        </p>
      ) : (
        <>
          <InspectorClippedList rows={clipped} />
          <InspectorIdentityList rows={identities} />
        </>
      )}
      <ProvenanceJunctionFacts
        junctions={junctions}
        overlapSemantics={overlapSemantics}
        requestedShared={requestedShared}
      />
      <p className="modal__hint" data-testid={`${INSPECTOR_ID_PREFIX}-topology-source`}>
        Topology comes from the operation&apos;s verified joins. The map&apos;s circular or
        horizontal display style is view-only and never changes it.
      </p>
    </div>
  );
}

function InspectorClippedList({
  rows,
}: {
  readonly rows: readonly ProductClippedRow[];
}): JSX.Element {
  return (
    <div className="product-inspector__group" data-testid={`${INSPECTOR_ID_PREFIX}-clipped-list`}>
      <h4>Features clipped at a junction</h4>
      {rows.length === 0 ? (
        <p className="modal__hint">No source feature crosses a junction on this product.</p>
      ) : (
        <ul className="product-inspector__list">
          {rows.map((row, index) => (
            <li
              key={row.productFeatureId}
              data-testid={`${INSPECTOR_ID_PREFIX}-clipped-${String(index)}`}
            >
              <strong>{row.name}</strong> · clipped to {row.label} · {row.reason} · {row.role}
              {row.occurrenceId === null ? "" : ` occurrence ${row.occurrenceId}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InspectorIdentityList({
  rows,
}: {
  readonly rows: readonly ProductIdentityRow[];
}): JSX.Element {
  return (
    <div className="product-inspector__group" data-testid={`${INSPECTOR_ID_PREFIX}-identity-list`}>
      <h4>Feature identities</h4>
      {rows.length === 0 ? (
        <p className="modal__hint">No source feature was remapped onto this product.</p>
      ) : (
        <ul className="product-inspector__list">
          {rows.map((row, index) => (
            <li
              key={row.productFeatureId}
              data-testid={`${INSPECTOR_ID_PREFIX}-identity-${String(index)}`}
            >
              <strong>{row.name}</strong> · {row.role} occurrence {row.occurrenceId} ·{" "}
              {row.featureLabel === null
                ? "not on the product"
                : `on the product at ${row.featureLabel}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
