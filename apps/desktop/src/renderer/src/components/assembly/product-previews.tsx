/**
 * Product-tab previews: the selected product's summary quadrants and the
 * Golden Gate and terminal-homology option blocks.
 *
 * They render the science answer as text and callouts and own no state; the
 * product step supplies the outcome, plans and callouts.
 */

import { Fragment, type JSX } from "react";
import { ASSEMBLY_DEFAULT_OVERLAP, goldenGateSiteSummary } from "@slapgene/science";
import { type CreateDocumentPayload } from "../../../../shared/ipc";
import {
  GOLDEN_GATE_FIDELITY_NOTICE,
  describeGoldenGateRegion,
  gibsonOverlapCalloutText,
  type GibsonJunctionCallout,
  type GoldenGateFragmentReport,
} from "../../assembly-model";
import { ProductInspector, type SequenceFocusRequest } from "./product-inspector";
import type { ProductInspectorTab, ProductSelection } from "./product-inspection-model";
import { type PartPlanOutcome, type PlannedPart } from "../../assembly-wizard-model";
import { type GibsonProductJunction } from "../../assembly-workspace-model";
import { WizardNotice } from "../wizard/WizardNotice";
import { PcrDocumentsChoice, type WizardFooterPcrOption } from "../wizard/WizardFooter";
import { WizardQuadrant } from "../wizard/WizardQuadrants";
import { primerSummaryText, rowHasSource } from "./fragment-row-editor";
import {
  ProductCompositionFigure,
  SourceShape,
  reactionOccurrenceClass,
} from "../wizard/ReactionSchematic";
import { type ProductTopology } from "./linear-topology-choice";
import {
  type NamedError,
  type FragmentRow,
  type AssemblySuccess,
  type CreatePlan,
  type PlannedRow,
} from "../assembly/assembly-helpers";

/** The clipped-feature rule the annotation notice states, in one sentence. */
const ANNOTATION_CLIP_NOTICE =
  "Features that cross a junction are kept on the product, clipped at the junction, and marked partial.";

/**
 * One planned source piece in the pre-product schematic. Presentation only:
 * the coordinator supplies these fields from facts already resolved elsewhere,
 * and this panel never derives residues, a map or a product from them.
 */
interface PlanningPiece {
  readonly name: string;
  readonly length: number | null;
  readonly topology: "circular" | "linear";
  readonly role: "vector" | "insert";
  /** The row's declared direction, when the coordinator supplies it. */
  readonly orientation?: "+" | "-" | undefined;
  /** The known preparation badge, e.g. `PCR` or `direct`; null when unresolved. */
  readonly preparation?: string | null | undefined;
}

/** An intended (not yet verified) join between two named planned pieces. */
interface PlanningJoin {
  readonly left: string;
  readonly right: string;
  readonly label: string;
  readonly verified: boolean;
}

/** The pre-product plan, rendered as a labeled schematic rather than a map. */
export interface PlanningSchematic {
  readonly pieces: readonly PlanningPiece[];
  readonly joins: readonly PlanningJoin[];
  readonly freeEnds: readonly string[];
  readonly intention: "circular" | "linear";
}

/** The generic silhouette for one declared planning piece. */
function planningPieceShape(piece: PlanningPiece): "ring" | "line" | "bar" {
  if (piece.role !== "vector") return "bar";
  return piece.topology === "circular" ? "ring" : "line";
}

function planningPieceOrientation(piece: PlanningPiece): string {
  if (piece.orientation === undefined) return "direction not stated";
  return piece.orientation === "+" ? "forward →" : "← reverse complement";
}

function PlanningPieceFigure({
  piece,
  index,
}: {
  readonly piece: PlanningPiece;
  readonly index: number;
}): JSX.Element {
  const shape = planningPieceShape(piece);
  return (
    <div
      className={`assembly-planning__bar reaction-schematic__source reaction-schematic__source--${shape} ${reactionOccurrenceClass(
        index,
      )}`}
      data-testid={`assembly-planning-piece-${String(index)}`}
      data-orientation={piece.orientation ?? "unknown"}
      data-role={piece.role}
      data-prepared={piece.preparation ?? "unknown"}
    >
      <div className="reaction-schematic__shape-band">
        <SourceShape shape={shape} />
      </div>
      <span className="assembly-planning__bar-name">
        {piece.name} · {planningPieceOrientation(piece)}
      </span>
      <span className="assembly-planning__bar-meta">
        {piece.length === null
          ? "length unavailable"
          : `${piece.length.toLocaleString("en-US")} bp`}{" "}
        · {piece.topology} · {piece.role === "vector" ? "vector" : "insert"}
      </span>
      <span className="assembly-planning__badge">{piece.preparation ?? "preparation pending"}</span>
    </div>
  );
}

