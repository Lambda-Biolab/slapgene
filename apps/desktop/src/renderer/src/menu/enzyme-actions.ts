/**
 * The enzyme-set menu actions.
 *
 * Two actions sit beside the handler table rather than inside it: applying a
 * saved set runs before the table is consulted, and exporting the selection is
 * called by the table entry. Both read the same dependency contract as the rest
 * of the menu layer.
 */
import type { MenuActionDeps } from "./action-deps";
import { applyEnzymeSet } from "../enzyme-model";
import { enzymeSetExportFile, resolveEnzymeSet } from "../enzyme-set-model";

/** Apply one saved enzyme set, reporting its refusal in the status message. */
export function runEnzymeSetAction(action: string, deps: MenuActionDeps): void {
  const resolved = resolveEnzymeSet(action, deps.enzymeUserSets);
  if (!resolved.ok) {
    deps.ui.setEnzymeSetMessage(`${resolved.code}: ${resolved.message}`);
    deps.ui.setEnzymeSetsOpen(true);
    return;
  }
  const outcome = applyEnzymeSet(resolved.set);
  if (!outcome.ok) {
    deps.ui.setEnzymeSetMessage(`${outcome.code}: ${outcome.message}`);
    deps.ui.setEnzymeSetsOpen(true);
    return;
  }
  deps.ui.setEnzymeNames(outcome.enzymes);
  deps.ui.setHiddenEnzymes([]);
  deps.ui.setEnzymeSetMessage(
    `${resolved.set.name} applied (${String(outcome.enzymes.length)} enzymes)`,
  );
  deps.commands.changeView("enzymes");
}

export function exportEnzymeSelection(deps: MenuActionDeps): void {
  if (deps.enzymeNames.length === 0) return;
  const set = {
    name: deps.enzymeSetName ?? "Enzyme selection",
    enzymes: deps.enzymeNames,
  };
  const file = enzymeSetExportFile(set);
  void deps.commands.exportEnzymeSet(file.fileName, file.text).then((failure) => {
    deps.ui.setEnzymeSetMessage(failure ?? `Exported ${file.fileName}`);
  });
}
