/**
 * Tools, Actions, Help and enzyme menu handlers.
 *
 * These are the commands that run an analysis or open a wizard: the Tools menu,
 * the Actions cloning flows, the Help dialogs, and the enzyme entries the
 * Enzymes menu shares with the handler table. Each entry pairs the action id
 * with the closure that runs it against the shell dependencies.
 */
import type { MenuActionId } from "../menu-model";
import { ENZYME_SITE_ACTION_IDS, runEnzymeSiteAction } from "../enzyme-site-highlight";
import { GATEWAY_ACTIONS, gatewayCommandForAction } from "../gateway-model";
import type { MenuActionDeps } from "./action-deps";
import { exportEnzymeSelection } from "./enzyme-actions";

/** One handler per action in this family, ready for the merged table. */
export function toolHandlers(
  deps: MenuActionDeps,
): ReadonlyArray<readonly [MenuActionId, () => void]> {
  const { ui, commands } = deps;
  return [
    [
      "tools:gel",
      () => {
        ui.setGelOpen(true);
      },
    ],
    [
      ENZYME_SITE_ACTION_IDS.noncutters,
      () => {
        commands.changeView("enzymes");
        runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.noncutters);
      },
    ],
    [
      ENZYME_SITE_ACTION_IDS.highlightSelected,
      () => {
        runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.highlightSelected);
      },
    ],
    [
      ENZYME_SITE_ACTION_IDS.clearSelected,
      () => {
        runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.clearSelected);
      },
    ],
    [
      ENZYME_SITE_ACTION_IDS.clearAll,
      () => {
        runEnzymeSiteAction(ENZYME_SITE_ACTION_IDS.clearAll);
      },
    ],
    [
      "enzymes:choose",
      () => {
        ui.setEnzymePickerOpen(true);
      },
    ],
    [
      "enzymes:manage-sets",
      () => {
        ui.setEnzymeSetsOpen(true);
      },
    ],
    [
      "enzymes:save-set",
      () => {
        ui.setEnzymeSetsOpen(true);
      },
    ],
    [
      "enzymes:export-set",
      () => {
        exportEnzymeSelection(deps);
      },
    ],
    [
      "enzymes:show-all",
      () => {
        ui.setHiddenEnzymes([]);
      },
    ],
    [
      "enzymes:methylation",
      () => {
        ui.setMethylationOpen(true);
      },
    ],
    [
      "enzymes:digest",
      () => {
        ui.setDigestOpen(true);
      },
    ],
    [
      "tools:rna-fold",
      () => {
        ui.setRnaFoldOpen(true);
      },
    ],
    [
      "tools:dna-calculations",
      () => {
        ui.setDnaCalculationsOpen(true);
      },
    ],
    [
      "tools:protein-properties",
      () => {
        ui.setProteinPropertiesOpen(true);
      },
    ],
    [
      "tools:find-orfs",
      () => {
        ui.setOrfOpen(true);
      },
    ],
    [
      "tools:codon-usage",
      () => {
        ui.setCodonUsageOpen(true);
      },
    ],
    [
      "tools:codon-optimisation",
      () => {
        ui.setCodonOptimisationOpen(true);
      },
    ],
    [
      "tools:silent-site",
      () => {
        ui.setSilentSiteOpen(true);
      },
    ],
    [
      "tools:reverse-translate",
      () => {
        ui.setReverseTranslateOpen(true);
      },
    ],
    [
      "tools:crispr-guides",
      () => {
        ui.setCrisprOpen(true);
      },
    ],
    [
      "tools:pcr-primers",
      () => {
        ui.setPcrPrimerOpen(true);
      },
    ],
    [
      "tools:trace",
      () => {
        ui.setTraceOpen(true);
      },
    ],
    [
      "tools:contig",
      () => {
        ui.setContigOpen(true);
      },
    ],
    [
      "tools:align-two",
      () => {
        ui.setAlignTwoOpen(true);
      },
    ],
    [
      "actions:delete-fragment",
      () => {
        ui.setDeleteFragmentOpen(true);
      },
    ],
    [
      "actions:insert-fragment",
      () => {
        ui.setInsertLigationMode("insert-fragment");
      },
    ],
    [
      "actions:linear-ligation",
      () => {
        ui.setInsertLigationMode("linear-ligation");
      },
    ],
    [
      "actions:pcr",
      () => {
        ui.setPcrMode("amplify");
      },
    ],
    [
      "actions:pcr-overlap",
      () => {
        ui.setPcrMode("overlap");
      },
    ],
    [
      "actions:mutagenesis",
      () => {
        ui.setMutagenesisOpen(true);
      },
    ],
    [
      "actions:gibson",
      () => {
        ui.setAssemblyEntry("single");
        ui.setAssemblyMode("gibson");
      },
    ],
    [
      "actions:golden-gate",
      () => {
        ui.setAssemblyEntry("single");
        ui.setAssemblyMode("golden-gate");
      },
    ],
    [
      "actions:golden-gate-multi",
      () => {
        ui.setAssemblyEntry("multi");
        ui.setAssemblyMode("golden-gate");
      },
    ],
    [
      "actions:golden-gate-settings",
      () => {
        ui.setGoldenGateSettingsOpen(true);
      },
    ],
    [
      "actions:gibson-multi",
      () => {
        ui.setAssemblyEntry("multi");
        ui.setAssemblyMode("gibson");
      },
    ],
    [
      "actions:gibson-assemble-multi",
      () => {
        ui.setAssemblyEntry("assemble");
        ui.setAssemblyMode("gibson");
      },
    ],
    [
      "actions:nebuilder",
      () => {
        ui.setAssemblyEntry("single");
        ui.setAssemblyMode("hifi");
      },
    ],
    [
      "actions:nebuilder-multi",
      () => {
        ui.setAssemblyEntry("multi");
        ui.setAssemblyMode("hifi");
      },
    ],
    [
      "actions:nebuilder-assemble-multi",
      () => {
        ui.setAssemblyEntry("assemble");
        ui.setAssemblyMode("hifi");
      },
    ],
    [
      "actions:in-fusion",
      () => {
        ui.setAssemblyEntry("single");
        ui.setAssemblyMode("in-fusion");
      },
    ],
    [
      "actions:in-fusion-multi",
      () => {
        ui.setAssemblyEntry("multi");
        ui.setAssemblyMode("in-fusion");
      },
    ],
    [
      "actions:ta-cloning",
      () => {
        ui.setPhysicalCloningMode("ta");
      },
    ],
    [
      "actions:gc-cloning",
      () => {
        ui.setPhysicalCloningMode("gc");
      },
    ],
    [
      "actions:topo-ta-cloning",
      () => {
        ui.setPhysicalCloningMode("topo-ta");
      },
    ],
    [
      "actions:topo-blunt-cloning",
      () => {
        ui.setPhysicalCloningMode("topo-blunt");
      },
    ],
    [
      "actions:topo-directional-cloning",
      () => {
        ui.setPhysicalCloningMode("topo-directional");
      },
    ],
    ...GATEWAY_ACTIONS.map((entry): readonly [MenuActionId, () => void] => [
      entry.actionId as MenuActionId,
      () => {
        const command = gatewayCommandForAction(entry.actionId);
        if (command !== null) ui.setGatewayCommand(command);
      },
    ]),
    [
      "help:about",
      () => {
        ui.setAboutTab("about");
      },
    ],
    [
      "help:licences",
      () => {
        ui.setAboutTab("licences");
      },
    ],
  ];
}