/**
 * The planned assembly overview: the lower-left presentation of a real,
 * unverified plan. Ordered source pieces, the intended joins and the dashed
 * planned product. It is a relationship schematic, never a map or a product.
 */
export function PlannedProductOverview({
  planning,
}: {
  readonly planning: PlanningSchematic;
}): JSX.Element {
  const circular = planning.intention === "circular";
  const lengthsKnown = planning.pieces.every(
    (piece) => piece.length !== null && Number.isFinite(piece.length) && piece.length > 0,
  );
  const total = lengthsKnown
    ? planning.pieces.reduce((sum, piece) => sum + (piece.length ?? 0), 0)
    : null;
  const contributions = planning.pieces.map((piece, index) => ({
    key: `${piece.role}-${piece.name}-${String(index)}`,
    name: piece.name,
    length: piece.length,
    orientation: piece.orientation ?? null,
  }));
  const markers = planning.joins.map((join, index) => {
    let boundary: number | null = null;
    if (total !== null) {
      if (index < planning.pieces.length - 1) {
        boundary = planning.pieces
          .slice(0, index + 1)
          .reduce((sum, piece) => sum + (piece.length ?? 0), 0);
      } else if (circular) {
        boundary = 0;
      }
    }
    return {
      key: `planning-join-${String(index)}`,
      label: `J${String(index + 1)}`,
      accessibleLabel: `J${String(index + 1)} · ${join.left} ↔ ${join.right} · ${join.label} · pending, not yet verified`,
      testId: `assembly-planning-marker-${String(index)}`,
      position: boundary,
      status: "pending" as const,
      closure: index === planning.pieces.length - 1 && circular ? true : false,
      symbol: "…",
    };
  });
  return (
    <section
      className="assembly-planning"
      data-testid="assembly-product-planning"
      aria-labelledby="assembly-planning-heading"
    >
      <header className="assembly-planning__header">
        <h3 id="assembly-planning-heading" data-testid="assembly-planning-heading">
          Assembly overview
        </h3>
      </header>
      <div
        className="assembly-planning__map reaction-schematic__reaction"
        data-testid="assembly-planning-map"
        aria-label="Oriented part bars in product order"
      >
        {planning.pieces.map((piece, index) => (
          <Fragment key={`${piece.role}-${piece.name}-${String(index)}`}>
            {index > 0 ? (
              <span
                className="assembly-planning__direction"
                aria-hidden="true"
                data-testid={`assembly-planning-arrow-${String(index)}`}
              >
                →
              </span>
            ) : null}
            <PlanningPieceFigure piece={piece} index={index} />
          </Fragment>
        ))}
        {planning.pieces.length === 0 ? null : (
          <>
            <span
              className="assembly-planning__direction"
              aria-hidden="true"
              data-testid="assembly-planning-arrow-product"
            >
              →
            </span>
            {/* The planned product is one relationship node, not a map: its
                segments are the ordered declared pieces, its outline is dashed
                and it carries no residues or coordinates. Its length stays
                explicitly pending rather than derived. */}
            <div
              className="assembly-planning__product reaction-schematic__product"
              data-testid="assembly-planning-product"
              data-verified="false"
              data-topology={planning.intention}
            >
              <ProductCompositionFigure
                topology={planning.intention}
                productLength={total}
                contributions={contributions}
                markers={markers}
                pending
                contributionsTestId="assembly-planning-contributions"
              />
              <span className="reaction-schematic__product-name">Planned product</span>
              <span className="assembly-planning__product-meta">
                Not yet verified · {circular ? "circular intent" : "linear intent"} · length pending
              </span>
            </div>
          </>
        )}
      </div>
      <ul className="assembly-planning__joins">
        {planning.joins.map((join, index) => (
          <li
            key={`${join.left}-${join.right}-${String(index)}`}
            data-testid={`assembly-planning-join-${String(index)}`}
            data-verified={join.verified}
            data-status={join.verified ? "verified" : "pending"}
          >
            <span className="assembly-planning__join-id">J{index + 1}</span>{" "}
            <span className="assembly-planning__join" data-verified={join.verified}>
              {join.left} ↔ {join.right}
            </span>{" "}
            · {join.label} ·{" "}
            <span
              className="assembly-planning__join-status"
              data-testid={`assembly-planning-join-status-${String(index)}`}
            >
              {join.verified ? "verified join" : "pending, not yet verified"}
            </span>
          </li>
        ))}
      </ul>
      {planning.freeEnds.length > 0 && (
        <>
          <h4>Free ends</h4>
          <ul className="assembly-planning__free-ends">
            {planning.freeEnds.map((freeEnd, index) => (
              <li
                key={`${freeEnd}-${String(index)}`}
                data-testid={`assembly-planning-free-end-${String(index)}`}
              >
                {freeEnd}
              </li>
            ))}
          </ul>
        </>
      )}
      {/* The intent and the explanatory prose are secondary to the plan and its
          callouts, so they share one keyboard-accessible disclosure. The facts
          stay in the document and the callouts keep the visible room. */}
      <details className="assembly-planning__intent" data-testid="assembly-planning-intent">
        <summary>Plan intent</summary>
        <p className="modal__hint" data-testid="assembly-planning-note">
          The current plan, not a finished product map. No product sequence exists until the
          operation returns one.
        </p>
        <p className="modal__hint" data-testid="assembly-planning-intention" role="status">
          Intention: {circular ? "close the last junction" : "keep two free ends"}.
        </p>
        {circular && (
          <p className="modal__hint" data-testid="assembly-planning-closing-join">
            Requested closing join: last part back to first. This is an intent, not a verified join;
            the candidate reports the resulting topology.
          </p>
        )}
      </details>
    </section>
  );
}

