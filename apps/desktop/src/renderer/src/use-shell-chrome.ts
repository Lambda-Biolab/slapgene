import { useCallback, useState } from "react";
import {
  INITIAL_SHELL_STATE,
  activateView,
  toggleInfo,
  toggleRail,
  type ShellState,
  type ViewId,
} from "./shell-state";

/**
 * Shell chrome state: whether the info panel is open and which view the active
 * pane mirrors.
 *
 * `applyInfoOpen` is the only writer of `infoOpen` apart from `toggleInfo`.
 * The preference load and the settings save both route through it, so a loaded
 * preference and a saved preference cannot disagree about the panel. Both
 * setters keep the previous state object when the value is unchanged, which is
 * what keeps the active-view mirror from re-rendering on every layout pass.
 */
export function useShellChrome(): {
  readonly state: ShellState;
  readonly toggleInfo: () => void;
  readonly toggleRail: () => void;
  readonly applyInfoOpen: (open: boolean) => void;
  readonly applyActiveView: (view: ViewId) => void;
} {
  const [state, setState] = useState(INITIAL_SHELL_STATE);

  /**
   * The menu, toolbar and shortcut entry. Kept separate from `applyInfoOpen`
   * because a menu wants a toggle while a preference path has a value.
   */
  const toggle = useCallback((): void => {
    setState(toggleInfo);
  }, []);

  const toggleProjectRail = useCallback((): void => {
    setState(toggleRail);
  }, []);

  const applyInfoOpen = useCallback((open: boolean): void => {
    setState((current) => (current.infoOpen === open ? current : { ...current, infoOpen: open }));
  }, []);

  const applyActiveView = useCallback((view: ViewId): void => {
    setState((current) => activateView(current, view));
  }, []);

  return {
    state,
    toggleInfo: toggle,
    toggleRail: toggleProjectRail,
    applyInfoOpen,
    applyActiveView,
  };
}
