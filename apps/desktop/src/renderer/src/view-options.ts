/**
 * Renderer mirror of the persisted display view toggles.
 *
 * The settings service owns the bytes; this module only forwards the three
 * booleans to every mounted OVE surface through the adapter's panel
 * configuration. It reads the values once through the preload bridge (values
 * only, no path) and re-publishes after a successful save, so a toggle never
 * remounts an editor and the map's rotation, zoom and scroll survive the change.
 *
 * Nothing here hides DOM nodes: subscribers hand the values to the adapter,
 * which turns them into OVE's own visibility props.
 */
import { DEFAULT_DISPLAY_VIEW_OPTIONS, type DisplayViewOptions } from "../../shared/view-options";
import type { SettingsResponse } from "../../shared/ipc";

type Listener = (options: DisplayViewOptions) => void;

/**
 * The one bridge method this module needs. The sandboxed preload's
 * `SlapGeneBridge` satisfies it structurally, and a test can pass a local fake.
 */
export interface ViewOptionsBridge {
  readonly readSettings: () => Promise<SettingsResponse>;
}

let current: DisplayViewOptions = DEFAULT_DISPLAY_VIEW_OPTIONS;
const listeners = new Set<Listener>();
let loading: Promise<void> | null = null;

/** The values the next mount applies and a live surface currently draws. */
export function currentViewOptions(): DisplayViewOptions {
  return current;
}

/** Publish the user's saved choice; an unchanged value notifies nobody. */
export function publishViewOptions(next: DisplayViewOptions): void {
  if (
    next.showFeatureLabels === current.showFeatureLabels &&
    next.showCutsiteLabels === current.showCutsiteLabels &&
    next.showReverseStrand === current.showReverseStrand
  ) {
    return;
  }
  current = Object.freeze({
    showFeatureLabels: next.showFeatureLabels,
    showCutsiteLabels: next.showCutsiteLabels,
    showReverseStrand: next.showReverseStrand,
  });
  for (const listener of [...listeners]) listener(current);
}

export function subscribeViewOptions(listener: Listener): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

/**
 * Read the persisted toggles once per renderer session. A refused or absent
 * bridge keeps the documented defaults and reports nothing: the settings
 * service already names its own refusal in the preferences surface, and a
 * render fallback is not the place to repeat it.
 */
export function loadViewOptions(bridge: ViewOptionsBridge | undefined): Promise<void> {
  loading ??= (async (): Promise<void> => {
    if (bridge === undefined) return;
    try {
      const response = await bridge.readSettings();
      if (!response.ok) return;
      const display = response.settings.display;
      publishViewOptions({
        showFeatureLabels: display.showFeatureLabels,
        showCutsiteLabels: display.showCutsiteLabels,
        showReverseStrand: display.showReverseStrand,
      });
    } catch {
      // The defaults stand; a later successful save publishes the real choice.
    }
  })();
  return loading;
}
