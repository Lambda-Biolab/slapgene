/**
 * Renderer theme application.
 *
 * The main process owns the operating-system signal and the settings file owns
 * the preference; this module only turns a resolved value into the frozen DOM
 * contract:
 *
 * - `data-theme="light" | "dark"` on `<html>` — the single authority for the
 *   colour-token values `packages/ui` declares.
 * - `bp3-dark` on `<html>` — the Blueprint 3 / OVE compatibility selector. It
 *   lives on the root element so Blueprint portals and OVE tooltips rendered
 *   into `document.body` are styled too.
 *
 * Both flip in one synchronous update, and nothing else is touched: no surface
 * remounts, no document or History entry changes, no dialog closes.
 *
 * `system` is deliberately not resolved here. Main resolves it from
 * `nativeTheme.shouldUseDarkColors` and pushes the value; Chromium's own
 * `prefers-color-scheme` can disagree with that on some platforms, so a second
 * guess in the renderer would let the window and the page disagree.
 *
 * The module is free of DOM types. The root is injected, so the same logic is
 * unit-tested in the node vitest environment without jsdom.
 */
import type { ResolvedTheme, ThemePreference, ThemeSnapshot } from "../../shared/ipc";

/** The colour-token authority. */
export const THEME_ATTRIBUTE = "data-theme" as const;

/** The Blueprint 3 / OVE dark selector. */
export const DARK_CLASS = "bp3-dark" as const;

/** The only DOM this module touches. `document.documentElement` satisfies it. */
export interface ThemeRoot {
  setAttribute(name: string, value: string): void;
  classList: {
    toggle(token: string, force: boolean): unknown;
  };
}

/** The one bridge capability the controller needs, so a test can fake it. */
export interface ThemeBridge {
  onThemeChanged(listener: (snapshot: ThemeSnapshot) => void): () => void;
  reportThemeApplied(theme: ResolvedTheme): Promise<unknown>;
}

/**
 * Runs `callback` after the frame that carries the theme change has been
 * painted, so the acknowledgement main waits for cannot outrun the paint. Two
 * animation frames are the usual "after paint" idiom; without a frame scheduler
 * (a unit test) the callback runs at once.
 */
function afterPaint(callback: () => void): void {
  const requestFrame = (globalThis as { requestAnimationFrame?: (handler: () => void) => unknown })
    .requestAnimationFrame;
  if (requestFrame === undefined) {
    callback();
    return;
  }
  requestFrame(() => {
    requestFrame(callback);
  });
}

/** Apply one resolved theme: attribute and class, in the same synchronous step. */
export function applyResolvedTheme(root: ThemeRoot, theme: ResolvedTheme): ResolvedTheme {
  root.setAttribute(THEME_ATTRIBUTE, theme);
  root.classList.toggle(DARK_CLASS, theme === "dark");
  return theme;
}

/**
 * Apply a stored preference after the shell reads or saves settings. An
 * explicit preference is applied directly. `system` is left to the main process,
 * which owns the OS reading and pushes the resolved theme, so nothing is applied
 * and `null` is returned.
 */
export function applyStoredPreference(
  root: ThemeRoot,
  preference: ThemePreference,
): ResolvedTheme | null {
  if (preference === "system") return null;
  return applyResolvedTheme(root, preference);
}

/**
 * Apply the theme main resolved before the window loaded, then follow every
 * later push (a saved preference or an OS change). Each application is
 * acknowledged back to main, which holds the window hidden until the
 * acknowledged theme matches what it resolved.
 *
 * Returns the unsubscribe, so a caller can stop listening; the application shell
 * never does.
 */
export function connectTheme(
  root: ThemeRoot,
  options: {
    readonly bridge: ThemeBridge | undefined;
    readonly initialTheme: ResolvedTheme;
    /** Overridden by unit tests so the acknowledgement is not frame-scheduled. */
    readonly schedule?: (callback: () => void) => void;
  },
): () => void {
  const schedule = options.schedule ?? afterPaint;
  const bridge = options.bridge;

  const acknowledge = (theme: ResolvedTheme): void => {
    if (bridge === undefined) return;
    schedule(() => {
      try {
        // Reason: the acknowledgement is advisory to the window show gate; a
        // failure must never break rendering, and main keeps a bounded fallback.
        void bridge.reportThemeApplied(theme).catch(() => undefined);
      } catch {
        // A bridge that cannot report leaves main's fallback in charge.
      }
    });
  };

  acknowledge(applyResolvedTheme(root, options.initialTheme));
  if (bridge === undefined) return () => undefined;
  try {
    return bridge.onThemeChanged((snapshot) => {
      acknowledge(applyResolvedTheme(root, snapshot.resolved));
    });
  } catch {
    // Reason: the contract is already applied and React must still mount. A
    // bridge that cannot subscribe leaves the startup theme in place.
    return () => undefined;
  }
}
