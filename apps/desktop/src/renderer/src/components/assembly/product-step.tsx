/**
 * The Product tab: the unranked product list, the chosen product's detail, the
 * run status, and the outcome sections.
 *
 * The tab shows exactly one status indicator, the orchestrator's
 * `AssemblyReadiness` in the lower-right cell. The science outcome is reported
 * as its own refusals and warnings, never as a second green `Ready`: the science
 * can succeed while annotation mapping refuses, and two statuses disagreeing is
 * worse than none.
 *
 * The container owns the run and create calls; this file renders their state.
 */

import { type JSX } from "react";
import type { AssemblyReadiness } from "../../assembly-readiness";
import type { RemedyTarget } from "../../assembly-contracts";
import { goldenGateJunctionReadouts, type AssemblyOutcome } from "../../assembly-model";
import { WizardNotice } from "../wizard/WizardNotice";
import { WizardQuadrant } from "../wizard/WizardQuadrants";
import { GibsonReadinessPanel, readinessStateOf, type ReadinessAction } from "./gibson-readiness";
import { productReadinessSummary } from "../wizard/gibson-readiness-model";
import { productTopologySummary as productTopologyFacts } from "./assembly-derivations";
import {
  type NamedError,
  type FragmentRow,
  compositionText,
  type AssemblySuccess,
} from "../assembly/assembly-helpers";

/** Residues shown for the selected product; the new document holds them all. */
export const PREVIEW_BASES = 120;

/**
 * The selected product's actual topology as one short line.
 *
 * The count comes from the science's verified terminal joins (the closing join
 * included on a circle). This only words a fact the product already carries;
 * it never chooses or changes topology.
 */
function productTopologySummary(product: AssemblySuccess["products"][number]): string {
  const facts = productTopologyFacts(product);
  return facts.topology === "circular"
    ? `Circular · ${String(facts.joins)} verified join${facts.joins === 1 ? "" : "s"}`
    : `Linear · ${String(facts.freeEnds)} free ends`;
}

export function ProductIdleHint({
  isGoldenGate,
  rows,
  enzyme,
}: {
  readonly isGoldenGate: boolean;
  readonly rows: readonly FragmentRow[];
  readonly enzyme: string;
}): JSX.Element {
  return (
    <p className="modal__hint" data-testid="assembly-product-idle">
      {isGoldenGate
        ? `The product appears here as soon as the plan is complete: the vector plus ${String(
            rows.length,
          )} insert row${rows.length === 1 ? "" : "s"} in the Fragments tab order, digested at the ${enzyme} sites and ligated into one circle.`
        : `The products appear here as soon as the plan is complete: the vector plus the fragment rows in their listed order, with the join order and orientations searched by the operation itself.`}
    </p>
  );
}

