/**
 * The modal shell and step strip shared by the cloning wizards.
 *
 * It renders only structure: title, hint body, the ARIA tablist, the tab panel
 * and the footer slot. The caller keeps the mode copy, the step labels, the
 * active step and the focus trap; the shell moves selection and focus together
 * for the arrow keys, as the ARIA tabs pattern expects.
 *
 * The step strip is optional: a caller whose shell shows a single view omits
 * `steps`, `activeStep` and `onStepSelect` (the prop union forbids them
 * without `steps`) and gets no empty tablist, no orphan `role="tabpanel"` and
 * no label pointing at a tab that does not exist: the panel is then a neutral
 * container. The common geometry (centered tabs, the ~70/30 main grid) is
 * scoped in `wizard-shell.css`, never in the caller.
 */
import {
  useRef,
  useSyncExternalStore,
  type JSX,
  type KeyboardEvent,
  type MutableRefObject,
  type RefObject,
} from "react";

import "./wizard-shell.css";
import "./wizard-shell-reference.css";
import { nextStepIndex } from "./wizard-a11y-model";
import { CompactWorkspaceReveal } from "./compact-workspace-reveal";
import { WizardShellFooterContext } from "./WizardQuadrants";

/**
 * One step of the optional strip. Internal: the shell infers the step shape
 * from its own generic, and structural callers describe steps literally, so
 * the interface is not part of the module's public surface.
 */
interface WizardStep {
  readonly id: string;
  readonly label: string;
}

/** Chrome, copy and slots shared by both shell shapes. */
interface WizardShellCommon {
  /** Visible dialog title, e.g. `ASSEMBLY_MODES[mode].label`. */
  readonly title: string;
  readonly titleId?: string;
  /** GX readiness state for structural UI acceptance; no biology. */
  readonly gxState?: string | undefined;
  readonly dialogTestId?: string;
  readonly hintTestId?: string;
  readonly dialogRef: RefObject<HTMLElement>;
  /** Extra shell class, e.g. the assembly dialog's four-quadrant width. */
  readonly className?: string;
  /**
   * Opt in to the lower-right creation layout for the three-step reference
   * workspaces. Defaults to false so other callers keep the external footer.
   */
  readonly lowerRightCreation?: boolean;
  /** A stacked dialog owns the screen; this one keeps state and hides. */
  readonly suspended?: boolean;
  readonly onClose: () => void;
  /** The "How this step works" body; the mode copy stays with the caller. */
  readonly hint: JSX.Element;
  /**
   * The mode's model and named limits. They belong beside the copy, inside the
   * same disclosure, so the step itself stays about the plan.
   */
  readonly technical?: JSX.Element;
  /** Prefix for `-tab-<id>` and the panel id; defaults to `assembly`. */
  readonly testIdPrefix?: string;
  /** The active step's quadrants. */
  readonly children: JSX.Element;
  readonly footer: JSX.Element;
}

/**
 * The step-strip shape: `activeStep` and the navigation callback only exist
 * with `steps`, so a caller cannot supply an active step or a handler for a
 * strip the shell does not render.
 */
interface WizardShellTabbedProps<Step extends WizardStep> {
  readonly steps: readonly Step[];
  readonly activeStep: Step["id"];
  readonly onStepSelect: (id: Step["id"]) => void;
  readonly stepsLabel?: string;
}

/** The single-view shape: no step props, no dangling step state. */
interface WizardShellPlainProps {
  readonly steps?: undefined;
  readonly activeStep?: undefined;
  readonly onStepSelect?: undefined;
  readonly stepsLabel?: string;
}

/** Internal: callers build the props object literally; the component infers it. */
type WizardShellProps<Step extends WizardStep> = WizardShellCommon &
  (WizardShellTabbedProps<Step> | WizardShellPlainProps);