/**
 * The truthful upper-left state before a product exists. The approved pending
 * reference draws no map here; the planned assembly lives in the lower-left
 * overview, so this cell states only the absent product and its caption.
 */
function ProductPendingPlaceholder(): JSX.Element {
  return (
    <div
      className="assembly-product-placeholder"
      data-testid="assembly-product-pending-placeholder"
    >
      <h3 data-testid="assembly-product-pending-heading">Product not yet available</h3>
      <p className="modal__hint" data-testid="assembly-product-pending-note">
        No product map is drawn until the operation returns a product. The planned assembly is in
        the overview below.
      </p>
      <p
        className="assembly-product-placeholder__status"
        data-testid="assembly-product-pending-status"
      >
        No current product
      </p>
    </div>
  );
}

/** The pre-product panel: the absent-product placeholder, or the idle hint. */
function previewIdle(planning: PlanningSchematic | null): JSX.Element {
  return planning === null ? (
    <p className="modal__hint" data-testid="assembly-product-preview-idle">
      The chosen product&apos;s map appears here once the plan has an answer and one candidate is
      chosen.
    </p>
  ) : (
    <ProductPendingPlaceholder />
  );
}

/** True only when a selected candidate disagrees with the declared intent. */
function previewStaleTopology(
  product: AssemblySuccess["products"][number] | null,
  declared: ProductTopology | undefined,
): boolean {
  return declared !== undefined && product !== null && product.topology !== declared;
}

