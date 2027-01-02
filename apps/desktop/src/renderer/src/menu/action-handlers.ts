/**
 * The menu action handler table.
 *
 * The entries live in one module per menu family so a feature slice edits only
 * its own commands; this module merges them into the table the dispatcher reads,
 * so adding a command means adding one entry beside its family and one menu item
 * in `menu/`.
 */
import type { MenuActionId } from "../menu-model";
import type { MenuActionDeps } from "./action-deps";
import { annotationHandlers } from "./handlers-annotations";
import { fileEditHandlers } from "./handlers-file-edit";
import { toolHandlers } from "./handlers-tools";

/** The commands a gel tab refuses by name; the value names the command. */
export const GEL_REFUSED_MENU_ACTIONS: Readonly<Record<string, string>> = {
  "edit:undo": "Undo",
  "edit:redo": "Redo",
  "edit:select-all": "Select All",
  "edit:delete": "Delete",
  "edit:dna-ends": "Edit DNA Ends",
  "edit:set-topology": "Set Topology",
  "edit:flip": "Reverse Complement",
  "primers:database": "Primer Database",
  "primers:add": "Add Primer",
  "primers:edit": "Edit Primer",
  "primers:remove": "Remove Primer",
  "primers:color": "Primer Color",
  "primers:hybridization": "Hybridization Parameters",
  "primers:export": "Export Primer Data",
  "features:add": "Add Feature",
  "features:edit": "Edit Feature",
  "features:duplicate": "Duplicate Feature",
  "features:remove": "Remove Feature",
  "features:color": "Feature Color",
  "features:import": "Import Features",
  "features:export": "Export Feature Data",
  "enzymes:choose": "Choose Enzymes",
  "enzymes:methylation": "Methylation",
  "enzymes:digest": "Digest",
  "tools:rna-fold": "RNA Fold",
  "tools:dna-calculations": "DNA Calculations",
  "tools:protein-properties": "Protein Properties",
  "tools:find-orfs": "Find ORFs",
  "tools:codon-usage": "Codon Usage",
  "tools:codon-optimisation": "Optimise Codons",
  "tools:silent-site": "Silent Site Editing",
  "tools:reverse-translate": "Reverse Translate",
  "tools:crispr-guides": "CRISPR Guides",
  "tools:pcr-primers": "PCR Primers",
  "tools:trace": "Align Trace",
  "tools:contig": "Contig Assembly",
  "tools:align-two": "Align Two Sequences",
  "actions:delete-fragment": "Delete Restriction Fragment",
  "actions:pcr": "PCR",
  "actions:pcr-overlap": "PCR Overlap",
  "actions:mutagenesis": "Mutagenesis",
  "actions:gibson": "Gibson Assembly",
  "actions:golden-gate": "Golden Gate Assembly",
  "actions:golden-gate-multi": "Golden Gate Assembly",
  "actions:gibson-multi": "Gibson Assembly",
  "actions:gibson-assemble-multi": "Gibson Assembly",
  "actions:nebuilder": "HiFi DNA Assembly",
  "actions:nebuilder-multi": "HiFi DNA Assembly",
  "actions:nebuilder-assemble-multi": "HiFi DNA Assembly",
  "actions:in-fusion": "In-Fusion",
  "actions:in-fusion-multi": "In-Fusion",
  "actions:ta-cloning": "TA Cloning",
  "actions:gc-cloning": "GC Cloning",
  "actions:topo-ta-cloning": "TOPO TA Cloning",
  "actions:topo-blunt-cloning": "TOPO Blunt Cloning",
  "actions:topo-directional-cloning": "TOPO Directional Cloning",
  "actions:gateway-bp": "Gateway BP Cloning",
  "actions:gateway-lr-1": "Gateway LR Cloning",
  "actions:gateway-lr-2": "Gateway LR Cloning",
  "actions:gateway-lr-3": "Gateway LR Cloning",
  "actions:gateway-lr-4": "Gateway LR Cloning",
  "actions:gateway-bp-lr-1": "Gateway BP + LR Cloning",
  "actions:gateway-bp-lr-2": "Gateway BP + LR Cloning",
  "actions:gateway-bp-lr-3": "Gateway BP + LR Cloning",
  "actions:gateway-bp-lr-4": "Gateway BP + LR Cloning",
  "file:export": "Export",
  "file:export-history": "Export History",
  "edit:copy-history": "Copy History",
  "edit:paste-reverse-complement": "Paste Reverse Complement",
  "edit:select-range": "Select Range",
  "edit:invert-selection": "Invert Selection",
  "edit:go-to": "Go To",
  "file:batch-convert": "Batch Convert",
};

/**
 * One entry per menu action: the same handler the shell used to switch on, so
 * the dispatcher carries no per-command branching of its own.
 */
export function menuActionHandlers(deps: MenuActionDeps): ReadonlyMap<MenuActionId, () => void> {
  return new Map<MenuActionId, () => void>([
    ...fileEditHandlers(deps),
    ...annotationHandlers(deps),
    ...toolHandlers(deps),
  ]);
}
