import { GATEWAY_ACTIONS } from "../gateway-model";
import {
  command,
  submenu,
  unavailable,
  type MenuActionId,
  type MenuCapabilities,
  type MenuDefinition,
  type MenuItemDefinition,
} from "./shared";

const ACTIONS_REASON = "Cloning workflows are not available in this build";
const REQUIRES_DNA = "Open a DNA document first";
const GOLDEN_GATE_TUTORIAL_REASON = "No Golden Gate tutorial media is shipped in this build";
const GIBSON_TUTORIAL_REASON = "No Gibson Assembly tutorial media is shipped in this build";
const NEBUILDER_TUTORIAL_REASON = "No NEBuilder HiFi tutorial media is shipped in this build";
const PHYSICAL_CLONING_LIBRARY_REASON =
  "No commercial vector library or tutorial media is shipped in this build";
const GATEWAY_LIBRARY_REASON =
  "No commercial vector library or tutorial media is shipped in this build";

function gatewayMenuItems(capabilities: MenuCapabilities): readonly MenuItemDefinition[] {
  const commands = GATEWAY_ACTIONS.map((entry) =>
    command(
      entry.actionId.slice("actions:".length),
      entry.label,
      entry.actionId as MenuActionId,
      capabilities.dnaDocumentOpen,
      REQUIRES_DNA,
    ),
  );
  return [
    ...commands,
    unavailable("gateway-donor-vectors", "Donor Vectors", GATEWAY_LIBRARY_REASON),
    unavailable("gateway-destination-vectors", "Destination Vectors", GATEWAY_LIBRARY_REASON),
    unavailable("gateway-tutorial", "Tutorial Video", GATEWAY_LIBRARY_REASON),
  ];
}

/**
 * The Actions menu. PCR is the first workflow enabled here: both entries open
 * the one dialog with a different starting mode. Mutagenesis opens its own
 * dialog, which reaches the science operations directly and creates the edited
 * document through the ordinary create channel. Gibson Assembly, In-Fusion
 * Cloning and both Golden Gate entries open the one assembly dialog with the
 * mode fixed by the entry; the terminal-homology and Golden Gate science is
 * already merged. The two Golden Gate entries differ only in the wizard's
 * starting tab (Vector for one insert, Fragments for several), so the guide's
 * single-insert and multi-fragment paths share one dialog and one operation.
 * Gibson is the guide's real submenu: its one-insert entry opens the shared
 * wizard, while its vector-free Assemble Multiple Fragments… entry opens the same
 * wizard on the Fragments step with no vector document; the tutorial entry stays
 * unavailable with its slice named. NEBuilder HiFi is the second
 * terminal-homology submenu: its two insert entries open the same wizard with the
 * `hifi` mode, its Assemble Multiple Fragments… entry is the same vector-free
 * flow, and the tutorial entry stays unavailable with its own reason. In-Fusion
 * Cloning is a two-entry submenu without a vector-free route: Insert Fragment…
 * keeps the single legacy route, and Insert Multiple Fragments… joins the shared
 * terminal-homology multi workflow with its own History prefix. Golden Gate's
 * entries remain flat with a prefix. Every other cloning wizard stays
 * unavailable until its own packet lands.
 */
