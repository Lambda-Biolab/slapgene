/**
 * Menu action dispatch.
 *
 * The one entry the shell calls with the action id a menu item carries. It
 * handles the two commands that run before the table (a saved enzyme set, and
 * the gel refusal path), consults the handler table, and finally falls back to
 * the view switch. That order is the contract: a table entry wins over the view
 * fallback, and a gel refusal wins over both.
 */
import type { MenuActionId } from "../menu-model";
import { viewForMenuAction } from "../menu-model";
import { ENZYME_SET_ACTION_PREFIX } from "../enzyme-set-model";
import type { MenuActionDeps } from "./action-deps";
import { GEL_REFUSED_MENU_ACTIONS, menuActionHandlers } from "./action-handlers";
import { runEnzymeSetAction } from "./enzyme-actions";

/** A gel tab keeps the file and gel actions; every molecule command refuses. */
function runGelMenuAction(action: MenuActionId, deps: MenuActionDeps): boolean {
  const command = GEL_REFUSED_MENU_ACTIONS[action];
  if (command !== undefined) {
    deps.commands.refuseForGel(command);
    return true;
  }
  if (action === "file:save") {
    void deps.commands.saveActiveGel("save");
    return true;
  }
  if (action === "file:save-as") {
    void deps.commands.saveActiveGel("save-as");
    return true;
  }
  if (action === "file:close") {
    void deps.commands.closeActiveGel();
    return true;
  }
  if (action === "tools:gel") {
    deps.ui.setGelOpen(true);
    return true;
  }
  return false;
}

/** Dispatch one menu action through its table entry, then the view fallback. */
export function runMenuAction(action: MenuActionId, deps: MenuActionDeps): void {
  if (action.startsWith(ENZYME_SET_ACTION_PREFIX)) {
    runEnzymeSetAction(action, deps);
    return;
  }
  if (deps.gelActive && runGelMenuAction(action, deps)) return;
  const handler = menuActionHandlers(deps).get(action);
  if (handler !== undefined) {
    handler();
    return;
  }
  const view = viewForMenuAction(action);
  if (view !== null) deps.commands.changeView(view);
}