// R4: the extra branch forwards the committed overlap request to the inspector.
// eslint-disable-next-line complexity
export function ProductPreviewQuadrant({
  selectedProduct,
  previewPayload,
  junctions,
  plan = null,
  annotationNotice = null,
  productTopology,
  planning = null,
  cdsContext = null,
  overlapSemantics = "v1-arm",
  requestedShared = null,
  selection = null,
  onSelectionChange,
  focusRequest = null,
  currentJunction = null,
  onOpenJunction,
  initialTab = "map",
}: {
  readonly selectedProduct: AssemblySuccess["products"][number] | null;
  /**
   * The payload the selected product will be created from, ready to draw.
   *
   * The map is drawn from this value whenever a product is selected. It is not
   * gated on a successful create plan: annotation mapping can refuse while the
   * science has already produced the molecule, and hiding the map then would
   * withdraw the one thing the user can inspect.
   */
  readonly previewPayload?: CreateDocumentPayload | null;
  readonly junctions: readonly GibsonProductJunction[];
  /** The create projection the payload came from; the inspector's Provenance tab reads it. */
  readonly plan?: CreatePlan | null;
  /**
   * The orchestrator's annotation result for this product, e.g. the number of
   * features that had to be clipped. Shown as a warning beside the map.
   */
  readonly annotationNotice?: string | null;
  /**
   * The declared topology. When it disagrees with the selected candidate, the
   * stale map is withheld instead of drawing a circular molecule for a linear
   * request; the orchestrator's filtering normally prevents this state.
   */
  readonly productTopology?: ProductTopology;
  /**
   * The pre-product plan of source pieces, intended joins and free ends.
   * Rendered only while no product is selected; the coordinator supplies it
   * from already-resolved facts so this panel never invents DNA.
   */
  readonly planning?: PlanningSchematic | null | undefined;
  /**
   * A science-derived CDS reading at the selected junction. Null means no
   * reliable frame context, which the inspector says plainly instead of
   * guessing an in-frame result.
   */
  readonly cdsContext?: string | null | undefined;
  /** Committed overlap semantics, forwarded to the inspector's junction facts. */
  readonly overlapSemantics?: "v1-arm" | "v2-shared" | undefined;
  /** Committed request number, forwarded to the inspector's junction facts. */
  readonly requestedShared?: number | null | undefined;
  /**
   * The shared Product-step selection state (CU08): the inspector's controlled
   * feature/primer selection, the one Focus request per interaction, the
   * junction the selection names as current, and the legend's open action. The
   * coordinator owns all four; this quadrant forwards them unchanged.
   */
  readonly selection?: ProductSelection | null;
  readonly onSelectionChange: (next: ProductSelection | null) => void;
  readonly focusRequest?: SequenceFocusRequest | null;
  readonly currentJunction?: GibsonProductJunction | null;
  readonly onOpenJunction?: (id: string, openerTestid: string) => void;
  /** Optional initial inspector tab; Map by default. */
  readonly initialTab?: ProductInspectorTab;
}): JSX.Element {
  const payload = previewPayload ?? null;
  const staleTopology = previewStaleTopology(selectedProduct, productTopology);
  return (
    <WizardQuadrant quadrant="dna" modifier="dna" testId="assembly-quad-product-dna">
      {selectedProduct === null ? (
        previewIdle(planning)
      ) : (
        <>
          {staleTopology ? (
            <WizardNotice kind="alert" testId="assembly-product-topology-mismatch">
              The selected candidate is {selectedProduct.topology}, but the declared product
              topology is {productTopology}. The map below shows the science-verified candidate; its
              topology is not changed by the declaration.
            </WizardNotice>
          ) : null}
          {annotationNotice === null || annotationNotice === "" ? null : (
            <p
              className="assembly-preview__annotation-notice"
              role="status"
              data-testid="assembly-product-annotation-notice"
            >
              <strong>Annotation notice</strong> · {annotationNotice} {ANNOTATION_CLIP_NOTICE}
            </p>
          )}
          <ProductInspector
            payload={payload}
            junctions={junctions}
            plan={plan}
            initialTab={initialTab}
            cdsContext={cdsContext}
            overlapSemantics={overlapSemantics}
            requestedShared={requestedShared}
            selection={selection}
            onSelectionChange={onSelectionChange}
            focusRequest={focusRequest}
            currentJunction={currentJunction}
            onOpenJunction={onOpenJunction}
          />
        </>
      )}
    </WizardQuadrant>
  );
}

/**
 * The Product step's output group: the existing opt-in PCR-document checkbox,
 * moved from the footer into the right inspector without changing its state,
 * label, disabled reason or test ids.
 */
export function ProductOutputOptions({
  option,
}: {
  readonly option: WizardFooterPcrOption;
}): JSX.Element {
  return (
    <section
      className="assembly-product-output"
      aria-labelledby="assembly-product-output-heading"
      data-testid="assembly-product-output"
    >
      <h4 id="assembly-product-output-heading" className="assembly-gibson-parts__title">
        Output
      </h4>
      <PcrDocumentsChoice option={option} testIdPrefix="assembly" />
    </section>
  );
}

