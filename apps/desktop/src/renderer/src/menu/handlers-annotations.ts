/**
 * Primer and feature menu handlers.
 *
 * The annotation commands: primer rows and feature rows, including the
 * translations a feature carries. Each entry pairs the action id with the
 * closure that runs it against the shell dependencies.
 */
import type { MenuActionId } from "../menu-model";
import type { MenuActionDeps } from "./action-deps";

/** One handler per action in this family, ready for the merged table. */
export function annotationHandlers(
  deps: MenuActionDeps,
): ReadonlyArray<readonly [MenuActionId, () => void]> {
  const { ui, commands } = deps;
  return [
    [
      "primers:database",
      () => {
        ui.setPrimerDialogOpen(true);
      },
    ],
    [
      "primers:add",
      () => {
        if (deps.activeDocumentModel === null) return;
        commands.beginAddPrimer(deps.selectionSpans);
      },
    ],
    [
      "primers:edit",
      () => {
        if (deps.selectedPrimer === null) return;
        ui.setPrimerEditor("edit");
      },
    ],
    [
      "primers:remove",
      () => {
        if (deps.selectedPrimer === null) return;
        ui.setPrimerRemoveId(deps.selectedPrimer.id);
      },
    ],
    [
      "primers:color",
      () => {
        if (deps.selectedPrimer === null) return;
        ui.setPrimerColorOpen(true);
      },
    ],
    [
      "primers:hybridization",
      () => {
        if (deps.activeDocumentModel === null) return;
        ui.setHybridizationParametersOpen(true);
      },
    ],
    [
      "primers:export",
      () => {
        void commands.store.exportPrimerData();
      },
    ],
    [
      "features:add",
      () => {
        if (deps.activeDocumentModel === null) return;
        ui.setFeatureEditor("add");
      },
    ],
    [
      "features:edit",
      () => {
        if (deps.selectedFeature === null) return;
        ui.setFeatureEditor("edit");
      },
    ],
    [
      "features:duplicate",
      () => {
        if (deps.selectedFeature === null) return;
        const result = commands.store.duplicateFeature(deps.selectedFeature.id);
        commands.store.publishStatus(
          result.ok ? "Duplicated feature as a new annotation" : result.message,
        );
      },
    ],
    [
      "features:remove",
      () => {
        if (deps.selectedFeature === null) return;
        ui.setFeatureRemoveId(deps.selectedFeature.id);
      },
    ],
    [
      "features:color",
      () => {
        if (deps.selectedFeature === null) return;
        ui.setFeatureColorOpen(true);
      },
    ],
    [
      "features:import",
      () => {
        void commands.store.importFeatures();
      },
    ],
    [
      "features:add-translation",
      () => {
        if (deps.activeDocumentModel === null) return;
        ui.setTranslationEditor("add");
      },
    ],
    [
      "features:edit-translation",
      () => {
        if (deps.selectedTranslation === null) return;
        ui.setTranslationEditor("edit");
      },
    ],
    [
      "features:remove-translation",
      () => {
        if (deps.selectedTranslation === null) return;
        ui.setTranslationEditor("edit");
      },
    ],
    [
      "features:export",
      () => {
        if (deps.activeDocumentModel === null) return;
        ui.setFeatureExportOpen(true);
      },
    ],
  ];
}