export function WizardShell<Step extends WizardStep>({
  title,
  titleId = "assembly-dialog-title",
  dialogTestId = "assembly-dialog",
  hintTestId = "assembly-operation",
  dialogRef,
  gxState,
  className,
  lowerRightCreation,
  suspended = false,
  onClose,
  hint,
  technical,
  steps,
  activeStep,
  onStepSelect,
  stepsLabel = "Assembly steps",
  testIdPrefix = "assembly",
  children,
  footer,
}: WizardShellProps<Step>): JSX.Element {
  const stepRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const stepList = steps ?? [];

  /**
   * Move the tablist's selection and focus together, as the ARIA tabs pattern
   * expects: one tab is in the tab order and the arrow keys move within the
   * strip instead of adding every step to the dialog's Tab sequence.
   */
  const selectStep = (index: number): void => {
    const step = stepList[index];
    if (step === undefined) return;
    onStepSelect?.(step.id);
    stepRefs.current[index]?.focus();
  };

  /** The strip's arrow/Home/End keys: one rule, then selection and focus move. */
  const handleStepKey = (index: number, event: KeyboardEvent<HTMLButtonElement>): void => {
    const next = nextStepIndex(event.key, index, stepList.length);
    if (next === null) return;
    event.preventDefault();
    selectStep(next);
  };

  const panelId = `${testIdPrefix}-panel`;
  /* Without a tab strip there is no tab to label the panel by; pointing at a
   * missing id would be a dangling reference instead of the ARIA contract. A
   * lookup, not a second condition: React omits `aria-labelledby` when the id
   * is undefined. */
  const activeTab = stepList.find((step) => step.id === activeStep);
  const activeTabId =
    activeTab === undefined ? undefined : `${testIdPrefix}-tab-${String(activeTab.id)}`;

  /* Lower-right creation is an explicit opt-in for the approved three-step
   * reference workspaces. Callers that omit the prop, and any shell without a
   * three-tab strip, keep the external footer. */
  const { referenceShell, compact, cellFooter, headerClose } = useCreationLayout(
    lowerRightCreation,
    stepList.length,
    footer,
    onClose,
  );
  const compactReveal = compactWorkspaceReveal({
    compact,
    className,
    stepCount: stepList.length,
    activeStep: activeStep === undefined ? undefined : String(activeStep),
    testIdPrefix,
  });
  const panel = (
    <WizardPanel
      panelId={panelId}
      tabbed={stepList.length > 0}
      labelledBy={activeTabId}
      activeStep={activeStep}
    >
      {children}
    </WizardPanel>
  );

  return (
    <div className="modal-backdrop" role="presentation" hidden={suspended}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        className={shellClassName(className, referenceShell)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid={dialogTestId}
        data-gx-state={gxState}
      >
        <header className="modal__header">
          <h2 id={titleId}>{title}</h2>
          {headerClose}
        </header>
        <div className="modal__body">
          <details className="assembly-modal__hint" data-testid={hintTestId}>
            <summary>How this step works</summary>
            <p className="modal__hint">{hint}</p>
            {technical}
          </details>
          <WizardTabStrip
            steps={stepList}
            activeStep={activeStep}
            stepsLabel={stepsLabel}
            panelId={panelId}
            testIdPrefix={testIdPrefix}
            stepRefs={stepRefs}
            onStepSelect={onStepSelect}
            onStepKey={handleStepKey}
          />
          <WizardShellFooterContext.Provider value={cellFooter}>
            {panel}
          </WizardShellFooterContext.Provider>
        </div>
        {externalFooter(footer, referenceShell, compactReveal)}
      </section>
    </div>
  );
}

const COMPACT_REVEAL_STEPS = new Set(["vector", "fragments", "fragment", "product"]);

function compactWorkspaceReveal(input: {
  readonly compact: boolean;
  readonly className: string | undefined;
  readonly stepCount: number;
  readonly activeStep: string | undefined;
  readonly testIdPrefix: string;
}): JSX.Element | null {
  const classNames = input.className?.split(/\s+/u) ?? [];
  if (
    !input.compact ||
    !classNames.includes("assembly-modal") ||
    input.stepCount !== 3 ||
    input.activeStep === undefined ||
    !COMPACT_REVEAL_STEPS.has(input.activeStep)
  ) {
    return null;
  }
  return (
    <CompactWorkspaceReveal
      activeKey={input.activeStep}
      showJoins={input.activeStep === "product"}
      testIdPrefix={input.testIdPrefix}
    />
  );
}

function useCreationLayout(
  enabled: boolean | undefined,
  count: number,
  footer: JSX.Element,
  onClose: () => void,
) {
  const optedIn = enabled === true && count === 3;
  const desktop = useSyncExternalStore(
    subscribeViewport,
    () => window.innerWidth >= 1100,
    () => true,
  );
  const referenceShell = optedIn && desktop;
  return {
    referenceShell,
    compact: !desktop,
    cellFooter: referenceShell ? footer : null,
    headerClose: optedIn ? null : (
      <button type="button" className="link-button" onClick={onClose}>
        Close
      </button>
    ),
  };
}

function subscribeViewport(notify: () => void): () => void {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

function shellClassName(className: string | undefined, referenceShell: boolean): string {
  const base = className === undefined ? "modal modal--wide" : `modal modal--wide ${className}`;
  return referenceShell ? `${base} assembly-modal--reference` : base;
}

function externalFooter(
  footer: JSX.Element,
  referenceShell: boolean,
  compactReveal: JSX.Element | null,
): JSX.Element | null {
  return referenceShell ? null : (
    <div className="modal__footer">
      {compactReveal}
      {footer}
    </div>
  );
}

interface WizardPanelProps {
  readonly panelId: string;
  /** True when a tab strip renders above the panel. */
  readonly tabbed: boolean;
  readonly labelledBy: string | undefined;
  readonly activeStep: string | undefined;
  readonly children: JSX.Element;
}

/**
 * The step panel. Tabbed callers keep the exact `tabpanel` role and label; a
 * tabless shell is a neutral container, never an orphan tabpanel with a
 * dangling label. The `tabIndex` stays so the panel content is reachable.
 */
function WizardPanel({
  panelId,
  tabbed,
  labelledBy,
  activeStep,
  children,
}: WizardPanelProps): JSX.Element {
  return (
    <div
      className="assembly-wizard__panel"
      id={panelId}
      role={tabbed ? "tabpanel" : undefined}
      aria-labelledby={labelledBy}
      tabIndex={0}
      data-tab={activeStep}
    >
      {children}
    </div>
  );
}

interface WizardTabStripProps<Step extends WizardStep> {
  readonly steps: readonly Step[];
  readonly activeStep: Step["id"] | undefined;
  readonly stepsLabel: string;
  readonly panelId: string;
  readonly testIdPrefix: string;
  readonly stepRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  readonly onStepSelect?: ((id: Step["id"]) => void) | undefined;
  readonly onStepKey: (index: number, event: KeyboardEvent<HTMLButtonElement>) => void;
}

/**
 * The ARIA tablist on its own: one tab is in the Tab sequence and the arrow
 * keys move selection and focus together. The shell keeps the step state and
 * the focus trap; this only renders the strip and forwards the key events.
 */
function WizardTabStrip<Step extends WizardStep>({
  steps,
  activeStep,
  stepsLabel,
  panelId,
  testIdPrefix,
  stepRefs,
  onStepSelect,
  onStepKey,
}: WizardTabStripProps<Step>): JSX.Element | null {
  /* A caller without steps gets no empty tablist; the shell renders the panel
   * alone instead of an ARIA tablist with no tabs. */
  if (steps.length === 0) return null;
  return (
    <div
      className="assembly-wizard__tabs"
      role="tablist"
      aria-label={stepsLabel}
      aria-orientation="horizontal"
    >
      {steps.map((step, index) => (
        <button
          key={step.id}
          ref={(node) => {
            stepRefs.current[index] = node;
          }}
          type="button"
          role="tab"
          id={`${testIdPrefix}-tab-${step.id}`}
          aria-controls={panelId}
          aria-selected={activeStep === step.id}
          tabIndex={activeStep === step.id ? 0 : -1}
          className={
            activeStep === step.id
              ? "assembly-wizard__tab assembly-wizard__tab--active"
              : "assembly-wizard__tab"
          }
          onClick={() => {
            onStepSelect?.(step.id);
          }}
          onKeyDown={(event) => {
            onStepKey(index, event);
          }}
          data-testid={`${testIdPrefix}-tab-${step.id}`}
        >
          {step.label}
        </button>
      ))}
    </div>
  );
}