export function GoldenGateProductSummary({
  enzyme,
  vectorPlan,
  vectorSiteSummary,
  reports,
  state = "pending",
  refusal = null,
}: {
  readonly enzyme: string;
  readonly vectorPlan: PartPlanOutcome;
  readonly vectorSiteSummary: ReturnType<typeof goldenGateSiteSummary> | null;
  readonly reports: readonly GoldenGateFragmentReport[];
  readonly state?: "pending" | "refused" | "resolved";
  readonly refusal?: { readonly code: string; readonly message: string } | null;
}): JSX.Element {
  return (
    <div
      className="assembly-wizard__group"
      data-testid="assembly-gg-product-summary"
      data-state={state}
    >
      <p className="modal__hint" data-testid="assembly-gg-product-state" data-state={state}>
        {state === "resolved"
          ? "Resolved Golden Gate product: the junctions below are read from the science result."
          : state === "refused" && refusal !== null
            ? `${refusal.code}: ${refusal.message}`
            : "Golden Gate product pending: resolve the vector sites and every insert before assembly."}
      </p>
      <p className="modal__hint">
        Golden Gate enzyme <strong>{enzyme}</strong>: the operation digests the vector and every
        insert at its two sites and ligates the cohesive ends into one circular product in the
        declared row order. No overlap or circular flag is a choice here.
      </p>
      <ul className="assembly-limits__list" data-testid="assembly-gg-part-lengths">
        <li data-testid="assembly-gg-vector-line">
          Linearized vector:{" "}
          {vectorPlan.ok
            ? `${vectorPlan.part.name}, ${vectorPlan.part.length.toLocaleString("en-US")} bp, ${vectorPlan.part.topology}${
                vectorSiteSummary === null
                  ? ""
                  : `, ${describeGoldenGateRegion(vectorSiteSummary, enzyme) ?? "region unavailable"}`
              }`
            : "unavailable"}
        </li>
        {reports.length === 0 && <li>Fragment: no insert row</li>}
        {reports.map((report, index) => (
          <li key={report.rowKey} data-testid={`assembly-gg-fragment-line-${String(index)}`}>
            Fragment {index + 1}: {report.name}, {report.length.toLocaleString("en-US")} bp,{" "}
            {report.topology}, {report.orientation === "+" ? "forward" : "reverse complement"}.{" "}
            {report.overhangText}
          </li>
        ))}
      </ul>
      <p className="modal__hint" data-testid="assembly-gg-fidelity">
        {GOLDEN_GATE_FIDELITY_NOTICE}
      </p>
    </div>
  );
}

export function HomologyProductOptions({
  overlapText,
  overlapValid,
  productTopology,
  onOverlapText,
  designedOverlapMinimum = null,
  semantics = null,
}: {
  readonly overlapText: string;
  readonly overlapValid: boolean;
  readonly productTopology: ProductTopology;
  readonly onOverlapText: (text: string) => void;
  /** Kept on the frozen prop shape; the design workflow owns this control. */
  readonly onProductTopologyChange?: ((topology: ProductTopology) => void) | undefined;
  readonly redesignNotice?: string | null | undefined;
  /**
   * The minimum derived from the designed overlaps. When supplied, Product
   * shows it read-only and keeps the separate detection threshold in Advanced.
   */
  readonly designedOverlapMinimum?: number | null | undefined;
  /**
   * The committed overlap reading, e.g. the per-primer homology arm meaning.
   * It is explanatory, so it lives inside the same Advanced disclosure rather
   * than as permanent product prose.
   */
  readonly semantics?: string | null | undefined;
}): JSX.Element {
  return (
    <div className="assembly-homology-options" data-testid="assembly-homology-options">
      {designedOverlapMinimum === null ? (
        <details
          className="assembly-homology-options__advanced"
          data-testid="assembly-overlap-advanced"
          open={designedOverlapMinimum === null}
        >
          <summary>Advanced detection threshold</summary>
          <div className="modal__row">
            <label className="modal__field">
              <span>Detection threshold (direct fragments)</span>
              <input
                type="number"
                min={1}
                step={1}
                value={overlapText}
                aria-invalid={!overlapValid}
                onChange={(event) => {
                  onOverlapText(event.target.value);
                }}
                data-remedy-focus="action:overlap-input"
                data-testid="assembly-overlap"
              />
            </label>
          </div>
          <details className="assembly-homology-options__help" data-testid="assembly-overlap-help">
            <summary>How the threshold applies</summary>
            {semantics === null ? null : (
              <p className="modal__hint" data-testid="assembly-overlap-semantics">
                {semantics}
              </p>
            )}
            <p className="modal__hint">
              Applies only to directly supplied homology. Wizard-designed overlaps supply their own
              minimum; the default is {String(ASSEMBLY_DEFAULT_OVERLAP)} bp.
            </p>
            <p className="modal__hint" data-testid="assembly-homology-intent">
              Declared closing intent:{" "}
              {productTopology === "circular" ? "close the last junction" : "keep two free ends"}.
              The selected product reports its own verified topology.
            </p>
          </details>
        </details>
      ) : (
        // CU11: the designed minimum and the declared intent are settings, not
        // primary facts. They rest behind the same disclosure the direct
        // threshold uses, so the Product configuration column leads with the
        // design action and the prepared-part facts.
        <details
          className="assembly-homology-options__advanced"
          data-testid="assembly-overlap-advanced"
        >
          <summary>Assembly settings</summary>
          {semantics === null ? null : (
            <p className="modal__hint" data-testid="assembly-overlap-semantics">
              {semantics}
            </p>
          )}
          <p className="modal__hint" data-testid="assembly-overlap-derived-minimum">
            Derived minimum from the designed overlaps: {String(designedOverlapMinimum)} bp.
          </p>
          <p className="modal__hint" data-testid="assembly-homology-intent">
            Declared closing intent:{" "}
            {productTopology === "circular" ? "close the last junction" : "keep two free ends"}. The
            selected product reports its own verified topology.
          </p>
        </details>
      )}
    </div>
  );
}

