/**
 * The shared readiness and preparation panels.
 *
 * They render the frozen `AssemblyReadiness` contract and the resolved
 * preparation exactly as supplied; no component here derives `requiresPcr`,
 * an amplicon or an overlap from a control. The orchestrator produces the
 * value once, and the panels are the compact lower-right status and the Vector
 * tab's preparation summary.
 */
import type { JSX, ReactNode } from "react";

import type { RemedyTarget } from "../../assembly-contracts";
import { type AssemblyReadiness, type ReadinessReason } from "../../assembly-readiness";
import type { PartPlanOutcome } from "../../assembly-wizard-model";
import type { WizardTab } from "../../wizard-steps";
import { grouped } from "../wizard/grouped-number";
import {
  ampliconIdentityText,
  preparationFacts,
  primerPairText,
  readinessNextAction,
  readinessTitle,
  type ProductReadinessSummary,
} from "../wizard/gibson-readiness-model";

interface GibsonPreparationPanelProps {
  readonly plan: PartPlanOutcome;
  readonly readiness?: AssemblyReadiness | undefined;
  readonly sourceName: string | null;
  readonly sourceLength: number | null;
  readonly sourceTopology: "linear" | "circular" | null;
  readonly testId?: string;
}

/**
 * The Vector tab's preparation summary: source, preparation, removed region,
 * retained backbone, the inverse-PCR requirement and the amplicon status.
 */