export function ProductsTable({
  outcome,
  selectedIndex,
  label,
  operationName,
  onChoose,
}: {
  readonly outcome: AssemblySuccess;
  readonly selectedIndex: number | null;
  readonly label: string;
  readonly operationName: string;
  readonly onChoose: (index: number) => void;
}): JSX.Element {
  const returned = outcome.returnedProductCount ?? outcome.products.length;
  const multiple = outcome.products.length > 1;
  const heading = (
    <div className="assembly-products__heading">
      <h3 data-testid="assembly-products-heading">Products</h3>
      {/* The one visible candidate statement is ProductChoiceRequired while a
          choice is needed; the summary stays for assistive technology and the
          stable test id without repeating the same prose on screen. */}
      <p
        className="visually-hidden"
        data-testid="assembly-products-summary"
        {...(multiple ? { "aria-hidden": true } : {})}
      >
        {outcome.products.length === 1
          ? `${label} offered 1 product, selected by default.`
          : `${label} offered ${String(
              outcome.products.length,
            )} products in the operation's presentation order, not a ranking. Choose exactly one to create it.`}
      </p>
    </div>
  );
  const table = (
    <table className="assembly-products-table">
      <caption className={multiple ? undefined : "visually-hidden"}>
        Products of the {operationName} operation, each with its length, topology and composition
      </caption>
      <thead>
        <tr>
          {multiple && (
            <>
              <th scope="col">Choose</th>
              <th scope="col">Product</th>
            </>
          )}
          <th scope="col">Length</th>
          <th scope="col">Topology</th>
          <th scope="col">Composition</th>
        </tr>
      </thead>
      <tbody>
        {outcome.products.map((product, index) => (
          <tr
            key={`${product.residues}-${String(index)}`}
            data-testid={`assembly-product-row-${String(index)}`}
            data-selected={selectedIndex === index}
          >
            {multiple && (
              <td>
                <input
                  type="radio"
                  name="assembly-product"
                  checked={selectedIndex === index}
                  aria-label={`Choose product ${String(index + 1)}: ${String(
                    product.length,
                  )} bp ${product.topology}`}
                  onChange={() => {
                    onChoose(index);
                  }}
                  data-testid={`assembly-product-select-${String(index)}`}
                />
              </td>
            )}
            {multiple && <td>{index + 1}</td>}
            <td data-testid={`assembly-product-length-${String(index)}`}>
              {product.length.toLocaleString("en-US")} bp
            </td>
            <td data-testid={`assembly-product-topology-${String(index)}`}>{product.topology}</td>
            <td
              className="assembly-composition"
              data-testid={`assembly-product-composition-${String(index)}`}
            >
              {compositionText(product.composition)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  // The product-list remedy has no occurrence; the container is focused
  // programmatically, so it carries the same `-1` tab stop as the other
  // container anchors.
  return (
    <div
      className="assembly-products"
      data-testid="assembly-products"
      data-remedy-focus="product-list"
      tabIndex={-1}
    >
      {heading}
      <ProductsFilteredNotice returned={returned} shown={outcome.products.length} />
      <ProductChoiceRequired count={outcome.products.length} selectedIndex={selectedIndex} />
      {table}
    </div>
  );
}

function ProductsFilteredNotice({
  returned,
  shown,
}: {
  readonly returned: number;
  readonly shown: number;
}): JSX.Element {
  if (returned <= shown) return <></>;
  return (
    <p className="modal__hint" data-testid="assembly-products-filtered" role="status">
      The operation returned {returned} candidate
      {returned === 1 ? "" : "s"}; {shown} match
      {shown === 1 ? "es" : ""} the declared parts and can be annotated. The rest cannot be
      expressed by the rows this plan declares.
    </p>
  );
}

function ProductChoiceRequired({
  count,
  selectedIndex,
}: {
  readonly count: number;
  readonly selectedIndex: number | null;
}): JSX.Element {
  if (count <= 1 || selectedIndex !== null) return <></>;
  return (
    <p className="modal__hint" role="status" data-testid="assembly-product-choice-required">
      {count} products are valid and the operation does not rank them. Choose exactly one before
      assembling; nothing is selected by default.
    </p>
  );
}

/** The chosen candidate: its sequence, junctions and new-document note. */
export function SelectedProductPanel({
  product,
  isGoldenGate,
  isTerminalHomology,
  historyNodeName,
  createError,
}: {
  readonly product: AssemblySuccess["products"][number];
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly historyNodeName: string;
  readonly createError: string | null;
}): JSX.Element {
  const truncated = product.residues.length > PREVIEW_BASES;
  return (
    <div className="assembly-product" data-testid="assembly-product">
      <div className="assembly-product__summary">
        <h3 data-testid="assembly-product-heading">Selected product</h3>
        {/* The candidate row and map caption already state length, topology and
            join count; keep the exact selected facts available to assistive
            technology without repeating them visually. */}
        <div className="visually-hidden">
          <p className="assembly-product__length" data-testid="assembly-product-length">
            {product.length.toLocaleString("en-US")} bp · {product.topology}
          </p>
          <p className="modal__hint" data-testid="assembly-product-topology-summary">
            {productTopologySummary(product)}
          </p>
        </div>
      </div>
      {/* CU11 revised: the chosen product's composition is stated once, in the
          product list's own Composition column. Repeating it here pushed the
          creation context out of the lower-right cell without adding a fact. */}
      {product.junctions.length > 0 && (
        <p className="modal__hint" data-testid="assembly-product-junctions">
          Junctions:{" "}
          {goldenGateJunctionReadouts(product.junctions, product.composition)
            .map(
              (junction) =>
                `+${String(junction.position)} ${junction.overhang} (${junction.leftName} to ${junction.rightName})`,
            )
            .join(", ")}
        </p>
      )}
      {/* CU11 revised: the selected-product sequence preview duplicates the
          Product Sequence workspace and pushed creation context out of the
          lower-right cell. Keep the exact preview and truncation fact behind
          one native disclosure; the full sequence stays in the Sequence tab. */}
      <details
        className="assembly-product__sequence-detail"
        data-testid="assembly-product-sequence-detail"
      >
        <summary>
          <span>Sequence preview</span>
          {truncated && (
            <span className="modal__hint" data-testid="assembly-product-truncated">
              {" "}
              Showing the first {String(PREVIEW_BASES)} of {product.length.toLocaleString("en-US")}{" "}
              bases. The new document holds the whole product.
            </span>
          )}
        </summary>
        <code className="assembly-product__sequence" data-testid="assembly-product-sequence">
          {product.residues.slice(0, PREVIEW_BASES)}
        </code>
      </details>
      <details className="assembly-new-document" data-testid="assembly-new-document">
        <summary>New document</summary>
        <p className="modal__hint" data-testid="assembly-new-document-detail">
          {newDocumentText(isGoldenGate, isTerminalHomology, historyNodeName)} Its topology is the
          operation&apos;s answer, not a choice here
          {isTerminalHomology
            ? "."
            : ", and no features are remapped onto the product in this slice."}
        </p>
      </details>
      {createError !== null && (
        <WizardNotice kind="alert" testId="assembly-create-error">
          {createError}
        </WizardNotice>
      )}
    </div>
  );
}

/** Why the junction panel has nothing to show, per flow. */
export function junctionEmptyReason(isTerminalHomology: boolean, isGoldenGate = false): string {
  if (isTerminalHomology) {
    return "A designed pair shows every fusion point here once its product is chosen: its product position, overlap length and Tm, the two sources, and the junction's own map and sequence.";
  }
  if (isGoldenGate) {
    return "A resolved Golden Gate product shows each cohesive junction here with its overhang ends, product window and Join evidence.";
  }
  return "Junction inspection is the terminal-homology flow in this slice; Golden Gate names its junctions in the product row.";
}

export function newDocumentText(
  isGoldenGate: boolean,
  isTerminalHomology: boolean,
  historyNodeName: string,
): string {
  if (isGoldenGate) {
    return "The product is created through the same create channel as File ▸ New DNA or RNA File…: one new document with one GOLDEN GATE ASSEMBLY History node recording the vector region and the ordered fragment parameters, and the vector and fragments keep their revision, residues and annotations.";
  }
  if (!isTerminalHomology) {
    return "The product is created through the same create channel as File ▸ New DNA or RNA File…: one new document, no History chain, and the vector and fragments keep their revision, residues and annotations.";
  }
  return `The product is created through the same create channel as File ▸ New DNA or RNA File…: one new document. A designed insert records two History nodes, the PCR amplification and the ${historyNodeName} that used it; a direct insert records one ${historyNodeName} node. Source features are remapped by the ligation rules, the designed pair's 3' annealing footprints are carried as primers, and the vector and fragments keep their revision, residues and annotations.`;
}

export function ProductRunStatus({
  outcome,
  planError,
  running,
  rows,
  label,
  readinessCode = null,
}: {
  readonly outcome: AssemblyOutcome | null;
  readonly planError: NamedError | null;
  readonly running: boolean;
  readonly rows: readonly FragmentRow[];
  readonly label: string;
  /** The readiness blocker code, when the panel already states the sentence. */
  readonly readinessCode?: string | null;
}): JSX.Element {
  return (
    <>
      {running && (
        <WizardNotice kind="notice" testId="assembly-busy">
          Running {label} over {rows.length + 1} part{rows.length === 0 ? "" : "s"}…
        </WizardNotice>
      )}
      <PlanDiagnostic planError={planError} readinessCode={readinessCode} />
      {outcome !== null &&
        !outcome.ok &&
        (readinessCode === outcome.code ? (
          <details className="gibson-readiness__diagnostic" data-testid="assembly-error">
            <summary>Diagnostic detail</summary>
            <code className="assembly-code" data-testid="assembly-error-code">
              {outcome.code}
            </code>
            <span className="modal__hint">{outcome.message}</span>
          </details>
        ) : (
          <p className="modal__error" role="alert" id="assembly-error" data-testid="assembly-error">
            <span className="assembly-code" data-testid="assembly-error-code">
              {outcome.code}
            </span>
            : {outcome.message}
          </p>
        ))}
      {outcome !== null && outcome.ok && outcome.warnings.length > 0 && (
        <ul className="assembly-warnings" data-testid="assembly-warnings">
          {outcome.warnings.map((warning, index) => (
            <li
              key={`${warning.code}-${String(index)}`}
              role="status"
              data-testid={`assembly-warning-${String(index)}`}
            >
              <span data-testid={`assembly-warning-code-${String(index)}`}>{warning.code}</span>:{" "}
              {warning.message}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * The plan refusal, or a secondary diagnostic when readiness already states it.
 *
 * The readiness panel is the one status; a plan notice with the same code
 * repeats its sentence, so it collapses to a diagnostic disclosure with the
 * same test ids instead of a second alert.
 */
function PlanDiagnostic({
  planError,
  readinessCode,
}: {
  readonly planError: NamedError | null;
  readonly readinessCode: string | null;
}): JSX.Element | null {
  if (planError === null) return null;
  if (readinessCode !== null && planError.code === readinessCode) {
    return (
      <details className="gibson-readiness__diagnostic" data-testid="assembly-refusal">
        <summary>Diagnostic detail</summary>
        <code className="assembly-code" data-testid="assembly-refusal-code">
          {planError.code}
        </code>
        <span className="modal__hint">{planError.message}</span>
      </details>
    );
  }
  return (
    <WizardNotice
      kind="alert"
      testId="assembly-refusal"
      codeTestId="assembly-refusal-code"
      codeClassName="assembly-code"
      code={planError.code}
    >
      {planError.message}
    </WizardNotice>
  );
}

function ProductOutcomeSections({
  candidatesInConfig,
  outcome,
  planError,
  running,
  rows,
  label,
  selectedIndex,
  selectedProduct,
  isGoldenGate,
  isTerminalHomology,
  historyNodeName,
  enzyme,
  operationName,
  createError,
  onChoose,
}: {
  readonly candidatesInConfig?: boolean | undefined;
  readonly outcome: AssemblyOutcome | null;
  readonly planError: NamedError | null;
  readonly running: boolean;
  readonly rows: readonly FragmentRow[];
  readonly label: string;
  readonly selectedIndex: number | null;
  readonly selectedProduct: AssemblySuccess["products"][number] | null;
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly historyNodeName: string;
  readonly enzyme: string;
  readonly operationName: string;
  readonly createError: string | null;
  readonly onChoose: (index: number) => void;
}): JSX.Element {
  return (
    <>
      {outcome === null && planError === null && !running && (
        <ProductIdleHint isGoldenGate={isGoldenGate} rows={rows} enzyme={enzyme} />
      )}
      {!candidatesInConfig && outcome !== null && outcome.ok && (
        <ProductsTable
          outcome={outcome}
          selectedIndex={selectedIndex}
          label={label}
          operationName={operationName}
          onChoose={onChoose}
        />
      )}
      {selectedProduct !== null && (
        <SelectedProductPanel
          product={selectedProduct}
          isGoldenGate={isGoldenGate}
          isTerminalHomology={isTerminalHomology}
          historyNodeName={historyNodeName}
          createError={createError}
        />
      )}
    </>
  );
}

function ProductReadiness({
  readiness,
  selectedProduct,
  readinessAction,
  readinessTarget,
  onReadinessTarget,
}: {
  readonly readiness: AssemblyReadiness | undefined;
  readonly selectedProduct: AssemblySuccess["products"][number] | null;
  readonly readinessAction: ReadinessAction | undefined;
  readonly readinessTarget: RemedyTarget | null;
  readonly onReadinessTarget: ((target: RemedyTarget) => void) | undefined;
}): JSX.Element {
  return (
    <div data-readiness-state={readiness === undefined ? undefined : readinessStateOf(readiness)}>
      <GibsonReadinessPanel
        readiness={readiness}
        currentTab="product"
        testId="assembly-readiness-product"
        compactReady={selectedProduct !== null}
        productSummary={productReadinessSummary(selectedProduct)}
        {...(readinessAction === undefined ? {} : { action: readinessAction })}
        {...(readinessTarget === null || onReadinessTarget === undefined
          ? {}
          : { target: readinessTarget, onTarget: onReadinessTarget })}
      />
    </div>
  );
}

export function ProductValidationQuadrant({
  candidatesInConfig,
  outcome,
  planError,
  running,
  rows,
  label,
  selectedIndex,
  selectedProduct,
  isGoldenGate,
  isTerminalHomology,
  historyNodeName,
  enzyme,
  operationName,
  createError,
  onChoose,
  readiness,
  readinessAction,
  readinessTarget,
  onReadinessTarget,
}: {
  readonly candidatesInConfig?: boolean;
  readonly outcome: AssemblyOutcome | null;
  readonly planError: NamedError | null;
  readonly running: boolean;
  readonly rows: readonly FragmentRow[];
  readonly label: string;
  readonly selectedIndex: number | null;
  readonly selectedProduct: AssemblySuccess["products"][number] | null;
  readonly isGoldenGate: boolean;
  readonly isTerminalHomology: boolean;
  readonly historyNodeName: string;
  readonly enzyme: string;
  readonly operationName: string;
  readonly createError: string | null;
  readonly onChoose: (index: number) => void;
  readonly readiness?: AssemblyReadiness | undefined;
  /**
   * The one Product remedy the coordinator wires. It is a prop so this panel
   * never decides readiness or starts work on its own.
   */
  readonly readinessAction?: ReadinessAction | undefined;
  /**
   * The coordinator's one target for the reason. The panel does not re-derive
   * it, so a tab-only reason cannot fall back to a product-list control that
   * does not exist.
   */
  readonly readinessTarget?: RemedyTarget | null | undefined;
  readonly onReadinessTarget?: ((target: RemedyTarget) => void) | undefined;
}): JSX.Element {
  const target = onReadinessTarget === undefined ? null : (readinessTarget ?? null);
  return (
    <WizardQuadrant
      quadrant="validation"
      modifier="readiness"
      testId="assembly-quad-product-validation"
    >
      <ProductReadiness
        readiness={readiness}
        selectedProduct={selectedProduct}
        readinessAction={readinessAction}
        readinessTarget={target}
        onReadinessTarget={onReadinessTarget}
      />
      <ProductRunStatus
        outcome={outcome}
        planError={planError}
        running={running}
        rows={rows}
        label={label}
        readinessCode={
          readiness !== undefined && readiness.phase !== "ready" ? readiness.reason.code : null
        }
      />
      <ProductOutcomeSections
        candidatesInConfig={candidatesInConfig}
        outcome={outcome}
        planError={planError}
        running={running}
        rows={rows}
        label={label}
        selectedIndex={selectedIndex}
        selectedProduct={selectedProduct}
        isGoldenGate={isGoldenGate}
        isTerminalHomology={isTerminalHomology}
        historyNodeName={historyNodeName}
        enzyme={enzyme}
        operationName={operationName}
        createError={createError}
        onChoose={onChoose}
      />
    </WizardQuadrant>
  );
}

/* ------------------------------------------------------------------------- *
 * Fragments step row
 *
 * One row editor, split so no function owns the whole row's branching.
 * ------------------------------------------------------------------------- */