export function actionsMenu(capabilities: MenuCapabilities): MenuDefinition {
  return {
    id: "actions",
    label: "Actions",
    items: [
      command(
        "insert-fragment",
        "Insert Fragment…",
        "actions:insert-fragment",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
        "Ctrl+Alt+I",
      ),
      command(
        "delete-fragment",
        "Delete Restriction Fragment…",
        "actions:delete-fragment",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
      ),
      command(
        "digest-fragments",
        "Digest into Fragments…",
        "enzymes:digest",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "linear-ligation",
        "Linear Ligation…",
        "actions:linear-ligation",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
      ),
      command("pcr", "PCR…", "actions:pcr", capabilities.dnaDocumentOpen, REQUIRES_DNA, "Ctrl+D"),
      command(
        "pcr-overlap",
        "Overlap Extension PCR…",
        "actions:pcr-overlap",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
      ),
      command(
        "mutagenesis",
        "Mutagenesis…",
        "actions:mutagenesis",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
        "Ctrl+J",
      ),
      submenu("gateway", "Gateway Cloning", gatewayMenuItems(capabilities)),
      submenu("gibson", "Gibson Assembly®", [
        command(
          "gibson-insert-fragment",
          "Insert Fragment…",
          "actions:gibson",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "gibson-insert-multi",
          "Insert Multiple Fragments…",
          "actions:gibson-multi",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "gibson-assemble-multi",
          "Assemble Multiple Fragments…",
          "actions:gibson-assemble-multi",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        unavailable("gibson-tutorial", "Tutorial", GIBSON_TUTORIAL_REASON),
      ]),
      command(
        "golden-gate",
        "Golden Gate Assembly — Insert Fragment…",
        "actions:golden-gate",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
      ),
      command(
        "golden-gate-multi",
        "Golden Gate Assembly — Insert Multiple Fragments…",
        "actions:golden-gate-multi",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
      ),
      command(
        "golden-gate-settings",
        "Golden Gate Assembly — Settings…",
        "actions:golden-gate-settings",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
      ),
      unavailable(
        "golden-gate-tutorial",
        "Golden Gate Assembly — Tutorial Video",
        GOLDEN_GATE_TUTORIAL_REASON,
      ),
      submenu("in-fusion", "In-Fusion Cloning", [
        command(
          "in-fusion-insert-fragment",
          "Insert Fragment…",
          "actions:in-fusion",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "in-fusion-insert-multi",
          "Insert Multiple Fragments…",
          "actions:in-fusion-multi",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
      ]),
      submenu("nebuilder", "NEBuilder HiFi DNA Assembly®", [
        command(
          "nebuilder-insert-fragment",
          "Insert Fragment…",
          "actions:nebuilder",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "nebuilder-insert-multi",
          "Insert Multiple Fragments…",
          "actions:nebuilder-multi",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "nebuilder-assemble-multi",
          "Assemble Multiple Fragments…",
          "actions:nebuilder-assemble-multi",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        unavailable("nebuilder-tutorial", "Tutorial Video", NEBUILDER_TUTORIAL_REASON),
      ]),
      submenu("ta-gc", "TA or GC Cloning", [
        command(
          "ta-cloning",
          "TA Cloning…",
          "actions:ta-cloning",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "gc-cloning",
          "GC Cloning…",
          "actions:gc-cloning",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        unavailable("ta-vectors", "TA Vectors", PHYSICAL_CLONING_LIBRARY_REASON),
        unavailable("gc-vectors", "GC Vectors", PHYSICAL_CLONING_LIBRARY_REASON),
        unavailable("ta-gc-tutorial", "Tutorial Video", PHYSICAL_CLONING_LIBRARY_REASON),
      ]),
      submenu("topo", "TOPO Cloning", [
        command(
          "topo-ta-cloning",
          "TA TOPO Cloning…",
          "actions:topo-ta-cloning",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "topo-blunt-cloning",
          "Blunt TOPO Cloning…",
          "actions:topo-blunt-cloning",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        command(
          "topo-directional-cloning",
          "Directional TOPO Cloning…",
          "actions:topo-directional-cloning",
          capabilities.dnaDocumentOpen,
          REQUIRES_DNA,
        ),
        unavailable("topo-tutorial", "Tutorial Video", PHYSICAL_CLONING_LIBRARY_REASON),
      ]),
      unavailable("circularize", "Circularize…", ACTIONS_REASON),
      unavailable("single-stranded", "Convert to Single-Stranded…", ACTIONS_REASON),
      unavailable("anneal-oligos", "Anneal Oligos…", ACTIONS_REASON),
      unavailable("make-rna", "Make RNA…", ACTIONS_REASON),
      unavailable("make-protein", "Make Protein…", ACTIONS_REASON, "Ctrl+K"),
    ],
  };
}