export function GibsonPreparationPanel({
  plan,
  readiness,
  sourceName,
  sourceLength,
  sourceTopology,
  testId = "assembly-vector-preparation",
}: GibsonPreparationPanelProps): JSX.Element {
  const rows = preparationFacts({ plan, readiness, sourceName, sourceLength, sourceTopology });
  return (
    <section className="gibson-preparation" aria-label="Vector preparation" data-testid={testId}>
      <h3 className="gibson-preparation__title">Vector preparation</h3>
      <dl className="gibson-preparation__facts">
        {rows.map((row) => (
          <div className="gibson-preparation__fact" key={row.key}>
            <dt>{row.label}</dt>
            <dd data-testid={`${testId}-${row.key}`}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/**
 * One action the pinned status cell can offer to clear its own block.
 *
 * The host supplies the handler and its in-flight state; the panel only decides
 * whether the action belongs to the reason it is showing, so a reason without a
 * host action stays a sentence and the design call is never duplicated.
 */
export interface ReadinessAction {
  /** Reuse the step's existing focus anchor when its control moves here. */
  readonly focusAnchor?: {
    readonly hook: string;
    readonly controlId: string;
    readonly groupId: string;
  };
  /** The reason code this action clears; it is offered only for that code. */
  readonly code: string;
  readonly label: string;
  /** True while the action's own work is in flight. */
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
}

/**
 * The remedy projection lives in the pure readiness contract so a model module
 * can consume it without importing this component. These re-exports keep the
 * component's public surface unchanged for its existing callers and tests.
 */
export {
  remedyLabelFor,
  remedyTargetFor,
  remedyTargetHook,
  type ReadinessRemedyHook,
} from "../../assembly-readiness";
import { remedyLabelFor, remedyTargetHook } from "../../assembly-readiness";

/**
 * The distinct Product states the contract names. This classifies the reason
 * code the orchestrator already produced; it never derives a new reason or a
 * new biological fact from a control.
 */
export type ReadinessState =
  | "missing-source"
  | "preparation-needed"
  | "primers-required"
  | "calculating"
  | "changed-stale"
  | "unsupported"
  | "no-candidate"
  | "multiple-candidates"
  | "ready"
  | "blocked";

export function readinessStateOf(readiness: AssemblyReadiness): ReadinessState {
  if (readiness.phase === "ready") return "ready";
  if (readiness.phase === "calculating") return "calculating";
  const code = readiness.reason.code;
  if (/source-missing|empty-fragment|no-selection|empty-region/u.test(code))
    return "missing-source";
  if (/preparation|vector-pcr-identity/u.test(code)) return "preparation-needed";
  if (/primers-required/u.test(code)) return "primers-required";
  if (/stale/u.test(code)) return "changed-stale";
  if (/unsupported/u.test(code)) return "unsupported";
  if (/no-pair|no-join|no-candidate|incompatible/u.test(code)) return "no-candidate";
  if (/choice-required|multiple/u.test(code)) return "multiple-candidates";
  return "blocked";
}

const READINESS_STATE_LABELS: Readonly<Record<ReadinessState, string>> = {
  "missing-source": "Missing source",
  "preparation-needed": "Preparation needed",
  "primers-required": "PCR primers required",
  calculating: "Checking assembly",
  "changed-stale": "Design changed, update primers",
  unsupported: "Unsupported preparation",
  "no-candidate": "No compatible join under this policy",
  "multiple-candidates": "Select one product",
  ready: "Ready",
  blocked: "Blocked",
};

interface GibsonReadinessPanelProps {
  readonly children?: ReactNode;
  readonly readiness?: AssemblyReadiness | undefined;
  /** Prefix for `-phase`, `-code`, `-next` and the preparation rows. */
  readonly testId: string;
  /** The step whose pinned cell renders it; its own tab is never named twice. */
  readonly currentTab?: WizardTab | undefined;
  /** An optional one-click remedy the owning step wires for a known code. */
  readonly action?: ReadinessAction | undefined;
  /**
   * The contract target the panel's one imperative control focuses. Pass it
   * with `onTarget`; without both, the panel keeps its shipped behavior.
   */
  readonly target?: RemedyTarget | null | undefined;
  readonly onTarget?: ((target: RemedyTarget) => void) | undefined;
  /**
   * Ready Product's opt-in compact presentation: the same headline and facts,
   * with the preparation rows and overlap details behind one native Details
   * disclosure. Non-ready states and the default panel are unchanged.
   */
  readonly compactReady?: boolean | undefined;
  /** The ready product's published length, topology and join compatibility. */
  readonly productSummary?: ProductReadinessSummary | null | undefined;
}

/** Keep tab facts accessible even when no readiness phase is supplied. */
export function GibsonReadinessPanel(props: GibsonReadinessPanelProps): JSX.Element | null {
  if (props.readiness !== undefined)
    return <ReadinessStatus {...props} readiness={props.readiness} />;
  return props.children == null ? null : (
    <details>
      <summary>Details</summary>
      {props.children}
    </details>
  );
}

// eslint-disable-next-line complexity -- one status panel renders phase, ready product summary, remedy and diagnostic variants
function ReadinessStatus({
  children,
  readiness,
  testId,
  currentTab,
  action,
  target = null,
  onTarget,
  compactReady = false,
  productSummary = null,
}: GibsonReadinessPanelProps & { readonly readiness: AssemblyReadiness }): JSX.Element {
  const reason = readiness.phase === "ready" ? null : readiness.reason;
  const hasControl = hasReadinessControl(reason, action, target, onTarget);
  const state = readinessStateOf(readiness);
  const compact = isCompactReady(readiness, compactReady);
  const summary = readiness.phase === "ready" ? productSummary : null;
  // CU11: the headline already names Ready/Blocked exactly; repeating the same
  // word as "State:" was the duplicate status the review flagged. Keep the line
  // only when the classified state adds a distinct label (e.g. "PCR primers
  // required", "Select one product").
  const stateLabel = READINESS_STATE_LABELS[state];
  const showState = stateLabel !== readinessTitle(readiness.phase);
  return (
    <section
      className={compact ? "gibson-readiness gibson-readiness--compact-ready" : "gibson-readiness"}
      data-phase={readiness.phase}
      data-state={state}
      aria-label="Assembly readiness"
      data-testid={testId}
      data-gx-status=""
    >
      <p
        className="gibson-readiness__headline"
        role="status"
        aria-live="polite"
        data-testid={`${testId}-phase`}
      >
        <strong>{readinessTitle(readiness.phase)}</strong>
        {summary === null ? readinessHeadlineSuffix(reason) : null}
      </p>
      {summary === null ? null : (
        <p className="gibson-readiness__product" role="status" data-testid={`${testId}-summary`}>
          <strong data-testid={`${testId}-length`}>
            {summary.length.toLocaleString("en-US")} bp
          </strong>
          <span data-testid={`${testId}-junctions`}>{summary.compatibility}</span>
        </p>
      )}
      {hasControl && (
        <ReadinessRemedyControl
          reason={reason}
          action={action}
          target={target}
          {...(onTarget === undefined ? {} : { onTarget })}
          testId={testId}
        />
      )}
      {!hasControl && (
        <ReadinessNext reason={reason} currentTab={currentTab} hasControl={false} testId={testId} />
      )}
      <details className="gibson-readiness__diagnostic" data-testid={`${testId}-diagnostic`}>
        <summary>Details</summary>
        {showState && (
          <p className="gibson-readiness__state" data-testid={`${testId}-state`}>
            State: {stateLabel}
          </p>
        )}
        <ReadinessCode reason={reason} testId={testId} />
        {hasControl && (
          <ReadinessNext reason={reason} currentTab={currentTab} hasControl testId={testId} />
        )}
        <ReadinessPreparation readiness={readiness} testId={testId} />
        {children}
      </details>
    </section>
  );
}

function isCompactReady(readiness: AssemblyReadiness, compactReady: boolean): boolean {
  return compactReady && readiness.phase === "ready";
}

/** The status headline's one sentence, separate so the panel stays flat. */
function readinessHeadlineSuffix(reason: ReadinessReason | null): string {
  return reason === null ? " · the plan passed its checks" : ` · ${reason.message}`;
}

/**
 * True when exactly one remedy control will render.
 *
 * A host action for the exact code wins; otherwise a contract target needs both
 * the target and its handler. Without either, the panel keeps the pre-GP3
 * sentence and publishes no control.
 */
function hasReadinessControl(
  reason: ReadinessReason | null,
  action: ReadinessAction | undefined,
  target: RemedyTarget | null,
  onTarget: ((target: RemedyTarget) => void) | undefined,
): boolean {
  if (reason === null) return false;
  if (action !== undefined && action.code === reason.code) return true;
  return target !== null && onTarget !== undefined && remedyTargetHook(target) !== null;
}

function ReadinessCode({
  reason,
  testId,
}: {
  readonly reason: ReadinessReason | null;
  readonly testId: string;
}): JSX.Element | null {
  if (reason === null) return null;
  return (
    <p className="gibson-readiness__code" data-testid={`${testId}-code`}>
      <code className="assembly-code" data-testid="assembly-assemble-reason-code">
        {reason.code}
      </code>
    </p>
  );
}

function ReadinessNext({
  reason,
  currentTab,
  hasControl,
  testId,
}: {
  readonly reason: ReadinessReason | null;
  readonly currentTab: WizardTab | undefined;
  readonly hasControl: boolean;
  readonly testId: string;
}): JSX.Element | null {
  if (reason === null) return null;
  return (
    <p className="gibson-readiness__next" data-testid={`${testId}-next`}>
      {hasControl ? reason.nextAction : readinessNextAction(reason, currentTab)}
    </p>
  );
}

function HostRemedy({
  action,
  target,
  testId,
}: {
  readonly action: ReadinessAction;
  readonly target: RemedyTarget | null;
  readonly testId: string;
}): JSX.Element {
  return (
    <p className="gibson-readiness__action" data-testid={action.focusAnchor?.groupId}>
      <button
        type="button"
        className="link-button"
        data-testid={action.focusAnchor?.controlId ?? `${testId}-action`}
        data-remedy-focus={action.focusAnchor?.hook}
        data-remedy-target={remedyTargetHook(target) ?? "action"}
        disabled={action.disabled || action.busy}
        onClick={action.onSelect}
      >
        {action.busy ? "Designing…" : action.label}
      </button>
    </p>
  );
}

/**
 * The one imperative control a blocked status offers.
 *
 * A host-wired action for the exact code wins, so the pinned vector design
 * button keeps its handler. Otherwise a contract `target` plus its `onTarget`
 * renders one focus control. With neither, the panel stays a sentence exactly
 * as before GP3.
 */
function ReadinessRemedyControl({
  reason,
  action,
  target,
  onTarget,
  testId,
}: {
  readonly reason: ReadinessReason | null;
  readonly action?: ReadinessAction | undefined;
  readonly target: RemedyTarget | null;
  readonly onTarget?: ((target: RemedyTarget) => void) | undefined;
  readonly testId: string;
}): JSX.Element | null {
  if (reason === null) return null;
  if (action !== undefined && action.code === reason.code) {
    return <HostRemedy action={action} target={target} testId={testId} />;
  }
  if (target === null || onTarget === undefined) return null;
  const hook = remedyTargetHook(target);
  if (hook === null) return null;
  return (
    <p className="gibson-readiness__action">
      <button
        type="button"
        className="link-button"
        data-testid={`${testId}-action`}
        data-remedy-target={hook}
        onClick={() => {
          onTarget(target);
        }}
      >
        {remedyLabelFor(reason, target)}
      </button>
    </p>
  );
}

/** The preparation facts small enough for the compact status cell. */
function ReadinessPreparation({
  readiness,
  testId,
}: {
  readonly readiness: AssemblyReadiness;
  readonly testId: string;
}): JSX.Element {
  const preparation = readiness.preparation;
  const retained =
    preparation.retainedLength === null
      ? "Not resolved"
      : `${grouped(preparation.retainedLength)} bp`;
  return (
    <>
      <dl className="gibson-readiness__facts">
        <div className="gibson-readiness__fact">
          <dt>Retained</dt>
          <dd data-testid={`${testId}-retained`}>{retained}</dd>
        </div>
        {preparation.requiresPcr && (
          <div className="gibson-readiness__fact">
            <dt>Vector amplicon</dt>
            <dd data-testid={`${testId}-amplicon`}>
              {ampliconIdentityText(preparation.ampliconIdentity)}
            </dd>
          </div>
        )}
        <div className="gibson-readiness__fact">
          <dt>Vector primers</dt>
          <dd data-testid={`${testId}-primers`}>{primerPairText(preparation.primerDesign)}</dd>
        </div>
      </dl>
      {preparation.overlaps.length > 0 && (
        <ul className="gibson-readiness__overlaps" data-testid={`${testId}-overlaps`}>
          {preparation.overlaps.map((overlap) => (
            <li
              key={overlap.name}
              data-valid={overlap.valid}
              data-testid={`${testId}-overlap-${overlap.name}`}
            >
              {overlap.name}: {overlap.valid ? "valid" : "invalid"} · {overlap.detail}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