/** The row's prepared molecule, or the exact reason no length is claimed. */
function fragmentPreparedFacts(
  row: FragmentRow | undefined,
  part: PlannedPart | null,
): {
  readonly amount: string;
  readonly preparation: string;
} {
  if (row === undefined) {
    return {
      amount: part === null ? "no sequence" : `${part.length.toLocaleString("en-US")} bp`,
      preparation: "no insert row",
    };
  }
  if (row.sourceMode === "direct") {
    return {
      amount: part === null ? "no sequence" : `${part.length.toLocaleString("en-US")} bp`,
      preparation: "used directly",
    };
  }
  if (row.design === null) {
    // A template row's source length is not its prepared length: the amplicon
    // does not exist until the pair does, so the length is stated as pending.
    return {
      amount: "prepared length pending",
      preparation: "PCR template, primer pair not designed",
    };
  }
  if (row.design.amplicon === null) {
    return {
      amount: "prepared length unavailable",
      preparation: "PCR template, primer pair refused",
    };
  }
  return {
    amount: `${row.design.amplicon.length.toLocaleString("en-US")} bp`,
    preparation: "PCR amplicon with homology tails",
  };
}

function GibsonFragmentSourceRoute({
  row,
  single,
  index,
  onInspectSource,
}: {
  readonly row: FragmentRow | undefined;
  readonly single: boolean;
  readonly index: number;
  readonly onInspectSource?: (() => void) | undefined;
}): JSX.Element | null {
  if (row === undefined) return null;
  if (!rowHasSource(row)) {
    return <span className="assembly-prepared__absent">No fragment source selected</span>;
  }
  if (onInspectSource === undefined) return null;
  return (
    <button
      type="button"
      className="link-button"
      aria-label={`Inspect fragment source: Fragment ${String(index + 1)}, ${row.name}`}
      onClick={onInspectSource}
      data-testid={
        single
          ? "assembly-gibson-inspect-fragment"
          : `assembly-gibson-inspect-fragment-${String(index)}`
      }
      data-row-key={row.rowKey}
    >
      Inspect fragment source
    </button>
  );
}

function fragmentRowFacts(
  row: FragmentRow | undefined,
  part: PlannedPart | null,
): {
  readonly amount: string;
  readonly preparation: string;
  readonly amplicon: {
    readonly start: number;
    readonly end: number;
    readonly length: number;
  } | null;
} {
  const facts = fragmentPreparedFacts(row, part);
  const amplicon =
    row !== undefined && row.sourceMode === "template" ? (row.design?.amplicon ?? null) : null;
  return { ...facts, amplicon };
}

