import {
  currentCircularRotationIsNeutral,
  isCircularRotationMutation,
  isHostStyleMutation,
  isInsideCircularSvg,
  isNeutralRotationMutation,
  mutationTargetElement,
} from "./static-map-label";

/**
 * How long a rotation gesture stays active after its last signal.
 *
 * OVE removes `veHideLabels` immediately on a single arrow click and keeps
 * labels visible at zoom > 1, so the class alone is not enough to know a
 * rotation is still settling. The quiet window covers the arrow click, drag
 * and wheel feedback, and suppresses the transient layout mutations they emit.
 */
const CIRCULAR_ROTATION_QUIET_MS = 400;

/** True while OVE's rotation chrome (`veHideLabels`) hides the label groups. */
export function circularRotationChromeVisible(root: ParentNode): boolean {
  return root.querySelector(".circularViewSvg.veHideLabels") !== null;
}

interface CircularRotationGuardOptions {
  /** Quiet time after the last rotation signal; defaults to 400 ms. */
  readonly quietMs?: number;
  /** True while the circular map's labels are hidden for rotation. */
  readonly isRotationChromeVisible: () => boolean;
  /** Called once a deferred resize/theme/font fit may run again. */
  readonly onDeferredFit: () => void;
}

interface CircularRotationGuard {
  /** True while a rotation gesture's quiet window is open. */
  isActive(): boolean;
  /**
   * Classify one MutationObserver batch. Returns true when a non-rotation
   * content change outside the active rotation chrome should schedule a fit.
   */
  observeMutations(records: readonly MutationRecord[], host?: Element | null): boolean;
  /** True while a layout-triggered fit must wait for rotation to settle. */
  shouldDeferLayoutFit(): boolean;
  /** Remember a deferred layout-triggered fit until rotation/chrome clears. */
  deferPendingFit(): void;
  /** Cancel timers and drop any pending fit. */
  dispose(): void;
}

function isSliderChrome(record: MutationRecord): boolean {
  const element = mutationTargetElement(record);
  if (element === null || typeof element.closest !== "function") return false;
  return element.closest(".ove-slider, .veRotateCircularSlider, .veZoomCircularSlider") !== null;
}

function isSecondaryRotationChrome(record: MutationRecord): boolean {
  const element = mutationTargetElement(record);
  if (element === null || typeof element.closest !== "function") return false;
  return (
    element.closest(
      ".veTopRightContainer, .veLabels, .veCircularViewMiddleOfVectorText, .veAnnotations-axisNumbers",
    ) !== null
  );
}

function isCircularSvgClassMutation(record: MutationRecord): boolean {
  if (record.type !== "attributes" || record.attributeName !== "class") return false;
  const element = mutationTargetElement(record);
  return (
    element !== null && typeof element.matches === "function" && element.matches(".circularViewSvg")
  );
}

function svgClassHidesLabels(record: MutationRecord): boolean {
  const element = mutationTargetElement(record);
  return element?.classList?.contains("veHideLabels") ?? false;
}

interface RotationSignalState {
  readonly active: boolean;
  readonly pendingFit: boolean;
  readonly chromeVisible: boolean;
  readonly neutralCycle: boolean;
  readonly neutralBatch: boolean;
  readonly sawRotation: boolean;
}

function isClassRotationSignal(record: MutationRecord, state: RotationSignalState): boolean {
  if (svgClassHidesLabels(record)) return true;
  return state.active || state.pendingFit;
}

function isSecondaryRotationSignal(state: RotationSignalState): boolean {
  if (state.active) return true;
  if (state.chromeVisible) return true;
  return !state.neutralCycle;
}

function recordIsRotationSignal(
  record: MutationRecord,
  host: Element | null,
  state: RotationSignalState,
): boolean {
  if (isHostStyleMutation(record, host)) return false;
  if (!isCircularRotationMutation(record)) return false;
  if (isNeutralRotationMutation(record)) return state.sawRotation;
  if (state.neutralBatch) return false;
  if (isSliderChrome(record)) return true;
  if (isCircularSvgClassMutation(record)) return isClassRotationSignal(record, state);
  if (isSecondaryRotationChrome(record)) return isSecondaryRotationSignal(state);
  return true;
}

function hasRotationSignal(
  records: readonly MutationRecord[],
  host: Element | null,
  active: boolean,
  pendingFit: boolean,
  chromeVisible: boolean,
  sawRotation: boolean,
): boolean {
  const neutralCycle = currentCircularRotationIsNeutral(host);
  const neutralBatch =
    !active &&
    !chromeVisible &&
    !sawRotation &&
    records.some((record) => isNeutralRotationMutation(record));
  const state = {
    active,
    pendingFit,
    chromeVisible,
    neutralCycle,
    neutralBatch,
    sawRotation,
  };
  return records.some((record) => recordIsRotationSignal(record, host, state));
}

function recordNeedsRefit(record: MutationRecord, host: Element | null, active: boolean): boolean {
  if (isHostStyleMutation(record, host)) return false;
  if (isCircularRotationMutation(record)) return false;
  if (active && isInsideCircularSvg(record)) return false;
  return true;
}

/**
 * The one circular rotation-fit guard shared by the main viewer, the static
 * preview and the assembly/Product workspace.
 *
 * A rotation gesture is active from its first signal (rotate slider chrome,
 * `veHideLabels` class, drawing-group style/transform, label/leader reflow)
 * through a short quiet window after the last signal. Unclassified mutations
 * inside the circular SVG during that window are transient rotation feedback
 * and never schedule a refit; explicit layout changes (resize, theme, font)
 * are deferred until the window closes with labels visible. Disposing cancels
 * the timer so an unmounted surface can never schedule work.
 */
export function createCircularRotationGuard(
  options: CircularRotationGuardOptions,
): CircularRotationGuard {
  const quietMs = options.quietMs ?? CIRCULAR_ROTATION_QUIET_MS;
  let active = false;
  let pendingFit = false;
  let sawRotation = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const finish = (): void => {
    timer = null;
    active = false;
    if (disposed) return;
    if (pendingFit && !options.isRotationChromeVisible()) {
      pendingFit = false;
      options.onDeferredFit();
    }
  };

  const markActive = (): void => {
    active = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(finish, quietMs);
  };

  return {
    isActive(): boolean {
      return active;
    },
    observeMutations(records: readonly MutationRecord[], host?: Element | null): boolean {
      if (disposed) return false;
      const hostElement = host ?? null;
      if (
        hasRotationSignal(
          records,
          hostElement,
          active,
          pendingFit,
          options.isRotationChromeVisible(),
          sawRotation,
        )
      ) {
        sawRotation = true;
        markActive();
      }
      for (const record of records) {
        if (recordNeedsRefit(record, hostElement, active)) return true;
      }
      return false;
    },
    shouldDeferLayoutFit(): boolean {
      return active || options.isRotationChromeVisible();
    },
    deferPendingFit(): void {
      if (disposed) return;
      pendingFit = true;
    },
    dispose(): void {
      disposed = true;
      active = false;
      pendingFit = false;
      sawRotation = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
