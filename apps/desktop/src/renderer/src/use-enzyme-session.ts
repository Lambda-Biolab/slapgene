/**
 * The session's enzyme selection: the picked names, the hidden subset, and the
 * transient feedback the status bar shows.
 *
 * The selection is one source of truth: the Enzymes view, the digest and the
 * mounted maps all read it, so a change is pushed to every live surface instead
 * of reconfigured per mount. A hidden enzyme keeps its rows in the Enzymes view
 * and only loses its map label, so the maps receive the visible subset.
 *
 * The prune of hidden names runs before the visible-name memo is computed, and
 * that order is behaviour: a name that leaves the selection also leaves the
 * hidden set, so `enzymes:show-all` cannot stay enabled for an enzyme the picker
 * no longer lists. Keep the declaration order below.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SettingsValues } from "../../shared/ipc";
import { DEFAULT_ENZYME_SELECTION, toggleHiddenEnzyme } from "./enzyme-model";
import {
  activeEnzymeSetName,
  enzymeSetMenuItems,
  type EnzymeSetMenuItem,
} from "./enzyme-set-model";

export function useEnzymeSession(userSets: SettingsValues["enzymeSets"]["userSets"]): {
  readonly names: readonly string[];
  readonly setName: (names: readonly string[]) => void;
  readonly hidden: readonly string[];
  readonly setHidden: (names: readonly string[]) => void;
  readonly visible: readonly string[];
  readonly toggleVisibility: (name: string) => void;
  readonly message: string | null;
  readonly setMessage: (message: string | null) => void;
  readonly setItems: readonly EnzymeSetMenuItem[];
  readonly activeSetName: string | null;
} {
  // A fresh session shows restriction sites without a choice: the catalog's
  // six-base cutters. The selection is session state and resets per launch;
  // clearing it explicitly draws no labels.
  const [enzymeNames, setEnzymeNames] = useState<readonly string[]>(DEFAULT_ENZYME_SELECTION);
  // Per-enzyme map-label visibility. A hidden enzyme keeps its site rows in the
  // Enzymes view and only stops drawing map labels; the set is session state,
  // like the selection itself.
  const [hiddenEnzymes, setHiddenEnzymes] = useState<readonly string[]>([]);
  const [enzymeSetMessage, setEnzymeSetMessage] = useState<string | null>(null);

  // Enzyme set feedback is transient: the status bar returns to the store's own
  // message instead of hiding it for the rest of the session.
  useEffect(() => {
    if (enzymeSetMessage === null) return undefined;
    const timer = window.setTimeout(() => {
      setEnzymeSetMessage(null);
    }, 6000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [enzymeSetMessage]);

  // A name that leaves the selection also leaves the hidden set, so the set
  // never grows entries the picker cannot show. This runs before the visible
  // memo below.
  useEffect(() => {
    setHiddenEnzymes((current) => current.filter((name) => enzymeNames.includes(name)));
  }, [enzymeNames]);

  const visibleEnzymeNames = useMemo(
    () => enzymeNames.filter((name) => !hiddenEnzymes.includes(name)),
    [enzymeNames, hiddenEnzymes],
  );

  const toggleEnzymeVisibility = useCallback((name: string): void => {
    setHiddenEnzymes((current) => toggleHiddenEnzyme(current, name));
  }, []);

  const enzymeSetItems = useMemo(
    () => enzymeSetMenuItems(enzymeNames, userSets),
    [enzymeNames, userSets],
  );
  const enzymeSetName = activeEnzymeSetName(enzymeNames, userSets);

  return {
    names: enzymeNames,
    setName: setEnzymeNames,
    hidden: hiddenEnzymes,
    setHidden: setHiddenEnzymes,
    visible: visibleEnzymeNames,
    toggleVisibility: toggleEnzymeVisibility,
    message: enzymeSetMessage,
    setMessage: setEnzymeSetMessage,
    setItems: enzymeSetItems,
    activeSetName: enzymeSetName,
  };
}