function FragmentPreparedFacts({
  index,
  single,
  row,
  facts,
}: {
  readonly index: number;
  readonly single: boolean;
  readonly row: FragmentRow | undefined;
  readonly facts: ReturnType<typeof fragmentRowFacts>;
}): JSX.Element {
  const prefix = single ? "Fragment: " : `Fragment ${index + 1}: `;
  if (row === undefined) return <span>{prefix}no insert row</span>;
  if (facts.amplicon === null) {
    return <span>{`${prefix}${row.name}, ${facts.amount} · ${facts.preparation}`}</span>;
  }
  const amplifiedTestId = single
    ? "assembly-gibson-amplified-region"
    : `assembly-gibson-amplified-region-${String(index)}`;
  return (
    <span>
      {`${prefix}${row.name} · ${facts.preparation} · `}
      <span data-testid={amplifiedTestId}>
        Amplified region {facts.amplicon.start + 1}..{facts.amplicon.end} ·{" "}
        {facts.amplicon.length.toLocaleString("en-US")} bp
      </span>
    </span>
  );
}

export function GibsonFragmentBlock({
  index,
  single,
  row,
  part,
  onInspectSource,
}: {
  readonly index: number;
  readonly single: boolean;
  readonly row: FragmentRow | undefined;
  readonly part: PlannedPart | null;
  readonly onInspectSource?: (() => void) | undefined;
}): JSX.Element {
  const facts = fragmentRowFacts(row, part);
  const testId = single
    ? "assembly-gibson-fragment-block"
    : `assembly-gibson-fragment-block-${String(index)}`;
  return (
    <li key={row?.rowKey ?? String(index)} className="assembly-prepared__row" data-testid={testId}>
      <span className="assembly-prepared__facts">
        <FragmentPreparedFacts index={index} single={single} row={row} facts={facts} />
      </span>
      <GibsonFragmentSourceRoute
        row={row}
        single={single}
        index={index}
        onInspectSource={onInspectSource}
      />
    </li>
  );
}

export function GibsonOverlapCallouts({
  callouts,
}: {
  readonly callouts: readonly GibsonJunctionCallout[];
}): JSX.Element {
  if (callouts.length === 0) {
    return (
      <details className="assembly-gibson-overlaps" data-testid="assembly-gibson-overlaps">
        <summary>Designed overlaps</summary>
        <p className="modal__hint" data-testid="assembly-gibson-overlaps-missing">
          No overlap callout yet: choose overlapping PCR primers to design the two homology arms, or
          set the row to Use directly as the Fragment.
        </p>
      </details>
    );
  }
  return (
    // CU11 revised: the designed overlap is already stated by the lower-left
    // junction summary once the product exists, so the configuration column
    // keeps it as secondary detail instead of repeating the same length and Tm
    // as permanent prose. The callouts, their test IDs and their facts remain.
    <details className="assembly-gibson-overlaps" data-testid="assembly-gibson-overlaps">
      <summary>Designed overlaps</summary>
      <p className="modal__hint">
        {callouts.map((callout, index) => (
          <span
            key={`${callout.partName}:${callout.side}`}
            data-testid={`assembly-gibson-overlap-${String(index)}`}
          >
            {index === 0 ? "" : " · "}
            {gibsonOverlapCalloutText(callout)}
          </span>
        ))}
      </p>
    </details>
  );
}

