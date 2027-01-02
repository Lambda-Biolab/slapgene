/**
 * File, Edit and View menu handlers.
 *
 * The commands in those three menus, in menu order. Each entry pairs the action
 * id with the closure that runs it against the shell dependencies; the merged
 * table in `action-handlers.ts` imports all three families.
 */
import type { MenuActionId } from "../menu-model";
import type { HistoryDisplayScope } from "../history-display-state";
import { activePane, type WorkspaceLayout } from "../layout";
import type { MenuActionDeps } from "./action-deps";

/**
 * The active pane's exact History scope. Application-menu Copy/Export History
 * resolve hidden events only for this `{documentId, paneId}` pair, never a
 * store-global hidden list.
 */
function activeHistoryScope(layout: WorkspaceLayout): HistoryDisplayScope {
  const pane = activePane(layout);
  return { documentId: pane.documentId ?? "", paneId: pane.id };
}

/** One handler per action in this family, ready for the merged table. */
export function fileEditHandlers(
  deps: MenuActionDeps,
): ReadonlyArray<readonly [MenuActionId, () => void]> {
  const { ui, commands, layout } = deps;
  return [
    [
      "file:new-dna",
      () => {
        ui.setFileDialog("new-document");
      },
    ],
    [
      "file:new-from-selection",
      () => {
        ui.setFileDialog("new-from-selection");
      },
    ],
    [
      "file:open",
      () => {
        void commands.store.openDocument();
      },
    ],
    [
      "file:import",
      () => {
        void commands.store.openDocument();
      },
    ],
    [
      "file:export",
      () => {
        ui.setExportTarget("document");
        ui.setFileDialog("export");
      },
    ],
    [
      "file:export-selected-dna",
      () => {
        ui.setExportTarget("selection");
        ui.setFileDialog("export");
      },
    ],
    [
      "file:export-selected-protein",
      () => {
        ui.setExportTarget("selection");
        ui.setFileDialog("export");
      },
    ],
    [
      "file:export-history",
      () => {
        void commands.store.exportHistory(activeHistoryScope(layout));
      },
    ],
    [
      "file:batch-convert",
      () => {
        ui.setFileDialog("batch");
      },
    ],
    [
      "file:save",
      () => {
        void commands.store.save();
      },
    ],
    [
      "file:save-as",
      () => {
        void commands.store.saveAs();
      },
    ],
    [
      "file:close",
      () => {
        void commands.store.closeActive();
      },
    ],
    [
      "file:save-all",
      () => {
        void commands.saveAll();
      },
    ],
    [
      "file:close-all",
      () => {
        void commands.closeAll();
      },
    ],
    [
      "edit:undo",
      () => {
        commands.store.undo();
      },
    ],
    [
      "edit:redo",
      () => {
        commands.store.redo();
      },
    ],
    [
      "edit:cut",
      () => {
        void commands.cutSelection();
      },
    ],
    [
      "edit:copy",
      () => {
        void commands.copySelection();
      },
    ],
    [
      "edit:copy-history",
      () => {
        void commands.store.copyHistory(activeHistoryScope(layout));
      },
    ],
    [
      "edit:paste",
      () => {
        void commands.pasteFromClipboard();
      },
    ],
    [
      "edit:paste-reverse-complement",
      () => {
        void commands.pasteReverseComplement();
      },
    ],
    [
      "edit:select-range",
      () => {
        ui.setCoordinateDialog("select-range");
      },
    ],
    [
      "edit:invert-selection",
      () => {
        commands.store.invertSelection();
      },
    ],
    [
      "edit:go-to",
      () => {
        ui.setCoordinateDialog("go-to");
      },
    ],
    [
      "edit:select-all",
      () => {
        commands.store.selectAll();
      },
    ],
    [
      "edit:delete",
      () => {
        commands.store.deleteSelection();
      },
    ],
    [
      "edit:dna-ends",
      () => {
        ui.setDnaEndsOpen(true);
      },
    ],
    [
      "edit:find",
      () => {
        ui.openFind("any");
      },
    ],
    [
      "edit:find-protein",
      () => {
        ui.openFind("protein");
      },
    ],
    [
      "edit:find-similar",
      () => {
        ui.openFind("similar");
      },
    ],
    [
      "edit:preferences",
      () => {
        ui.setPreferencesOpen(true);
      },
    ],
    [
      "edit:set-topology",
      () => {
        ui.setTopologyOpen(true);
      },
    ],
    [
      "edit:flip",
      () => {
        commands.store.reverseComplement();
      },
    ],
    ["info:toggle", ui.toggleInfo],
    [
      "appearance:system",
      () => {
        commands.chooseAppearance("system");
      },
    ],
    [
      "appearance:light",
      () => {
        commands.chooseAppearance("light");
      },
    ],
    [
      "appearance:dark",
      () => {
        commands.chooseAppearance("dark");
      },
    ],
    [
      "layout:split-side-by-side",
      () => {
        commands.splitCurrent("side-by-side");
      },
    ],
    [
      "layout:split-top-and-bottom",
      () => {
        commands.splitCurrent("top-and-bottom");
      },
    ],
    [
      "layout:close-pane",
      () => {
        commands.closePaneAction(deps.layout.activePaneId);
      },
    ],
    [
      "layout:multifile",
      () => {
        commands.multifileAction(!deps.layout.multifile);
      },
    ],
  ];
}