/** The Gibson/NEBuilder product summary: parts, callouts and amplified regions. */
export function GibsonProductSummary({
  primerNotice,
  onChoosePrimers,
  vectorFree,
  vectorPlan,
  rows,
  planned,
  callouts,
  onInspectVector,
  onInspectFragment,
}: {
  readonly primerNotice: NamedError | null;
  readonly onChoosePrimers: () => void;
  /** True for the `assemble` entry: the fragments join with no vector at all. */
  readonly vectorFree: boolean;
  readonly vectorPlan: PartPlanOutcome;
  readonly rows: readonly FragmentRow[];
  readonly planned: readonly PlannedRow[];
  readonly callouts: readonly GibsonJunctionCallout[];
  /** In-wizard source routes, supplied only for the exact resolved occurrence. */
  readonly onInspectVector?: (() => void) | undefined;
  readonly onInspectFragment?: ((rowKey: string) => void) | undefined;
}): JSX.Element {
  return (
    <div
      className="assembly-wizard__group assembly-gibson-product-summary"
      data-testid="assembly-gibson-product-summary"
    >
      <div className="modal__row">
        <button
          type="button"
          className="link-button"
          disabled={primerNotice !== null}
          title={`${primerNoticeTitle(primerNotice)}. ${
            vectorFree
              ? "Designs one overlapping pair and its amplicon per fragment; the fragments join directly in the declared order."
              : "Designs all required vector and template PCR pairs and their amplicons in one step. Source documents and fragments are unchanged."
          }`}
          onClick={onChoosePrimers}
          data-testid="assembly-gibson-choose-primers"
          data-remedy-focus="primer-design:fragment"
        >
          Choose Overlapping PCR Primers…
        </button>
      </div>
      {primerNotice !== null && (
        <WizardNotice
          kind="notice"
          testId="assembly-gibson-primer-notice"
          codeTestId="assembly-gibson-primer-notice-code"
          code={primerNotice.code}
        >
          {primerNotice.message}
        </WizardNotice>
      )}
      <h4 className="assembly-gibson-parts__title" data-testid="assembly-gibson-parts-title">
        Prepared DNA
      </h4>
      <ul className="assembly-limits__list" data-testid="assembly-gibson-part-lengths">
        <li
          className="assembly-prepared__row"
          data-testid="assembly-gibson-vector-block"
          data-row-key={vectorFree ? undefined : "vector"}
        >
          <span className="assembly-prepared__facts">
            {vectorFree ? (
              "No vector: the fragments assemble directly into the product."
            ) : (
              <>
                Linearized Vector:{" "}
                {vectorPlan.ok
                  ? `${vectorPlan.part.name}, ${vectorPlan.part.length.toLocaleString("en-US")} bp, ${vectorPlan.part.topology}`
                  : "unavailable"}
              </>
            )}
          </span>
          {!vectorFree && onInspectVector !== undefined ? (
            <button
              type="button"
              className="link-button"
              aria-label={`Inspect vector source: ${
                vectorPlan.ok ? vectorPlan.part.name : "vector"
              }`}
              onClick={onInspectVector}
              data-testid="assembly-gibson-inspect-vector"
              data-row-key="vector"
            >
              Inspect vector source
            </button>
          ) : null}
        </li>
        {rows.length === 0 ? (
          <li className="assembly-prepared__row" data-testid="assembly-gibson-fragment-block">
            <span className="assembly-prepared__facts">Fragment: no insert row</span>
          </li>
        ) : (
          planned.map((entry, index) => (
            <GibsonFragmentBlock
              key={entry.row.rowKey}
              index={index}
              single={rows.length === 1}
              row={rows[index]}
              part={entry.plan.part}
              onInspectSource={
                onInspectFragment === undefined
                  ? undefined
                  : () => {
                      onInspectFragment(entry.row.rowKey);
                    }
              }
            />
          ))
        )}
      </ul>
      <GibsonOverlapCallouts callouts={callouts} />
      <GibsonPrimerStatus rows={rows} />
    </div>
  );
}

/** The insert pair and its amplicon, or the sentence that the row has none. */
function GibsonPrimerStatus({ rows }: { readonly rows: readonly FragmentRow[] }): JSX.Element {
  return (
    // CU11: per-row primer status is inspection detail, not a primary fact;
    // the designed pair is already editable on the Fragments step. Keep the
    // exact rows behind Details so the configuration column does not carry a
    // second permanent prose block.
    <details className="assembly-gibson-primers" data-testid="assembly-gibson-primer-status">
      <summary>Primer and amplicon status</summary>
      {rows.length === 0 ? (
        <p className="modal__hint">No insert row, so no insert primer pair is designed.</p>
      ) : (
        <ul className="assembly-limits__list">
          {rows.map((row, index) => (
            <li key={row.rowKey} data-testid={`assembly-gibson-primer-line-${String(index)}`}>
              {insertPrimerStatus(row)}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** One row's primer/amplicon sentence, from the row's own design. */
function insertPrimerStatus(row: FragmentRow): string {
  if (row.sourceMode !== "template") return `${row.name}: used directly, no primer pair`;
  if (row.design?.amplicon == null) return `${row.name}: PCR pair not designed yet`;
  return `${row.name}: ${primerSummaryText(row.design)}`;
}

export function primerNoticeTitle(primerNotice: NamedError | null): string {
  return primerNotice === null
    ? "Design the required PCR primers and amplicons"
    : `${primerNotice.code}: ${primerNotice.message}`;
}
