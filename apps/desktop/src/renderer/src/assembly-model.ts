/**
 * Assembly view model for the desktop renderer (Gibson, In-Fusion and Golden
 * Gate).
 *
 * The science lives in `@slapgene/science`: this module never searches a graph
 * of fragment orientations, never picks overlaps and never assembles a product.
 * It maps the dialog's mode, fragment rows and options into one request per
 * mode (`gibson-assembly`, `in-fusion-assembly`, `golden-gate-assembly`), calls
 * the in-process operation and returns every product the science reports, in
 * the science's documented presentation order.
 *
 * Scope rules the UI owns:
 * - the fragment list order only fixes the indices the `composition` uses; the
 *   join order and orientations are the algorithm's search result;
 * - a fragment draft's topology travels as the parameter's `circular` flag, so
 *   a closed input fragment is modelled exactly as pydna sees it;
 * - the request envelope requires exactly one DNA source input, and the
 *   operation is parameter-complete (it does not read those residues), so the
 *   first draft is sent as the source and an empty linear DNA placeholder is
 *   sent when the list is empty, letting the operation's own
 *   `too-few-fragments` refusal be the stated error;
 * - every refusal is the science diagnostic by code and message, verbatim;
 *   this module never substitutes a blank or guessed product and never
 *   privileges one product over another.
 *
 * Golden Gate adds no second dialog or request shape: the same `AssemblyOutcome`
 * carries its one circular product and the science's warning diagnostics (for
 * a palindromic or repeated overhang). The operation takes the vector and one
 * or more inserts in declared order; the single-insert form keeps the merged
 * slice's `insert` parameter, and two or more inserts travel as the ordered
 * `fragments` list. Overhang adjustment, the fidelity matrix, the
 * PCR-then-digest path, non-Type IIS cuts, multi-enzyme mixes and primer design
 * are named as later slices instead of being approximated. The UI's row
 * orientation is applied by the wizard before the request, so every Golden Gate
 * fragment is sent forward with already-oriented residues.
 *
 * Honest limits of the model:
 * - the science is value-only: no feature remapping onto the product, no
 *   sticky ends beyond the Golden Gate overhang readout;
 * - the Gibson primer design exposes the shared operation's overlap window and
 *   the independent `overlapTmTarget` SnapGene shows beside the primer target;
 *   without that target it keeps the legacy nearest-binding-Tm arm search. The
 *   two regenerate-site boxes pass typed half-site requests to the operation,
 *   which publishes the added bases as `siteExtension`;
 * - the `Also save each PCR product` option can write each PCR product as an
 *   intermediate linear DNA document; the dialog creates no other intermediate
 *   files;
 * - the product order is the science's canonical presentation convention, not
 *   pydna's search order, and the first entry is not the legacy `products[0]`;
 * - Golden Gate fidelity is not predicted: the Potapov 2018 overhang-mispairing
 *   dataset is absent, so no percentage is shown.
 */
import type {
  JsonObject,
  MoleculeDocument,
  Primer,
  ScienceEngine,
  ScienceResult,
  ScienceSequenceInput,
  Timestamp,
} from "@slapgene/core";
import type {
  GibsonCdsPhaseFlag,
  GibsonClippedFeatureWindow,
  GibsonFeatureIdentity,
} from "./annotation-remap";
import { GOLDEN_GATE_SETTINGS_ENZYME_NAMES, type GoldenGateSettings } from "../../shared/ipc";
import {
  ASSEMBLY_DEFAULT_OVERLAP,
  GOLDEN_GATE_DEFAULT_ENZYME,
  GOLDEN_GATE_ENZYMES,
  PRIMER_TM_NA_MILLIMOLAR,
  PRIMER_TM_OLIGO_NANOMOLAR,
  closeSingleFragment,
  createSlapGeneScienceEngine,
  designRequiredOverlappingPrimerPairs,
  goldenGateInsertSummary,
  openEnzymeDefinitions,
  planSharedOverlapArms,
  ScienceHandlerRejection,
  reverseComplement,
  runMeltingTemperature,
  runPrimerBindingSites,
  type GoldenGateAssemblyParameters,
  type GoldenGateEnzyme,
  type GoldenGateInsertSummary,
  type GoldenGateSiteSummary,
  type GibsonAssemblyContribution,
  type GibsonAssemblyJunction,
  type GibsonAssemblyParameters,
  type OverlappingPrimerDesignPair,
  type OverlappingPrimerSharedOverlapArm,
  type OverlappingPrimerSiteRegeneration,
} from "@slapgene/science";
import {
  firstJunctionPolicyViolation,
  type JunctionMatch,
  type JunctionPolicy,
} from "./assembly-junction-policy.js";

/**
 * The SnapGene cloning workflows this dialog exposes. `hifi` is an alias of the
 * Gibson engine with its own overlap window, labels and menu entry, not a
 * second science operation: `gibson-assembly` is the operation that ran.
 */
export type AssemblyMode = "gibson" | "in-fusion" | "golden-gate" | "hifi";

/**
 * Which Actions entry opened the wizard. Both Golden Gate entries open the same
 * mode and operation; the multi-fragment entry starts on the Fragments tab so a
 * second insert can be added without leaving it, while the single-insert entry
 * keeps the Vector-first order the guide shows for that workflow. `assemble` is
 * the vector-free entry: it plans fragments on their own, with no open document
 * standing in as a dummy vector, and closes one fragment through its own terminal
 * repeat (the GP11 single-fragment closure) or two or more into a circle.
 */
export type AssemblyEntry = "single" | "multi" | "assemble";

/** The wizard tab an entry opens on. */
export function assemblyStartTab(entry: AssemblyEntry): "vector" | "fragments" {
  return entry === "single" ? "vector" : "fragments";
}

/** True when the entry assembles fragments without a vector document. */
export function isVectorFreeEntry(entry: AssemblyEntry): boolean {
  return entry === "assemble";
}

/** One row of the frozen mode table. */
interface AssemblyModeInfo {
  readonly mode: AssemblyMode;
  /** Science operation id, also the `science.<operation>.<suffix>` prefix. */
  readonly operation: "gibson-assembly" | "in-fusion-assembly" | "golden-gate-assembly";
  /** Menu action id handled in `App.tsx`. */
  readonly actionId:
    | "actions:gibson"
    | "actions:in-fusion"
    | "actions:golden-gate"
    | "actions:nebuilder"
    | "actions:nebuilder-multi";
  /** Human label matching the menu entry, without the ellipsis. */
  readonly label:
    | "Gibson Assembly"
    | "In-Fusion Cloning"
    | "Golden Gate Assembly"
    | "HiFi DNA Assembly";
  /**
   * The History node prefix the terminal-homology path records, or null when
   * the mode writes its own node (Golden Gate does; In-Fusion's single route
   * writes none and its multi route supplies its prefix through
   * `assemblyHistoryNameOf`).
   */
  readonly historyName: string | null;
  /**
   * The `overlapping-primer-design` overlap window this mode designs with, or
   * null when the mode designs no primers.
   */
  readonly overlap: {
    readonly min: number;
    readonly max: number;
    readonly target: number;
  } | null;
}

/** The one mode table: operation id, menu action id, label and mode-owned data. */
export const ASSEMBLY_MODES: Readonly<Record<AssemblyMode, AssemblyModeInfo>> = Object.freeze({
  gibson: Object.freeze({
    mode: "gibson" as const,
    operation: "gibson-assembly" as const,
    actionId: "actions:gibson" as const,
    label: "Gibson Assembly" as const,
    historyName: "GIBSON ASSEMBLY",
    overlap: Object.freeze({ min: 15, max: 25, target: 20 }),
  }),
  "in-fusion": Object.freeze({
    mode: "in-fusion" as const,
    operation: "in-fusion-assembly" as const,
    actionId: "actions:in-fusion" as const,
    label: "In-Fusion Cloning" as const,
    historyName: null,
    overlap: Object.freeze({ min: 15, max: 25, target: 20 }),
  }),
  "golden-gate": Object.freeze({
    mode: "golden-gate" as const,
    operation: "golden-gate-assembly" as const,
    actionId: "actions:golden-gate" as const,
    label: "Golden Gate Assembly" as const,
    historyName: null,
    overlap: null,
  }),
  hifi: Object.freeze({
    mode: "hifi" as const,
    operation: "gibson-assembly" as const,
    actionId: "actions:nebuilder" as const,
    label: "HiFi DNA Assembly" as const,
    historyName: "HIFI DNA ASSEMBLY",
    overlap: Object.freeze({ min: 15, max: 25, target: 20 }),
  }),
});

/**
 * True when this mode/entry pair runs the shared terminal-homology workflow.
 * In-Fusion joins it only on the multi-fragment entry; its single route keeps
 * the legacy whole/selection/insertion-point path with no History or remap, and
 * no In-Fusion vector-free route exists.
 */
export function usesTerminalHomologyWorkflow(
  mode: AssemblyMode,
  entry: AssemblyEntry = "single",
): boolean {
  return mode === "gibson" || mode === "hifi" || (mode === "in-fusion" && entry === "multi");
}

/**
 * The History node prefix for one mode/entry pair, or null when that entry
 * writes no shared terminal-homology node. Gibson and HiFi keep the mode
 * table's prefixes; In-Fusion multi gets its distinct `IN-FUSION CLONING`.
 */
export function assemblyHistoryNameOf(
  mode: AssemblyMode,
  entry: AssemblyEntry = "single",
): string | null {
  if (mode === "in-fusion") return entry === "multi" ? "IN-FUSION CLONING" : null;
  return ASSEMBLY_MODES[mode].historyName;
}

/**
 * Minimal display disambiguator for ordered parts that share a name: a name
 * that appears more than once gets a 1-based occurrence suffix (`Insert (#1)`,
 * `Insert (#2)`) while unique names stay verbatim. Mirrors the sequence
 * overview's duplicate-name convention; identity logic always keys by
 * occurrence id, never by these labels.
 */
export function disambiguatedDisplayNames(names: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const name of names) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return names.map((name) => {
    if ((counts.get(name) ?? 0) <= 1) return name;
    const occurrence = (seen.get(name) ?? 0) + 1;
    seen.set(name, occurrence);
    return `${name} (#${String(occurrence)})`;
  });
}

/** One label by index, falling back to the raw name only for an impossible miss. */
function disambiguatedAt(labels: readonly string[], index: number, fallback: string): string {
  return labels[index] ?? fallback;
}

/**
 * A fragment row as the dialog holds it. `key` is the stable React list key
 * (the document id for a document row); `residues` are copied verbatim from
 * their source and only the science upper-cases or refuses them.
 */
export interface AssemblyFragmentDraft {
  readonly key: string;
  readonly name: string;
  readonly residues: string;
  readonly topology: "linear" | "circular";
  /**
   * GX4: whether the part reaches the join with physical ends from a direct
   * substrate or from a designed PCR product. Absent means the legacy caller
   * did not declare one, so no extra per-junction constraint applies.
   */
  readonly preparation?: "direct" | "design";
}

/** The dialog options whose defaults match the legacy wrapper. */
export interface AssemblyOptions {
  /** Minimum terminal homology per junction; default 20 (Gibson/In-Fusion). */
  readonly overlap?: number;
  /** Keep only circular products; default true (Gibson/In-Fusion). */
  readonly circular?: boolean;
  /** Golden Gate enzyme; default BsaI. */
  readonly enzyme?: GoldenGateEnzyme;
  /**
   * Golden Gate insert orientation. The wizard normally orients the insert
   * residues itself through `assembly-wizard-model.ts`, so it sends forward.
   */
  readonly insertOrientation?: "forward" | "reverse";
  /**
   * GX4: declared threshold for a junction whose two parts are both direct.
   * Kept separate from `overlap`, the search minimum, so a designed row's
   * shorter tails cannot dilute a direct/direct join's explicit requirement.
   */
  readonly directOverlapMinimum?: number;
}

/**
 * One source fragment in the product, resolved from the science's
 * `{ fragment, orientation }` entry: the draft's name and `+` for the forward
 * strand or `-` for its reverse complement.
 */
export interface AssemblyCompositionView {
  /** The index into the request's ordered fragments, vector first. */
  readonly part: number;
  readonly name: string;
  readonly orientation: "+" | "-";
}

/** One Golden Gate junction in the circular product string. */
export interface AssemblyJunctionView {
  /** 0-based position in the product residues. */
  readonly position: number;
  /** Top-strand junction sequence (the cohesive end). */
  readonly overhang: string;
}

/** A warning diagnostic the science reports while still returning a product. */
export interface AssemblyWarning {
  readonly code: string;
  readonly message: string;
}

/** One product as the dialog lists it; `residues` are the science's verbatim. */
export interface AssemblyProductView {
  readonly residues: string;
  readonly length: number;
  readonly topology: "linear" | "circular";
  /** Source fragments in product order, names resolved from the drafts. */
  readonly composition: readonly AssemblyCompositionView[];
  /** Golden Gate junctions; empty for the terminal-homology modes. */
  readonly junctions: readonly AssemblyJunctionView[];
  /**
   * The terminal-homology science's actual fusion facts, in product order.
   * Absent only for a Golden Gate product or an answer recorded before GP5.
   */
  readonly terminalJunctions?: readonly GibsonAssemblyJunction[];
  /**
   * The terminal-homology science's kept/trimmed source windows, in product
   * order. They place a direct insert that has no designed kept length, so the
   * provenance is read from the science answer instead of being inferred.
   */
  readonly contributions?: readonly GibsonAssemblyContribution[];
}

export type AssemblySuccess = {
  readonly ok: true;
  readonly mode: AssemblyMode;
  /** Every product, in the science's documented presentation order. */
  readonly products: readonly AssemblyProductView[];
  /**
   * The science's product count before a caller filtered the list to the
   * products the declared rows can express. Absent when `products` is already
   * the science's list, so the UI can say what was returned and what it kept
   * instead of presenting a filtered subset as the whole answer.
   */
  readonly returnedProductCount?: number;
  /** Non-fatal science diagnostics (for example a palindromic overhang). */
  readonly warnings: readonly AssemblyWarning[];
};

export type AssemblyFailure = {
  readonly ok: false;
  readonly mode: AssemblyMode;
  /** Science diagnostic code, verbatim (e.g. `science.gibson-assembly.no-product`). */
  readonly code: string;
  /** Science diagnostic message, verbatim. */
  readonly message: string;
};

export type AssemblyOutcome = AssemblySuccess | AssemblyFailure;

/** A fragment parsed from pasted text; the caller assigns the stable key. */
export type AssemblyPasteSuccess = {
  readonly ok: true;
  readonly draft: AssemblyFragmentDraft;
};

export type AssemblyPasteFailure = {
  readonly ok: false;
  /** Named model refusal, e.g. `assembly.paste.non-iupac`. */
  readonly code: string;
  readonly message: string;
};

export type AssemblyPasteOutcome = AssemblyPasteSuccess | AssemblyPasteFailure;

/** IUPAC DNA letters, copied from core's alphabet for the paste refusal text. */
const DNA_IUPAC_LETTERS = "ACGTRYSWKMBDHVN";

let sharedEngine: ScienceEngine | null = null;

/** The one in-process science engine the renderer uses; no IPC boundary. */
export function assemblyScienceEngine(): ScienceEngine {
  if (sharedEngine === null) {
    sharedEngine = createSlapGeneScienceEngine();
  }
  return sharedEngine;
}

/** One fragment row from an open document; residues are copied verbatim. */
export function draftFromDocument(document: MoleculeDocument): AssemblyFragmentDraft {
  return {
    key: document.documentId,
    name: document.name,
    residues: document.residues,
    topology: document.topology,
  };
}

/** The blank row a fresh pasted slot starts from before the user pastes. */
export function emptyAssemblyDraft(key: string): AssemblyFragmentDraft {
  return { key, name: "Pasted fragment", residues: "", topology: "linear" };
}

function pasteFailure(code: string, message: string): AssemblyPasteFailure {
  return { ok: false, code, message };
}

/**
 * Parse pasted text into a fragment row: every whitespace character is removed
 * (pastes arrive with newlines and indent), the rest is upper-cased, and
 * anything that is not an IUPAC DNA letter is refused by name with its
 * position. No character is ever silently dropped, so a stray FASTA header or
 * a protein paste surfaces as its own offending character.
 *
 * The stable key is the caller's (the dialog numbers its paste rows); the
 * default is empty, and the row name defaults to `Pasted fragment`.
 */
export function parsePastedFragment(
  text: string,
  options: { readonly key?: string; readonly name?: string } = {},
): AssemblyPasteOutcome {
  const compact = text.replace(/\s/gu, "").toUpperCase();
  if (compact.length === 0) {
    return pasteFailure(
      "assembly.paste.empty",
      "The pasted text has no sequence characters; paste at least one DNA residue",
    );
  }
  for (let index = 0; index < compact.length; index += 1) {
    const residue = compact.charAt(index);
    if (!DNA_IUPAC_LETTERS.includes(residue)) {
      return pasteFailure(
        "assembly.paste.non-iupac",
        `Pasted text contains ${JSON.stringify(residue)} at position ${String(
          index,
        )}; only IUPAC DNA letters (${DNA_IUPAC_LETTERS}) are accepted, and no character is dropped to hide it`,
      );
    }
  }
  return {
    ok: true,
    draft: {
      key: options.key ?? "",
      name: options.name ?? "Pasted fragment",
      residues: compact,
      topology: "linear",
    },
  };
}

/**
 * Build the operation parameters. Overlap and circular keep the legacy
 * wrapper's defaults (20 and true) when the dialog supplies nothing, and each
 * draft's topology becomes its `circular` flag exactly as pydna sees it.
 */
export function buildAssemblyParameters(
  drafts: readonly AssemblyFragmentDraft[],
  options: AssemblyOptions = {},
): GibsonAssemblyParameters {
  return {
    fragments: drafts.map((draft) => ({
      residues: draft.residues,
      circular: draft.topology === "circular",
    })),
    overlap: options.overlap ?? ASSEMBLY_DEFAULT_OVERLAP,
    circular: options.circular ?? true,
  };
}

/**
 * The Golden Gate request for the merged single-insert form. The vector and
 * insert are two parameter values because the core envelope admits one `inputs`
 * sequence; the insert's orientation is a science parameter, and the product is
 * always circular.
 */
export function buildGoldenGateParameters(
  vector: AssemblyFragmentDraft,
  insert: AssemblyFragmentDraft,
  options: AssemblyOptions = {},
): GoldenGateAssemblyParameters {
  return {
    enzyme: options.enzyme ?? GOLDEN_GATE_DEFAULT_ENZYME,
    vector: { residues: vector.residues, topology: vector.topology },
    insert: { residues: insert.residues, topology: insert.topology },
    insertOrientation: options.insertOrientation ?? "forward",
    circular: true,
  };
}

/**
 * The Golden Gate request for one or more inserts in declared order. The
 * wizard's rows arrive already oriented (each row's Orientation control is
 * applied through the science reverse-complement helper before the request),
 * so every entry is sent forward; the list order is the product order.
 */
export function buildGoldenGateFragmentsParameters(
  vector: AssemblyFragmentDraft,
  inserts: readonly AssemblyFragmentDraft[],
  options: AssemblyOptions = {},
): GoldenGateAssemblyParameters {
  return {
    enzyme: options.enzyme ?? GOLDEN_GATE_DEFAULT_ENZYME,
    vector: { residues: vector.residues, topology: vector.topology },
    fragments: inserts.map((insert) => ({
      residues: insert.residues,
      topology: insert.topology,
    })),
    circular: true,
  };
}

/** One enzyme as the Vector tab lists it, with the arrow the guide draws. */
export interface GoldenGateEnzymeOption {
  readonly name: GoldenGateEnzyme;
  readonly site: string;
  readonly cutFwd: number;
  readonly cutRev: number;
  readonly overhangLength: number;
  /** For example `GGTCTC(N)↓NNNN`, the recognition site plus its cut arrow. */
  readonly recognition: string;
}

/**
 * `site(N… )↓N…`: the bases between the recognition site and the top nick, the
 * arrow, then the cohesive-end length. This is a display string; every number
 * comes from the science's enzyme table.
 */
export function goldenGateRecognitionText(enzyme: {
  readonly site: string;
  readonly cutFwd: number;
  readonly cutRev: number;
}): string {
  const leader = Math.max(enzyme.cutFwd - enzyme.site.length, 0);
  const overhang = Math.max(enzyme.cutRev - enzyme.cutFwd, 0);
  return `${enzyme.site}(${"N".repeat(leader)})↓${"N".repeat(overhang)}`;
}

/** The documented Golden Gate enzyme list, in menu order, with display text. */
export const GOLDEN_GATE_ENZYME_OPTIONS: readonly GoldenGateEnzymeOption[] = Object.freeze(
  GOLDEN_GATE_ENZYMES.map((enzyme) =>
    Object.freeze({
      name: enzyme.name as GoldenGateEnzyme,
      site: enzyme.site,
      cutFwd: enzyme.cutFwd,
      cutRev: enzyme.cutRev,
      overhangLength: enzyme.cutRev - enzyme.cutFwd,
      recognition: goldenGateRecognitionText(enzyme),
    }),
  ),
);

/** The selected enzyme's option, or null for a name outside the table. */
export function goldenGateEnzymeOption(name: string): GoldenGateEnzymeOption | null {
  return GOLDEN_GATE_ENZYME_OPTIONS.find((entry) => entry.name === name) ?? null;
}

/**
 * The enzyme names the Golden Gate picker offers for the stored preferences:
 * the enabled subset when the user chose to use that set when simulating, and
 * all nine supported enzymes otherwise.
 */
export function goldenGateActiveEnzymeNames(
  settings: GoldenGateSettings,
): readonly GoldenGateEnzyme[] {
  return settings.chooseSetWhenSimulating
    ? settings.enabledEnzymes
    : GOLDEN_GATE_SETTINGS_ENZYME_NAMES;
}

/** The stored default when it is enabled, otherwise the first enabled enzyme. */
export function goldenGateSeedEnzyme(settings: GoldenGateSettings): GoldenGateEnzyme {
  if (settings.enabledEnzymes.includes(settings.defaultEnzyme)) return settings.defaultEnzyme;
  return settings.enabledEnzymes[0] ?? GOLDEN_GATE_DEFAULT_ENZYME;
}

/**
 * Keep the wizard's current enzyme while the settings still allow it; when a
 * saved setting disables it, replace it with the seeded default.
 */
export function goldenGateRetainedEnzyme(
  current: GoldenGateEnzyme,
  settings: GoldenGateSettings,
): GoldenGateEnzyme {
  return goldenGateActiveEnzymeNames(settings).includes(current)
    ? current
    : goldenGateSeedEnzyme(settings);
}

/**
 * The curated restriction catalogue in menu order, as the Gibson Vector tab's
 * enzyme selectors list it. The names are the science catalogue's own; the
 * cut positions are computed by `vectorInsertionSites` in the wizard model.
 */
export const RESTRICTION_ENZYME_NAMES: readonly string[] = Object.freeze(
  openEnzymeDefinitions().map((enzyme) => enzyme.name),
);

/** The three Vector-tab digestion choices the guide shows. */
export type GoldenGateDigestChoice = "digest" | "pcr-then-digest" | "other-enzymes";

export interface GoldenGateDigestOption {
  readonly id: GoldenGateDigestChoice;
  readonly label: string;
  readonly available: boolean;
  readonly reason: { readonly code: string; readonly message: string } | null;
}

/**
 * Only `Digest with <enzyme>` is implemented. The other two choices are named,
 * selectable refusals with a one-line reason so the dialog never implies the
 * slice supports them. The refusal codes use the science prefix because the
 * same limits are enforced by the handler when no site is present.
 */
export function goldenGateDigestOptions(enzyme: string): readonly GoldenGateDigestOption[] {
  return [
    {
      id: "digest",
      label: `Digest with ${enzyme}`,
      available: true,
      reason: null,
    },
    {
      id: "pcr-then-digest",
      label: `Run PCR and then digest with ${enzyme}`,
      available: false,
      reason: {
        code: "science.golden-gate-assembly.pcr-then-digest-unsupported",
        message:
          "Building the Type IIS sites by PCR needs primer design; the PCR-then-digest path is a later G07 slice and is not implemented here.",
      },
    },
    {
      id: "other-enzymes",
      label: "Digest with other enzymes",
      available: false,
      reason: {
        code: "science.golden-gate-assembly.non-type-iis-cut-unsupported",
        message:
          "Cutting the vector with non-Type IIS enzymes and adding overhangs is a later G07 slice; this slice digests with the selected Type IIS enzyme only.",
      },
    },
  ];
}

/** The refusal for an unavailable digestion choice, or null for `digest`. */
export function goldenGateDigestRefusal(
  choice: GoldenGateDigestChoice,
  enzyme: string,
): { readonly code: string; readonly message: string } | null {
  return goldenGateDigestOptions(enzyme).find((option) => option.id === choice)?.reason ?? null;
}

/** The Product tab's fidelity statement; no percentage is ever invented. */
export const GOLDEN_GATE_FIDELITY_NOTICE =
  "Assembly Fidelity is not predicted. The Potapov 2018 overhang-mispairing dataset is not part of this build, so no percentage is shown and no fidelity model is invented.";

/**
 * The Vector tab's "Region to replace" line from the science's site summary.
 * The guide reads site positions, not cut positions, so the display is the two
 * 1-based recognition-site starts and the distance between them.
 */
export function describeGoldenGateRegion(
  summary: GoldenGateSiteSummary,
  enzyme: string,
): string | null {
  if (!summary.ok) {
    return `Region to replace unavailable (${summary.code}): ${summary.message}`;
  }
  if (summary.region === null) {
    return `Region to replace unavailable: the vector has ${String(
      summary.sites.length,
    )} ${enzyme} site${summary.sites.length === 1 ? "" : "s"}; Golden Gate needs exactly two.`;
  }
  return `Region to replace ${enzyme} (${String(
    summary.region.start + 1,
  )})—${enzyme} (${String(summary.region.end + 1)}) · ${String(summary.region.length)} bp`;
}

/** The Fragment tab's overhang blocks from the science's insert summary. */
export function describeGoldenGateInsertOverhangs(
  summary: GoldenGateInsertSummary,
  enzyme: string,
): string | null {
  if (!summary.ok) {
    return `Overhangs unavailable (${summary.code}): ${summary.message}`;
  }
  return `Overhangs for ${enzyme}: ${summary.left}/${summary.leftComplement} and ${summary.right}/${summary.rightComplement} · kept piece ${String(
    summary.pieceLength,
  )} bp`;
}

/** One planned insert row as the Fragments and Product tabs report it. */
export interface GoldenGateFragmentInput {
  /** The row's stable key, so a report can be matched back to its row. */
  readonly rowKey: string;
  readonly name: string;
  /** The planned residues, already oriented by the row's control. */
  readonly residues: string;
  readonly topology: "linear" | "circular";
  readonly orientation: "+" | "-";
}

/**
 * One insert's ordered contribution: its length, its own kept piece and the
 * two overhang blocks the guide draws on either side of it. Every number comes
 * from the science's insert summary; a summary refusal is reported verbatim
 * instead of a guessed overhang.
 */
export interface GoldenGateFragmentReport {
  readonly rowKey: string;
  readonly name: string;
  readonly length: number;
  readonly topology: "linear" | "circular";
  readonly orientation: "+" | "-";
  readonly left: string | null;
  readonly right: string | null;
  readonly pieceStart: number | null;
  readonly pieceEnd: number | null;
  readonly pieceLength: number | null;
  /** The guide's overhang line, or the science's refusal text. */
  readonly overhangText: string;
  /** The science summary refusal, when the row cannot be cut as an insert. */
  readonly error: { readonly code: string; readonly message: string } | null;
}

/**
 * Build the ordered insert reports for the Fragments and Product tabs. The list
 * order is the declared fragment order, which is also the product order.
 */
export function goldenGateFragmentReports(
  fragments: readonly GoldenGateFragmentInput[],
  enzyme: string,
): readonly GoldenGateFragmentReport[] {
  return fragments.map((fragment) => {
    const summary = goldenGateInsertSummary(fragment.residues, enzyme, fragment.topology);
    if (!summary.ok) {
      return {
        rowKey: fragment.rowKey,
        name: fragment.name,
        length: fragment.residues.length,
        topology: fragment.topology,
        orientation: fragment.orientation,
        left: null,
        right: null,
        pieceStart: null,
        pieceEnd: null,
        pieceLength: null,
        overhangText: `Overhangs unavailable (${summary.code}): ${summary.message}`,
        error: { code: summary.code, message: summary.message },
      };
    }
    return {
      rowKey: fragment.rowKey,
      name: fragment.name,
      length: fragment.residues.length,
      topology: fragment.topology,
      orientation: fragment.orientation,
      left: summary.left,
      right: summary.right,
      pieceStart: summary.pieceStart,
      pieceEnd: summary.pieceEnd,
      pieceLength: summary.pieceLength,
      overhangText:
        describeGoldenGateInsertOverhangs(summary, enzyme) ??
        `Overhangs for ${enzyme}: ${summary.left} and ${summary.right}`,
      error: null,
    };
  });
}

/** One junction of the circular product, named by the pieces it joins. */
export interface GoldenGateJunctionReadout {
  /** 0-based position in the product residues. */
  readonly position: number;
  /** Top-strand cohesive end at the junction. */
  readonly overhang: string;
  readonly leftName: string;
  readonly rightName: string;
}

/**
 * Name the pieces on either side of every product junction. The operation
 * reports one junction per piece at that piece's start, so junction `i` joins
 * the piece that ends there (the previous piece, wrapping from the last
 * fragment back to the vector) to piece `i`, which starts there.
 */
export function goldenGateJunctionReadouts(
  junctions: readonly AssemblyJunctionView[],
  composition: readonly Pick<AssemblyCompositionView, "name" | "orientation">[],
): readonly GoldenGateJunctionReadout[] {
  const count = composition.length;
  return junctions.map((junction, index) => {
    const piece = count === 0 ? undefined : composition[index % count];
    const previous = count === 0 ? undefined : composition[(index - 1 + count) % count];
    return {
      position: junction.position,
      overhang: junction.overhang,
      leftName: previous?.name ?? "the vector",
      rightName: piece?.name ?? `piece ${String(index + 1)}`,
    };
  });
}

/** One insert of the created document's `GOLDEN GATE ASSEMBLY` event. */
export interface GoldenGateInsertCreation {
  readonly name: string;
  readonly orientation: "forward" | "reverse";
  /** The insert's kept piece in its source coordinates, when resolved. */
  readonly piece: {
    readonly pieceStart: number;
    readonly pieceEnd: number;
    readonly pieceLength: number;
  } | null;
  /** The insert's two cohesive ends, when the science resolved them. */
  readonly overhangs: { readonly left: string; readonly right: string } | null;
}

/** The values the created document's one Golden Gate creation event records. */
/**
 * Which of the run's products the user chose. Recorded in the History node
 * only when the operation returned several, so a single-product run keeps the
 * node it had before product selection existed.
 */
export interface AssemblyProductSelection {
  readonly index: number;
  readonly count: number;
}

export interface GoldenGateCreationInput {
  readonly enzyme: GoldenGateEnzyme;
  readonly vectorName: string;
  readonly vectorRegion: {
    readonly start: number;
    readonly end: number;
    readonly length: number;
  } | null;
  /** Every insert in declared order; one entry keeps the single-insert shape. */
  readonly inserts: readonly GoldenGateInsertCreation[];
  readonly productLength: number;
  readonly productSelection?: AssemblyProductSelection;
}

/** The one History node the create seam records for a Golden Gate product. */
export interface GoldenGateCreation {
  readonly label: string;
  readonly parameters: JsonObject;
}

/** `Insert <enzyme> (start)—(end)`, numbered when there is more than one. */
function goldenGateInsertText(
  insert: GoldenGateInsertCreation,
  index: number,
  count: number,
  enzyme: GoldenGateEnzyme,
): string {
  const prefix = count === 1 ? "Insert" : `Insert ${String(index + 1)}`;
  if (insert.piece === null) {
    return `${prefix} ${enzyme} (unresolved)`;
  }
  return `${prefix} ${enzyme} (${String(insert.piece.pieceStart + 1)})—${enzyme} (${String(
    insert.piece.pieceEnd,
  )})`;
}

/** The piece coordinates one insert records, or nothing when unresolved. */
function goldenGateInsertCoordinates(insert: GoldenGateInsertCreation): JsonObject {
  return insert.piece === null
    ? {}
    : {
        start: insert.piece.pieceStart,
        end: insert.piece.pieceEnd,
        length: insert.piece.pieceLength,
      };
}

/**
 * The `creation` node that seeds one `GOLDEN GATE ASSEMBLY` History event.
 *
 * The main process relabels its root event from this label and parameters (see
 * `apps/desktop/src/main/document-service.ts`), so the new document has exactly
 * one creation event rather than an `Initial` event plus a derived one. The
 * explicit creation seam is the shape the delete-fragment and ligation
 * workflows already use. Coordinates are the guide's 1-based
 * replacement/insert positions; a value the run did not resolve is omitted
 * rather than guessed. One insert keeps the merged slice's `insert` object; two
 * or more record the ordered `fragments` list.
 */
export function goldenGateCreation(input: GoldenGateCreationInput): GoldenGateCreation {
  const replace =
    input.vectorRegion === null
      ? `Replace ${input.enzyme} region (unresolved)`
      : `Replace ${input.enzyme} (${String(
          input.vectorRegion.start + 1,
        )})—${input.enzyme} (${String(input.vectorRegion.end + 1)})`;
  const insertTexts = input.inserts.map((insert, index) =>
    goldenGateInsertText(insert, index, input.inserts.length, input.enzyme),
  );
  const insertLabels = disambiguatedDisplayNames(input.inserts.map((insert) => insert.name));
  const labeledInserts = input.inserts.map((insert, index) => ({
    ...insert,
    name: insertLabels[index] ?? insert.name,
  }));
  const label = `GOLDEN GATE ASSEMBLY: ${replace}, ${insertTexts.join(", ")} · ${String(
    input.productLength,
  )} bp`;
  const vector: JsonObject = {
    name: input.vectorName,
    ...(input.vectorRegion === null
      ? {}
      : {
          replace: {
            start: input.vectorRegion.start,
            end: input.vectorRegion.end,
            length: input.vectorRegion.length,
          },
        }),
  };
  const single = labeledInserts.length === 1 ? labeledInserts[0] : undefined;
  const inserts: JsonObject =
    single === undefined
      ? {
          fragments: labeledInserts.map((insert) => ({
            name: insert.name,
            orientation: insert.orientation,
            ...goldenGateInsertCoordinates(insert),
            ...(insert.overhangs === null ? {} : { overhangs: insert.overhangs }),
          })),
        }
      : {
          insert: {
            name: single.name,
            orientation: single.orientation,
            ...goldenGateInsertCoordinates(single),
          },
          ...(single.overhangs === null ? {} : { overhangs: single.overhangs }),
        };
  const productSelection =
    input.productSelection === undefined || input.productSelection.count < 2
      ? {}
      : {
          product: {
            index: input.productSelection.index,
            count: input.productSelection.count,
          },
        };
  const parameters: JsonObject = {
    operation: "golden-gate-assembly",
    enzyme: input.enzyme,
    vector,
    ...inserts,
    length: input.productLength,
    fidelity: "not-predicted",
    ...productSelection,
  };
  return { label, parameters };
}

/**
 * The overlap-length strategy in `Choose Overlapping PCR Primers…`. The guide
 * offers a fixed 40-base overlap or a 15-25 base overlap whose length is
 * chosen in that window. The 15-25 mode passes the independent
 * `overlapTmTarget` (the guide's default 50 °C), so the operation scores each
 * candidate arm against that target. Without one the science keeps its legacy
 * nearest-binding-Tm search.
 */
export type PrimerOverlapMode = "fixed40" | "tm";

/**
 * The one resolved overlap policy shared by primer design and junction
 * validation. `mode: "fixed"` asks for exactly `targetLength` bases; `mode:
 * "range"` lets the science choose inside `[min, max]` against its own duplex
 * target. Both modes are built from the caller's request, never from a second
 * copy of the mode's numbers.
 */
export interface ResolvedOverlapPolicy {
  readonly mode: "fixed" | "range";
  readonly min: number;
  readonly max: number;
  readonly targetLength: number;
}

export interface PrimerDesignOptions {
  /** Binding Tm target for the primers; the guide's default is 60 °C. */
  readonly targetTmCelsius?: number;
  /** Independent overlap-duplex target for the 15-25 bp search (default 50 °C). */
  readonly overlapTmTarget?: number;
  /**
   * The overlap window this design searches. The wizard passes the mode's own
   * row so the numbers are owned by the mode, not by this function; a caller
   * that omits it keeps the documented 15-25 bp window.
   */
  readonly overlapWindow?: {
    readonly min: number;
    readonly max: number;
    readonly target: number;
  };
  readonly overlapMode: PrimerOverlapMode;
  /**
   * Requested fixed homology length for `fixed40`, default 40. A positive whole
   * number of bases; an invalid value is refused by name before the science is
   * called, and a length a neighbour cannot supply is refused by the science.
   */
  readonly fixedOverlapLength?: number;
  /**
   * Ask the science to mark the designed oligos 5' phosphorylated. Optional
   * synthesis metadata only: the parameter never changes a tail, an overlap or
   * the assembled residues, and it is forwarded only when true.
   */
  readonly phosphorylate5Prime?: boolean;
  readonly circularAssembly?: boolean;
  /** GX5: a requested shared-junction target rather than a per-primer arm. */
  readonly overlapSemantics?: "v1-arm" | "v2-shared";
  /**
   * Restriction half-sites to restore in the design, passed to
   * `overlapping-primer-design` unchanged. The wizard derives each request from
   * the science site search; this layer never interprets or re-derives one.
   */
  readonly regenerateSites?: readonly OverlappingPrimerSiteRegeneration[];
  /**
   * GX3: the draft indexes that actually need PCR pairs. Absent keeps the
   * legacy whole-request design; a supplied list emits pairs only for those
   * parts while neighbour homology still comes from every draft.
   */
  readonly requiredTargets?: readonly number[];
}

/** One designed primer as the dialog shows it. */
export interface AssemblyPrimerView {
  readonly name: string;
  readonly sequence: string;
  readonly bindingRegion: string;
  readonly tail: string;
  /**
   * Restriction half-site bases appended between the tail and the binding
   * region by `overlapping-primer-design`; empty when the pair restores no
   * site. It is published so the row can show the bases that changed the
   * product instead of folding them into the tail.
   */
  readonly siteExtension: string;
  readonly overlapLength: number;
  /**
   * Annealing-duplex Tm of `bindingRegion`, from the science output; null when
   * the nearest-neighbour model cannot evaluate the region (an ambiguity code).
   */
  readonly tmCelsius: number | null;
  /**
   * Annealing-duplex Tm of the 5' homology tail. A designed pair publishes it
   * from `overlapping-primer-design`'s `overlapTmCelsius`; an edited pair
   * re-measures the typed tail with the same model (null when the tail is
   * shorter than two bases).
   */
  readonly overlapTmCelsius: number | null;
  readonly gcPercent: number;
  /**
   * 0-based half-open footprint on the template top strand when the science
   * resolved one; null when the pair was typed and its footprint is ambiguous.
   */
  readonly bindingStart: number | null;
  readonly bindingEnd: number | null;
  /**
   * The science's optional 5' phosphorylation request for this oligo. Absent
   * means unrecorded (treated as false); a designed pair publishes the value
   * `overlapping-primer-design` returned, and an edited pair keeps the value it
   * was designed with. It is synthesis metadata and never a molecular change.
   */
  readonly phosphorylated5Prime?: boolean | undefined;
}

export interface AssemblyPrimerPairView {
  readonly forward: AssemblyPrimerView;
  readonly reverse: AssemblyPrimerView;
}

type PrimerDesignOutcome =
  | {
      readonly ok: true;
      readonly pairs: readonly AssemblyPrimerPairView[];
      /** Draft indexes the returned pairs answer, when targets were filtered. */
      readonly targetIndexes?: readonly number[];
      /**
       * V2 only: the shared terminal length actually achieved at each required
       * part's physical junctions, from the verified allocator. Reported beside
       * the request so a 40 bp request is never relabelled as an 80 bp result.
       */
      readonly achievedShared?: readonly {
        readonly fragmentIndex: number;
        readonly achieved: number;
      }[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * One edited pair revalidated against its template: the science's amplicon plus
 * the recomputed view of both primers, or the operation's refusal.
 */
export type PrimerEditOutcome =
  | {
      readonly ok: true;
      readonly pair: AssemblyPrimerPairView;
      readonly amplicon: { readonly residues: string; readonly length: number };
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

interface OverlappingPrimerOutputValue {
  readonly primers: readonly OverlappingPrimerDesignPair[];
}

function overlappingPrimerOutput(
  result: Extract<ScienceResult, { status: "ok" }>,
): OverlappingPrimerOutputValue | null {
  const value = result.outputs[0]?.value as unknown as OverlappingPrimerOutputValue | undefined;
  if (value === undefined || !Array.isArray(value.primers)) return null;
  return value;
}

/**
 * The Tm of a hand-edited 5' tail. A designed pair takes
 * `overlapping-primer-design`'s published `overlapTmCelsius`; only an edited
 * pair, which no design produced, is re-measured, and it uses the shared
 * nearest-neighbour model at the same primer conditions. A tail shorter than
 * the model's two-base floor has no Tm and is reported as unavailable instead
 * of a fabricated number.
 */
function tailTemperature(tail: string): number | null {
  if (tail.length < 2) return null;
  try {
    const { celsius } = runMeltingTemperature(
      {
        naMillimolar: PRIMER_TM_NA_MILLIMOLAR,
        oligoNanomolar: PRIMER_TM_OLIGO_NANOMOLAR,
      },
      [
        {
          kind: "sequence",
          molecule: "dna",
          topology: "linear",
          strandedness: "single",
          residues: tail,
        },
      ],
    );
    return celsius;
  } catch {
    return null;
  }
}

function primerView(
  primer: OverlappingPrimerDesignPair["forward"],
  input: ScienceSequenceInput,
): AssemblyPrimerView {
  // Reason: the workbench displays binding-region GC for both designed and
  // edited primers. Science's designed `gcPercent` is full-oligo GC, so the
  // view reads the same published binding-site measurement the edited path
  // uses instead of mixing two scopes for one binding site.
  const site = bindingSiteMeasurement(primer.bindingRegion, input);
  return {
    name: primer.name,
    sequence: primer.sequence,
    bindingRegion: primer.bindingRegion,
    tail: primer.tail,
    siteExtension: primer.siteExtension ?? "",
    overlapLength: primer.overlapLength,
    tmCelsius: primer.tmCelsius,
    // The science's 0 sentinel means the tail has no measurable duplex (empty
    // or one base); the view reports that as unavailable, not as 0 °C.
    overlapTmCelsius: primer.overlapLength < 2 ? null : primer.overlapTmCelsius,
    gcPercent: site?.gcPercent ?? 0,
    bindingStart: primer.bindingStart,
    bindingEnd: primer.bindingEnd,
    phosphorylated5Prime: primer.phosphorylated5Prime,
  };
}

function primerPairView(
  pair: OverlappingPrimerDesignPair,
  inputs: readonly ScienceSequenceInput[],
): { readonly forward: AssemblyPrimerView; readonly reverse: AssemblyPrimerView } {
  const input = inputs[pair.index];
  if (input === undefined) {
    throw new Error(
      `overlapping-primer-design returned pair index ${String(pair.index)} outside its inputs`,
    );
  }
  return {
    forward: primerView(pair.forward, input),
    reverse: primerView(pair.reverse, input),
  };
}

function draftSequenceInput(draft: AssemblyFragmentDraft): ScienceSequenceInput {
  return {
    kind: "sequence",
    molecule: "dna",
    topology: draft.topology,
    strandedness: "double",
    residues: draft.residues,
  };
}

/** The named, pre-science refusal for a fixed length that is not a base count. */
const INVALID_FIXED_LENGTH_CODE = "assembly.overlap-policy.invalid-fixed-length";

class InvalidFixedOverlapLengthError extends Error {
  readonly code = INVALID_FIXED_LENGTH_CODE;

  constructor(length: number) {
    super(`fixedOverlapLength (${String(length)}) must be a positive whole number of bases`);
  }
}

/**
 * Resolve the caller's overlap request once, from one set of numbers.
 *
 * The fixed mode asks the science for exactly the requested length (`40` when
 * none is given); the range mode forwards the supplied window or the documented
 * 15/25/20 default and lets the science search it against the separate duplex
 * Tm target. An unsupported fixed length is refused here, before a science
 * call can turn it into a silent truncation or a fractional arm.
 */
export function resolveOverlapPolicy(options: PrimerDesignOptions): ResolvedOverlapPolicy {
  if (options.overlapMode === "fixed40") {
    const length = options.fixedOverlapLength ?? 40;
    if (!Number.isSafeInteger(length) || length <= 0) {
      throw new InvalidFixedOverlapLengthError(length);
    }
    return { mode: "fixed", min: length, max: length, targetLength: length };
  }
  const window = options.overlapWindow ?? { min: 15, max: 25, target: 20 };
  return { mode: "range", min: window.min, max: window.max, targetLength: window.target };
}

/**
 * Design one primer pair per ordered part with `overlapping-primer-design`.
 * The caller passes the vector first and each fragment on the strand the
 * assembly uses, exactly as the legacy `design_overlapping_primers` expects;
 * the fragment pair at index `i` carries the vector/neighbour tails. The
 * operation is the only place a tail is chosen: this function maps its output
 * and measures each tail's Tm, never trimming or extending a primer itself.
 */
interface V2SharedAllocation {
  readonly sharedArms: readonly OverlappingPrimerSharedOverlapArm[];
  readonly achievedShared: readonly {
    readonly fragmentIndex: number;
    readonly achieved: number;
  }[];
}

/**
 * Allocate the requested shared terminal length over every physical junction of
 * one filtered design, or `undefined` for a legacy v1 request. The allocator's
 * named refusals propagate to the caller's catch; no silent v1 fallback occurs.
 */
function v2SharedAllocation(
  options: PrimerDesignOptions,
  inputs: readonly ScienceSequenceInput[],
): V2SharedAllocation | undefined {
  if (options.overlapSemantics !== "v2-shared" || options.requiredTargets === undefined) {
    return undefined;
  }
  const allocations = planSharedOverlapArms({
    fragments: inputs.map((input) => input.residues),
    requiredIndices: options.requiredTargets,
    requestedShared: options.fixedOverlapLength ?? 40,
    ...((options.circularAssembly ?? true) ? { circular: true } : { topology: "linear" as const }),
  });
  return {
    sharedArms: allocations.map(({ fragmentIndex, forwardArm, reverseArm }) => ({
      fragmentIndex,
      forwardArm,
      reverseArm,
    })),
    achievedShared: allocations.map(({ fragmentIndex, achievedShared: achieved }) => ({
      fragmentIndex,
      achieved,
    })),
  };
}

/** Named refusal when v2 shared semantics cannot run for the resolved policy. */
function v2SharedPolicyRefusal(
  options: PrimerDesignOptions,
  policy: ResolvedOverlapPolicy,
): PrimerDesignOutcome | null {
  if (options.overlapSemantics !== "v2-shared") return null;
  if (options.requiredTargets === undefined || options.requiredTargets.length === 0) {
    return {
      ok: false,
      code: "assembly.overlap.shared-requires-pcr-targets",
      message:
        "Shared overlap per junction requires at least one PCR target; direct fragments cannot supply shared arms",
    };
  }
  if (policy.mode !== "fixed") {
    return {
      ok: false,
      code: "assembly.overlap.shared-range-unsupported",
      message:
        "Shared overlap per junction requires a fixed overlap length; the range/Tm overlap policy is not supported for shared semantics yet",
    };
  }
  return null;
}

/** Design only the requested PCR targets, with v2 shared arms when requested. */
function designRequiredOverlappingPrimersForTargets(
  options: PrimerDesignOptions,
  target: number,
  policy: ResolvedOverlapPolicy,
  inputs: readonly ScienceSequenceInput[],
): PrimerDesignOutcome | null {
  const requiredTargets = options.requiredTargets;
  if (requiredTargets === undefined) return null;
  // V2 activation: allocate the requested shared terminal length over every
  // physical junction and hand the resulting exact per-part arms to science.
  // A v1 request keeps the legacy window path byte-for-byte. The allocator's
  // named refusals flow through the same catch below, so an infeasible target
  // is never silently reinterpreted as per-primer arms.
  try {
    const v2 = v2SharedAllocation(options, inputs);
    // GX3: the operation authority still chooses every tail. Only the list of
    // emitted pairs is filtered, and it is filtered before the science runs so
    // an unused direct row cannot refuse a viable short insert.
    const output = designRequiredOverlappingPrimerPairs(
      {
        ...primerDesignParameters(options, target, policy),
        ...(v2 === undefined ? {} : { sharedOverlapArms: v2.sharedArms }),
      },
      inputs,
      requiredTargets,
    );
    return {
      ok: true,
      pairs: output.primers.map((pair) => primerPairView(pair, inputs)),
      targetIndexes: [...requiredTargets],
      ...(v2 === undefined ? {} : { achievedShared: v2.achievedShared }),
    };
  } catch (error) {
    if (error instanceof ScienceHandlerRejection) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
}

export async function designOverlappingPrimers(
  engine: ScienceEngine,
  drafts: readonly AssemblyFragmentDraft[],
  options: PrimerDesignOptions,
): Promise<PrimerDesignOutcome> {
  const target = options.targetTmCelsius ?? 60;
  let policy: ResolvedOverlapPolicy;
  try {
    policy = resolveOverlapPolicy(options);
  } catch (error) {
    if (error instanceof InvalidFixedOverlapLengthError) {
      return { ok: false, code: error.code, message: error.message };
    }
    throw error;
  }
  const policyRefusal = v2SharedPolicyRefusal(options, policy);
  if (policyRefusal !== null) return policyRefusal;
  const inputs = drafts.map(draftSequenceInput);
  const targeted = designRequiredOverlappingPrimersForTargets(options, target, policy, inputs);
  if (targeted !== null) return targeted;
  const operation = "overlapping-primer-design";
  const result = await engine.run({
    schemaVersion: 1,
    requestId: `${operation}-view`,
    operation,
    capabilityVersion: capabilityVersion(engine, operation),
    parameters: primerDesignParameters(options, target, policy),
    inputs,
  });
  if (result.status !== "ok") {
    return { ok: false, ...failureFrom(result) };
  }
  const output = overlappingPrimerOutput(result);
  if (output === null) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: `The ${operation} operation returned no primer list`,
    };
  }
  return {
    ok: true,
    pairs: output.primers.map((pair) => primerPairView(pair, inputs)),
  };
}

/**
 * The operation's overlap window, derived only from the resolved policy. The
 * duplex-Tm search runs for the range mode and stays off for the fixed mode;
 * the numbers themselves have exactly one source, `resolveOverlapPolicy`.
 */
function overlapWindowFor(policy: ResolvedOverlapPolicy): {
  readonly min: number;
  readonly max: number;
  readonly targetLength: number;
  readonly matchOverlapTm: boolean;
} {
  return {
    min: policy.min,
    max: policy.max,
    targetLength: policy.targetLength,
    matchOverlapTm: policy.mode === "range",
  };
}

/** The operation parameters for the design controls. */
function primerDesignParameters(
  options: PrimerDesignOptions,
  target: number,
  policy: ResolvedOverlapPolicy,
): JsonObject {
  const overlap = overlapWindowFor(policy);
  return {
    bindingTmMin: target - 2,
    bindingTmTarget: target,
    bindingTmMax: target + 2,
    overlapLengthMin: overlap.min,
    overlapLengthMax: overlap.max,
    overlapLengthTarget: overlap.targetLength,
    matchOverlapTm: overlap.matchOverlapTm,
    ...(policy.mode === "range" && options.overlapTmTarget !== undefined
      ? { overlapTmTarget: options.overlapTmTarget }
      : {}),
    // Optional synthesis metadata: forwarded only when asked for, so the
    // science default (false) and legacy requests stay byte-identical.
    ...(options.phosphorylate5Prime === true ? { phosphorylate5Prime: true } : {}),
    circularAssembly: options.circularAssembly ?? true,
    ...(options.regenerateSites === undefined || options.regenerateSites.length === 0
      ? {}
      : { regenerateSites: options.regenerateSites }),
  };
}

/** A primer pair reduced to the sequences `pcr-amplification` needs. */
export interface PrimerSequencePair {
  readonly forward: string;
  readonly reverse: string;
}

export interface AmpliconAnnealing {
  readonly bindingStart: number;
  readonly bindingEnd: number;
  readonly tailLength: number;
}

export type AmpliconOutcome =
  | {
      readonly ok: true;
      readonly residues: string;
      readonly length: number;
      readonly annealing: {
        readonly forward: AmpliconAnnealing;
        readonly reverse: AmpliconAnnealing;
      } | null;
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

interface PcrOutputValue {
  readonly product: string;
  readonly length: number;
  readonly annealing?: {
    readonly forward: AmpliconAnnealing;
    readonly reverse: AmpliconAnnealing;
  };
}

function pcrOutputValue(result: Extract<ScienceResult, { status: "ok" }>): PcrOutputValue | null {
  const value = result.outputs[0]?.value as unknown as PcrOutputValue | undefined;
  if (value === undefined || typeof value.product !== "string") return null;
  return value;
}

/**
 * Amplify one template with a designed pair through `pcr-amplification`. A
 * fragment template is linear; a circular vector stays circular so the pair's
 * span may run through the origin. The product string is the science's,
 * including both 5' tails.
 */
export async function amplifyWithPrimers(
  engine: ScienceEngine,
  template: AssemblyFragmentDraft,
  pair: PrimerSequencePair,
  circular: boolean,
): Promise<AmpliconOutcome> {
  const operation = "pcr-amplification";
  const result = await engine.run({
    schemaVersion: 1,
    requestId: `${operation}-view`,
    operation,
    capabilityVersion: capabilityVersion(engine, operation),
    parameters: {
      forwardPrimer: pair.forward,
      reversePrimer: pair.reverse,
      circular,
    },
    inputs: [draftSequenceInput(template)],
  });
  if (result.status !== "ok") {
    return { ok: false, ...failureFrom(result) };
  }
  const output = pcrOutputValue(result);
  if (output === null) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: `The ${operation} operation returned no PCR product`,
    };
  }
  return {
    ok: true,
    residues: output.product,
    length: output.product.length,
    annealing: output.annealing ?? null,
  };
}

/**
 * One typed or edited primer pair revalidated against its template.
 *
 * The dialog owns the rows; this function owns the science. It amplifies the
 * pair through `pcr-amplification`, so an invalid pair is the operation's own
 * named refusal (never a silent revert to the designed pair), and it reads the
 * binding footprint and Tm from the same outputs the design publishes:
 *
 * - the operation resolves each primer's anneal, so its `tailLength` is the
 *   exact boundary between the 5' tail and the 3' binding region;
 * - a pair with at least one tail reports both footprints (`bindingStart` /
 *   `bindingEnd` on the template top strand);
 * - `primer-binding-sites` measures the binding region's Tm, or reports no Tm
 *   when the nearest-neighbour model cannot evaluate it (an ambiguity code).
 *   The full primer is measured only when neither primer has a tail, because
 *   then the whole primer is the footprint.
 */
/** One primer annealed by the operation, as the view builder reads it. */
interface AnnealedPrimer {
  readonly sequence: string;
  readonly tailLength: number;
  readonly bindingStart: number | null;
  readonly bindingEnd: number | null;
}

/** The binding-region Tm and GC the primer-binding search reports, if any. */
function bindingSiteMeasurement(
  bindingRegion: string,
  input: ReturnType<typeof draftSequenceInput>,
): { readonly tm: number | null; readonly gcPercent: number } | null {
  if (bindingRegion.length === 0) return null;
  try {
    const sites = runPrimerBindingSites({ primer: bindingRegion }, [input]).sites;
    const first = sites[0];
    return first === undefined ? null : { tm: first.tm, gcPercent: first.gcPercent };
  } catch {
    // Reason: a binding region the model cannot read (an IUPAC ambiguity
    // code, an empty string) has no Tm; the operation already accepted the
    // pair, so the honest answer is "no Tm", not a refusal of the pair.
    return null;
  }
}

/** One annealed primer reduced to the view row the dialog shows. */
function annealedPrimerView(
  annealed: AnnealedPrimer,
  input: ReturnType<typeof draftSequenceInput>,
): AssemblyPrimerView {
  const bindingRegion = annealed.sequence.slice(annealed.tailLength);
  const tail = annealed.sequence.slice(0, annealed.tailLength);
  const site = bindingSiteMeasurement(bindingRegion, input);
  return {
    name: "",
    sequence: annealed.sequence,
    bindingRegion,
    tail,
    // A hand-typed pair carries no half-site request, so it restores none.
    siteExtension: "",
    overlapLength: tail.length,
    tmCelsius: site?.tm ?? null,
    overlapTmCelsius: tailTemperature(tail),
    gcPercent: site?.gcPercent ?? 0,
    bindingStart: annealed.bindingStart,
    bindingEnd: annealed.bindingEnd,
    // A revalidation reads a sequence, not a synthesis request; the caller
    // keeps the designed flag, so an edit never invents phosphorylation.
    phosphorylated5Prime: false,
  };
}

/** The span of a full-length primer when the search resolves exactly one site. */
function fullPrimerSpan(
  sequence: string,
  input: ReturnType<typeof draftSequenceInput>,
): { readonly start: number; readonly end: number } | null {
  try {
    const sites = runPrimerBindingSites({ primer: sequence }, [input]).sites;
    const only = sites.length === 1 ? sites[0] : undefined;
    return only === undefined ? null : { start: only.start, end: only.end };
  } catch {
    return null;
  }
}

/** The anneal input for one primer, falling back to its full-length footprint. */
function annealInputFor(
  sequence: string,
  site: AmpliconAnnealing | null,
  input: ReturnType<typeof draftSequenceInput>,
): AnnealedPrimer {
  const span = site === null ? fullPrimerSpan(sequence, input) : null;
  return {
    sequence,
    tailLength: site?.tailLength ?? 0,
    bindingStart: bindingStartOf(site, span),
    bindingEnd: bindingEndOf(site, span),
  };
}

/** The operation's binding start, then the full-primer footprint's, then none. */
function bindingStartOf(
  site: AmpliconAnnealing | null,
  span: { readonly start: number; readonly end: number } | null,
): number | null {
  return site?.bindingStart ?? span?.start ?? null;
}

/** The operation's binding end, then the full-primer footprint's, then none. */
function bindingEndOf(
  site: AmpliconAnnealing | null,
  span: { readonly start: number; readonly end: number } | null,
): number | null {
  return site?.bindingEnd ?? span?.end ?? null;
}

export async function revalidatePrimerPair(
  engine: ScienceEngine,
  template: AssemblyFragmentDraft,
  pair: PrimerSequencePair,
  circular: boolean,
): Promise<PrimerEditOutcome> {
  const amplified = await amplifyWithPrimers(engine, template, pair, circular);
  if (!amplified.ok) return amplified;
  const input = draftSequenceInput(template);
  const annealing = amplified.annealing;
  const forward = annealedPrimerView(
    annealInputFor(pair.forward, annealing?.forward ?? null, input),
    input,
  );
  const reverse = annealedPrimerView(
    annealInputFor(pair.reverse, annealing?.reverse ?? null, input),
    input,
  );
  return {
    ok: true,
    pair: { forward, reverse },
    amplicon: { residues: amplified.residues, length: amplified.length },
  };
}

/** The vector PCR pair and its full-length amplicon, from `pcr-primer-design`. */ export interface VectorPrimerDesign {
  readonly forward: {
    readonly name: string;
    readonly sequence: string;
    readonly bindingStart: number;
    readonly bindingEnd: number;
    readonly tmCelsius: number;
    /** G/C percentage the science published for the binding region. */
    readonly gcPercent: number;
  };
  readonly reverse: {
    readonly name: string;
    readonly sequence: string;
    readonly bindingStart: number;
    readonly bindingEnd: number;
    readonly tmCelsius: number;
    readonly gcPercent: number;
  };
  readonly amplicon: { readonly residues: string; readonly length: number };
  /** The annealing target the pair was designed against, when known. */
  readonly targetTmCelsius?: number;
  /** True when the pair fell back to the nearest candidate instead of an exact target hit. */
  readonly bestEffort?: boolean;
}

export type VectorPrimerOutcome =
  | { readonly ok: true; readonly design: VectorPrimerDesign }
  | { readonly ok: false; readonly code: string; readonly message: string };

interface PcrPrimerDesignPrimerValue {
  readonly sequence: string;
  readonly bindingStart: number;
  readonly bindingEnd: number;
  readonly tmCelsius: number;
  readonly gcPercent: number;
}

interface PcrPrimerDesignOutputValue {
  readonly forward: PcrPrimerDesignPrimerValue;
  readonly reverse: PcrPrimerDesignPrimerValue;
  readonly ampliconLength: number;
  readonly bestEffort: boolean;
}

function pcrPrimerDesignOutput(
  result: Extract<ScienceResult, { status: "ok" }>,
): PcrPrimerDesignOutputValue | null {
  const value = result.outputs[0]?.value as unknown as PcrPrimerDesignOutputValue | undefined;
  if (value === undefined || typeof value.forward?.sequence !== "string") return null;
  return value;
}

/**
 * The Vector tab's `Linearize by PCR` path: design the flanking pair without
 * Gibson extensions (`pcr-primer-design`) and amplify the vector through the
 * origin (`pcr-amplification`, circular input). The pair is the vector's own,
 * so the fragment pairs still carry every homology tail.
 */
export async function designVectorPrimers(
  engine: ScienceEngine,
  vector: AssemblyFragmentDraft,
  targetTmCelsius: number,
): Promise<VectorPrimerOutcome> {
  const operation = "pcr-primer-design";
  const result = await engine.run({
    schemaVersion: 1,
    requestId: `${operation}-view`,
    operation,
    capabilityVersion: capabilityVersion(engine, operation),
    parameters: { targetTmCelsius },
    inputs: [draftSequenceInput(vector)],
  });
  if (result.status !== "ok") {
    return { ok: false, ...failureFrom(result) };
  }
  const output = pcrPrimerDesignOutput(result);
  if (output === null) {
    return {
      ok: false,
      code: "science.invalid-output",
      message: `The ${operation} operation returned no primer pair`,
    };
  }
  const amplified = await amplifyWithPrimers(
    engine,
    vector,
    { forward: output.forward.sequence, reverse: output.reverse.sequence },
    vector.topology === "circular",
  );
  if (!amplified.ok) return amplified;
  return {
    ok: true,
    design: {
      forward: {
        name: "vector_forward",
        sequence: output.forward.sequence,
        bindingStart: output.forward.bindingStart,
        bindingEnd: output.forward.bindingEnd,
        tmCelsius: output.forward.tmCelsius,
        gcPercent: output.forward.gcPercent,
      },
      reverse: {
        name: "vector_reverse",
        sequence: output.reverse.sequence,
        bindingStart: output.reverse.bindingStart,
        bindingEnd: output.reverse.bindingEnd,
        tmCelsius: output.reverse.tmCelsius,
        gcPercent: output.reverse.gcPercent,
      },
      amplicon: { residues: amplified.residues, length: amplified.length },
    },
  };
}

/** One junction overlap the designed pair creates. */
/** One designed pair's two tails, in forward-then-reverse order. */
export interface GibsonPairOverlap {
  readonly side: "forward" | "reverse";
  readonly length: number;
  readonly tmCelsius: number | null;
  readonly sequence: string;
}

/** One junction's designed overlap, attributed to the part that carries it. */
export interface GibsonJunctionCallout {
  /** The part whose tail forms this junction. */
  readonly partName: string;
  readonly side: "forward" | "reverse";
  readonly length: number;
  readonly tmCelsius: number | null;
  readonly sequence: string;
}

/**
 * The two designed tails of one pair: the fragment's forward tail to the
 * upstream neighbour and its reverse tail to the downstream one. A direct
 * fragment has no designed pair and therefore no callout; nothing is guessed
 * from the product sequence.
 */
export function gibsonPairOverlaps(
  pair: AssemblyPrimerPairView | null,
): readonly GibsonPairOverlap[] {
  if (pair === null) return [];
  return [
    {
      side: "forward",
      length: pair.forward.tail.length,
      tmCelsius: pair.forward.overlapTmCelsius,
      sequence: pair.forward.tail,
    },
    {
      side: "reverse",
      length: pair.reverse.tail.length,
      tmCelsius: pair.reverse.overlapTmCelsius,
      sequence: pair.reverse.tail,
    },
  ];
}

/**
 * One callout per junction, in the planned order the science assembles.
 *
 * A boundary `left -> right` is carried by `right`'s forward tail, the homology
 * copied from `left`'s downstream end; the circular closure is carried by the
 * last part's reverse tail. A part without a designed pair contributes no
 * callout, so an all-direct assembly shows none rather than an empty one. With
 * the single insert this is exactly `[insert.forward, insert.reverse]`, which
 * keeps the shipped callout order; a linear product has no closure, so it
 * stops at the last internal boundary.
 */
export function gibsonJunctionCallouts(
  parts: readonly {
    readonly name: string;
    readonly pair: AssemblyPrimerPairView | null;
  }[],
  circular = true,
): readonly GibsonJunctionCallout[] {
  if (parts.length < 2) return [];
  const labels = disambiguatedDisplayNames(parts.map((part) => part.name));
  const callouts: GibsonJunctionCallout[] = [];
  for (let index = 1; index < parts.length; index += 1) {
    const part = parts[index];
    if (part === undefined || part.pair === null) continue;
    callouts.push({
      partName: disambiguatedAt(labels, index, part.name),
      side: "forward",
      length: part.pair.forward.tail.length,
      tmCelsius: part.pair.forward.overlapTmCelsius,
      sequence: part.pair.forward.tail,
    });
  }
  const last = parts[parts.length - 1];
  if (circular && last !== undefined && last.pair !== null) {
    callouts.push({
      partName: disambiguatedAt(labels, parts.length - 1, last.name),
      side: "reverse",
      length: last.pair.reverse.tail.length,
      tmCelsius: last.pair.reverse.overlapTmCelsius,
      sequence: last.pair.reverse.tail,
    });
  }
  return callouts;
}

/** `15 bp Tm 52 °C`, or `15 bp Tm unavailable` when the tail is too short. */
export function gibsonOverlapCalloutText(callout: {
  readonly length: number;
  readonly tmCelsius: number | null;
}): string {
  if (callout.tmCelsius === null) {
    return `${String(callout.length)} bp Tm unavailable`;
  }
  return `${String(callout.length)} bp Tm ${String(Math.round(callout.tmCelsius))} °C`;
}

/** One restriction half-site a designed fragment pair restored. */
export interface GibsonRegeneratedSite {
  /** The site label as the Vector tab showed it, e.g. `SmaI (64)`. */
  readonly site: string;
  readonly primer: "forward" | "reverse";
  /** The bases the operation inserted between the tail and the binding region. */
  readonly addedBases: string;
}

/** One synthesized oligo, with the annealing facts a caller may record. */
export interface GibsonCreationPrimer {
  readonly name: string;
  readonly sequence: string;
  /**
   * The annealing-duplex Tm the science actually achieved. Absent for a pair
   * recorded before this field existed, so old History nodes still read.
   */
  readonly annealingTmCelsius?: number;
}

/** One insert of the created document's one `GIBSON ASSEMBLY` event. */
export interface GibsonFragmentCreation {
  readonly name: string;
  readonly orientation: "forward" | "reverse";
  /** The fragment's source region (0-based half-open), when resolved. */
  readonly region: { readonly start: number; readonly end: number; readonly length: number } | null;
  /** The PCR product's length when the row was a template; null for direct. */
  readonly ampliconLength: number | null;
  readonly primers: {
    readonly forward: GibsonCreationPrimer;
    readonly reverse: GibsonCreationPrimer;
  } | null;
  /**
   * The annealing target the pair was designed against, when the caller knew
   * it. Absent keeps a pre-GP1 History node byte-compatible.
   */
  readonly targetTmCelsius?: number;
  /**
   * True when the pair fell back to the nearest candidate instead of an exact
   * target hit. The science reports this per pair, so it is recorded once.
   */
  readonly bestEffort?: boolean;
  readonly overlaps: readonly { readonly length: number; readonly tmCelsius: number | null }[];
  /** The split restriction sites this pair rebuilt, when any. */
  readonly regeneratedSites?: readonly GibsonRegeneratedSite[];
}

/** The values the created document's one Gibson creation event records. */
export interface GibsonCreationInput {
  readonly vectorName: string;
  /**
   * True for the vector-free entry: the product was assembled from fragments
   * alone, so the History node records no vector and its label names none.
   */
  readonly vectorFree?: boolean;
  /**
   * The History node prefix. Defaults to `GIBSON ASSEMBLY`; the HiFi mode
   * passes its own row's `HIFI DNA ASSEMBLY` and In-Fusion multi passes its
   * `IN-FUSION CLONING`, so Gibson's bytes are unchanged.
   */
  readonly historyName?: string;
  /**
   * The operation id the History parameters record. Defaults to
   * `gibson-assembly`; In-Fusion multi records `in-fusion-assembly`.
   */
  readonly operation?: "gibson-assembly" | "in-fusion-assembly";
  readonly vectorLinearization: "restriction" | "pcr" | "direct" | "replace-region";
  readonly enzyme: string | null;
  /** The chosen `Site of insertion`, when restriction mode was used. */
  readonly site: { readonly label: string; readonly cut: number } | null;
  readonly vectorRegion: {
    readonly start: number;
    readonly end: number;
    readonly length: number;
  } | null;
  /**
   * The 0-based original-frame position the PCR path linearised the circular
   * vector at; null for a linear vector or a non-PCR path.
   */
  readonly pcrJunction?: number | null;
  /** The vector PCR pair when the vector was also amplified without extensions. */
  readonly vectorPrimers: {
    readonly forward: GibsonCreationPrimer;
    readonly reverse: GibsonCreationPrimer;
    readonly ampliconLength: number;
    /** The annealing target the vector pair was designed against, when known. */
    readonly targetTmCelsius?: number;
    /** True when the vector pair fell back rather than hitting the target exactly. */
    readonly bestEffort?: boolean;
  } | null;
  readonly fragments: readonly GibsonFragmentCreation[];
  readonly productLength: number;
  readonly productSelection?: AssemblyProductSelection;
  /**
   * The product's provenance, one entry per source. Only a composition the
   * wizard can place (the planned vector followed by one forward insert) has
   * spans; an unknown composition records none.
   */
  readonly sources?: readonly GibsonProductSource[];
  /**
   * Source features the product deliberately does not carry, with the reason.
   * Recorded in the History parameters so an exclusion is inspectable and
   * survives save/reopen instead of being silently dropped.
   */
  readonly excludedFeatures?: readonly {
    readonly name: string;
    readonly role: "vector" | "insert";
    /** The planned part the feature came from, when the caller named it. */
    readonly partName?: string;
    readonly reason: "outside-window" | "unknown-window";
  }[];
  /**
   * Source features the product carries only in part, with the junction that
   * clipped them. Recorded in the History parameters so a clipped annotation is
   * inspectable and survives save/reopen instead of looking intact in the
   * History record.
   */
  readonly partialFeatures?: readonly {
    readonly name: string;
    readonly role: "vector" | "insert";
    /** The planned part the feature came from, when the caller named it. */
    readonly partName?: string;
    readonly reason: "crosses-junction" | "segment-outside-window";
  }[];
  /**
   * Occurrence-scoped identity of every feature the product carries. Additive:
   * an older node has none, and the same source used twice records two entries.
   */
  readonly featureIdentities?: readonly GibsonFeatureIdentity[];
  /** Surviving product windows of every clipped feature, in product order. */
  readonly clippedFeatures?: readonly GibsonClippedFeatureWindow[];
  /** Clipped CDS features whose translation frame was affected. */
  readonly cdsPhaseFlags?: readonly GibsonCdsPhaseFlag[];
}

/**
 * One source's contribution to the product.
 *
 * `productSpan` is the 0-based half-open window the source occupies on the
 * product, written at creation from the planned part lengths and the science's
 * product length. The History legend reads it; nothing derives it again from
 * the product string.
 */
export interface GibsonProductSource {
  readonly name: string;
  readonly role: "vector" | "insert";
  readonly documentId: string;
  /** The source molecule's full length. */
  readonly length: number;
  readonly productSpan: { readonly start: number; readonly end: number };
}

/** The one History node the create seam records for a Gibson product. */
export interface GibsonCreation {
  readonly label: string;
  readonly parameters: JsonObject;
}

/**
 * The `creation` node that seeds one terminal-homology History event, prefixed
 * `GIBSON ASSEMBLY: ` or the mode's own `historyName`. The main process relabels
 * its root event from this label and parameters, so the new document has
 * exactly one creation event rather than an `Initial` event plus a derived
 * one. A template row records its PCR pair and amplified region inside the same
 * node: the History surface is not duplicated, and the label reads
 * `Insert at SmaI (691), Overlap and insert 1..752 (PCR Amplify 97..816)` like
 * the guide.
 */
export function gibsonCreation(input: GibsonCreationInput): GibsonCreation {
  const controls = restrictionFields(input);
  const fragmentLabels = disambiguatedDisplayNames(
    input.fragments.map((fragment) => fragment.name),
  );
  const labeledFragments = input.fragments.map((fragment, index) => ({
    ...fragment,
    name: fragmentLabels[index] ?? fragment.name,
  }));
  const fragmentTexts = labeledFragments.map((fragment, index) =>
    fragmentText(fragment, index, labeledFragments.length),
  );
  // A vector-free product has no vector clause to name; the fragments are the
  // whole composition.
  const siteText =
    input.vectorFree === true
      ? ""
      : `${gibsonSiteText(input, controls.site, controls.vectorRegion)}, `;
  const label = `${input.historyName ?? "GIBSON ASSEMBLY"}: ${siteText}${fragmentTexts.join(", ")}${gibsonPcrText(input)} · ${String(
    input.productLength,
  )} bp`;
  const pcrEntries = labeledFragments.filter((fragment) => fragment.primers !== null).map(pcrEntry);
  return {
    label,
    parameters: gibsonParameters(input, controls, pcrEntries, labeledFragments),
  };
}

/** The restriction-derived fields that apply to the linearisation that ran. */
interface GibsonRestrictionFields {
  readonly enzyme: GibsonCreationInput["enzyme"];
  readonly site: GibsonCreationInput["site"];
  readonly vectorRegion: GibsonCreationInput["vectorRegion"];
}

/**
 * The Vector tab keeps the restriction controls in state when another
 * linearisation mode is chosen; the History node must describe the path that
 * actually ran, so enzyme, site and replaced region exist only for
 * `restriction`.
 */
function restrictionFields(input: GibsonCreationInput): GibsonRestrictionFields {
  const restriction = input.vectorLinearization === "restriction";
  const replacement = restriction || input.vectorLinearization === "replace-region";
  return {
    enzyme: restriction ? input.enzyme : null,
    site: restriction ? input.site : null,
    vectorRegion: replacement ? input.vectorRegion : null,
  };
}

/** Where the insert lands, in the words the guide's History label uses. */
function gibsonSiteText(
  input: GibsonCreationInput,
  site: GibsonCreationInput["site"],
  vectorRegion: GibsonCreationInput["vectorRegion"],
): string {
  if (site !== null) return `Insert at ${site.label}`;
  if (vectorRegion !== null) {
    return `Replace vector region ${String(vectorRegion.start + 1)}..${String(vectorRegion.end)}`;
  }
  if (input.vectorLinearization !== "pcr") return "Insert into the vector";
  const junction = input.pcrJunction;
  if (junction !== undefined && junction !== null) {
    return `Insert into the PCR-linearized vector at ${String(junction + 1)}`;
  }
  return "Insert into the PCR-linearized vector";
}

/** The source span one fragment contributes, as the label states it. */
function fragmentSpanText(fragment: GibsonFragmentCreation): string {
  if (fragment.ampliconLength !== null) {
    return `1..${String(keptInsertLength(fragment))}`;
  }
  if (fragment.region === null) return "unresolved";
  return `${String(fragment.region.start + 1)}..${String(fragment.region.end)}`;
}

/** One fragment's clause in the History label. */
function fragmentText(fragment: GibsonFragmentCreation, index: number, total: number): string {
  const span = fragmentSpanText(fragment);
  const prefix = total === 1 ? "" : `Fragment ${String(index + 1)} `;
  return `${prefix}Overlap and insert ${span}`;
}

/** The PCR amplify clauses for every templated fragment. */
function gibsonPcrText(input: GibsonCreationInput): string {
  return input.fragments
    .filter((fragment) => fragment.primers !== null)
    .flatMap((fragment) =>
      fragment.region === null
        ? []
        : [` (PCR Amplify ${String(fragment.region.start + 1)}..${String(fragment.region.end)})`],
    )
    .join("");
}

/** One region as the parameters record it. */
function regionParameter(region: {
  readonly start: number;
  readonly end: number;
  readonly length: number;
}): JsonObject {
  return { start: region.start, end: region.end, length: region.length };
}

/**
 * One primer as the History parameters record it. The achieved annealing Tm is
 * additive: a record from before GP1 has only `name` and `sequence`, and this
 * function emits exactly those keys when no Tm was recorded.
 */
function primerParameter(primer: GibsonCreationPrimer): JsonObject {
  return {
    name: primer.name,
    sequence: primer.sequence,
    ...(primer.annealingTmCelsius === undefined
      ? {}
      : { annealingTmCelsius: primer.annealingTmCelsius }),
  };
}

/** The requested target and best-effort signal, present only when recorded. */
function designParameters(design: {
  readonly targetTmCelsius?: number;
  readonly bestEffort?: boolean;
}): JsonObject {
  return {
    ...(design.targetTmCelsius === undefined ? {} : { targetTmCelsius: design.targetTmCelsius }),
    ...(design.bestEffort === undefined ? {} : { bestEffort: design.bestEffort }),
  };
}

/** The vector entry of the Gibson parameters. */
function vectorParameters(
  input: GibsonCreationInput,
  controls: GibsonRestrictionFields,
): JsonObject {
  const junction = input.pcrJunction;
  const vectorPrimers = input.vectorPrimers;
  return {
    name: input.vectorName,
    linearization: input.vectorLinearization,
    ...(controls.enzyme === null ? {} : { enzyme: controls.enzyme }),
    ...(controls.site === null ? {} : { site: controls.site }),
    ...(input.vectorLinearization === "pcr" && junction !== undefined && junction !== null
      ? { junction: { position: junction } }
      : {}),
    ...(controls.vectorRegion === null ? {} : { replace: regionParameter(controls.vectorRegion) }),
    ...(vectorPrimers === null
      ? {}
      : {
          pcr: {
            primers: {
              forward: primerParameter(vectorPrimers.forward),
              reverse: primerParameter(vectorPrimers.reverse),
            },
            length: vectorPrimers.ampliconLength,
            ...designParameters(vectorPrimers),
          },
        }),
  };
}

/** One fragment entry of the Gibson parameters. */
function fragmentParameters(fragment: GibsonFragmentCreation): JsonObject {
  const regenerated = fragment.regeneratedSites;
  return {
    name: fragment.name,
    orientation: fragment.orientation,
    ...(fragment.region === null ? {} : { region: regionParameter(fragment.region) }),
    ...(fragment.ampliconLength === null ? {} : { amplicon: { length: fragment.ampliconLength } }),
    ...(fragment.primers === null
      ? {}
      : {
          primers: {
            forward: primerParameter(fragment.primers.forward),
            reverse: primerParameter(fragment.primers.reverse),
          },
        }),
    ...designParameters(fragment),
    ...(fragment.overlaps.length === 0
      ? {}
      : {
          overlaps: fragment.overlaps.map((overlap) => ({
            length: overlap.length,
            ...(overlap.tmCelsius === null ? {} : { tmCelsius: overlap.tmCelsius }),
          })),
        }),
    ...(regenerated === undefined || regenerated.length === 0
      ? {}
      : {
          regeneratedSites: regenerated.map((entry) => ({
            site: entry.site,
            primer: entry.primer,
            addedBases: entry.addedBases,
          })),
        }),
  };
}

/** One templated fragment's `pcr`/`pcrs` entry. */
function pcrEntry(fragment: GibsonFragmentCreation): JsonObject {
  return {
    template: fragment.name,
    ...(fragment.region === null ? {} : { region: regionParameter(fragment.region) }),
    ...(fragment.primers === null
      ? {}
      : {
          primers: {
            forward: primerParameter(fragment.primers.forward),
            reverse: primerParameter(fragment.primers.reverse),
          },
        }),
    ...designParameters(fragment),
  };
}

/** The `product` field, present only when the caller selected one of several. */
function productSelectionField(input: GibsonCreationInput): JsonObject {
  const selection = input.productSelection;
  if (selection === undefined || selection.count < 2) return {};
  return { product: { index: selection.index, count: selection.count } };
}

/** The `sources` field, present only when the caller recorded spans. */
function sourcesField(input: GibsonCreationInput): JsonObject {
  const sources = input.sources;
  if (sources === undefined || sources.length === 0) return {};
  const labels = disambiguatedDisplayNames(sources.map((source) => source.name));
  return {
    sources: sources.map((source, index) => ({
      name: labels[index] ?? source.name,
      role: source.role,
      documentId: source.documentId,
      length: source.length,
      productSpan: {
        start: source.productSpan.start,
        end: source.productSpan.end,
      },
    })),
  };
}

/** The `excludedFeatures` field, present only when a feature was left out. */
function excludedFeaturesField(input: GibsonCreationInput): JsonObject {
  const excluded = input.excludedFeatures;
  if (excluded === undefined || excluded.length === 0) return {};
  return {
    excludedFeatures: excluded.map((entry) => ({
      name: entry.name,
      role: entry.role,
      ...(entry.partName === undefined ? {} : { partName: entry.partName }),
      reason: entry.reason,
    })),
  };
}

/** The `partialFeatures` field, present only when a feature was clipped. */
function partialFeaturesField(input: GibsonCreationInput): JsonObject {
  const partial = input.partialFeatures;
  if (partial === undefined || partial.length === 0) return {};
  return {
    partialFeatures: partial.map((entry) => ({
      name: entry.name,
      role: entry.role,
      ...(entry.partName === undefined ? {} : { partName: entry.partName }),
      reason: entry.reason,
    })),
  };
}

/**
 * The occurrence-scoped identity of every placed feature.
 *
 * Recorded so a repeated source's two copies stay distinguishable after
 * save/reopen: the id embeds the part occurrence, and the display name never
 * takes part in matching.
 */
function featureIdentitiesField(input: GibsonCreationInput): JsonObject {
  const identities = input.featureIdentities;
  if (identities === undefined || identities.length === 0) return {};
  return {
    featureIdentities: identities.map((entry) => ({
      occurrenceId: entry.occurrenceId,
      role: entry.role,
      documentId: entry.documentId,
      sourceFeatureId: entry.sourceFeatureId,
      name: entry.name,
      productFeatureId: entry.productFeatureId,
    })),
  };
}

/** The surviving product windows of every clipped feature, with its phase flag. */
function clippedFeaturesField(input: GibsonCreationInput): JsonObject {
  const clipped = input.clippedFeatures;
  if (clipped === undefined || clipped.length === 0) return {};
  return {
    clippedFeatures: clipped.map((entry) => ({
      ...(entry.occurrenceId === undefined ? {} : { occurrenceId: entry.occurrenceId }),
      role: entry.role,
      documentId: entry.documentId,
      featureId: entry.featureId,
      productFeatureId: entry.productFeatureId,
      name: entry.name,
      reason: entry.reason,
      windows: entry.windows.map((window) => ({ start: window.start, end: window.end })),
      ...(entry.cdsPhase === undefined ? {} : { cdsPhase: cdsPhaseField(entry.cdsPhase) }),
    })),
  };
}

/** One clipped CDS's translation-frame report. */
function cdsPhaseField(flag: GibsonCdsPhaseFlag): JsonObject {
  return {
    occurrenceId: flag.occurrenceId,
    role: flag.role,
    documentId: flag.documentId,
    featureId: flag.featureId,
    productFeatureId: flag.productFeatureId,
    name: flag.name,
    codonStart: flag.codonStart,
    lostLeadingBases: flag.lostLeadingBases,
    survivingCodonStart: flag.survivingCodonStart,
    phaseAligned: flag.phaseAligned,
    fullTranslationValid: flag.fullTranslationValid,
  };
}

/** Every clipped CDS whose frame was affected, present only when any exists. */
function cdsFlagsField(input: GibsonCreationInput): JsonObject {
  const flags = input.cdsPhaseFlags;
  if (flags === undefined || flags.length === 0) return {};
  return { cdsPhaseFlags: flags.map(cdsPhaseField) };
}

/** The parameters the one terminal-homology History node carries. */
function gibsonParameters(
  input: GibsonCreationInput,
  controls: GibsonRestrictionFields,
  pcrEntries: readonly JsonObject[],
  fragments: readonly GibsonFragmentCreation[] = input.fragments,
): JsonObject {
  // The single-insert node keeps its shipped `pcr` shape; a multi-fragment node
  // records one entry per amplified fragment under `pcrs`.
  const pcr = pcrEntries.length === 1 ? (pcrEntries[0] ?? null) : null;
  const pcrs = pcrEntries.length > 1 ? pcrEntries : null;
  return {
    operation: input.operation ?? "gibson-assembly",
    // A vector-free circle has no vector document to record; the fragments
    // carry the whole composition.
    vector: input.vectorFree === true ? null : vectorParameters(input, controls),
    fragments: fragments.map(fragmentParameters),
    ...(pcr === null ? {} : { pcr }),
    ...(pcrs === null ? {} : { pcrs }),
    length: input.productLength,
    ...productSelectionField(input),
    ...sourcesField(input),
    ...excludedFeaturesField(input),
    ...partialFeaturesField(input),
    ...featureIdentitiesField(input),
    ...clippedFeaturesField(input),
    ...cdsFlagsField(input),
  };
}

/**
 * The kept insert length a template row contributes to the product.
 *
 * The amplicon is the designed region plus the two 5' tails; the tails are the
 * junction homology and are trimmed away, so the kept length is the region plus
 * any restriction half sites the pair restored. Using the amplicon length would
 * claim the tails were inserted; using the source part length would miss the
 * restored bases.
 */
function keptInsertLength(fragment: GibsonFragmentCreation): number {
  if (fragment.region === null) {
    return fragment.ampliconLength ?? 0;
  }
  const restored = (fragment.regeneratedSites ?? []).reduce(
    (sum, site) => sum + site.addedBases.length,
    0,
  );
  return fragment.region.length + restored;
}

/** The values the PCR node of a Gibson product's History records. */
export interface GibsonPcrCreationInput {
  readonly sourceDocumentId: string;
  readonly templateName: string;
  /** 0-based half-open source region the pair amplified. */
  readonly region: { readonly start: number; readonly end: number };
  readonly pair: {
    readonly forward: GibsonCreationPrimer;
    readonly reverse: GibsonCreationPrimer;
  };
  readonly ampliconLength: number;
  /** The annealing target the pair was designed against, when the caller knew it. */
  readonly targetTmCelsius?: number;
  /** True when either primer fell back to the nearest candidate. */
  readonly bestEffort?: boolean;
}

/**
 * The PCR amplification that made the insert amplicon, as the History root of
 * a Gibson product.
 *
 * The record is the guide's own: the template, the amplified region in 1-based
 * inclusive coordinates, the designed pair, the amplicon length, and the
 * template as a recorded source. It is not a `HistoryState` input, because core
 * forbids one event mixing document ids and the product is a different document
 * from its template.
 */
export function gibsonPcrCreation(input: GibsonPcrCreationInput): GibsonCreation {
  const label = `PCR amplification: ${input.templateName} · ${input.pair.forward.name} / ${input.pair.reverse.name} · ${String(
    input.ampliconLength,
  )} bp`;
  const parameters: JsonObject = {
    operation: "pcr-amplification",
    template: input.templateName,
    region: { start: input.region.start + 1, end: input.region.end },
    primers: {
      forward: primerParameter(input.pair.forward),
      reverse: primerParameter(input.pair.reverse),
    },
    amplicon: { length: input.ampliconLength },
    ...designParameters(input),
    sources: [
      {
        name: input.templateName,
        role: "template",
        documentId: input.sourceDocumentId,
      },
    ],
  };
  return { label, parameters };
}

/**
 * The provenance record that makes the GIBSON ASSEMBLY node a child of the PCR
 * root. The create seam reads `detail.history` and appends it under the
 * creation event; `sourceDocumentIds` records the logical sources because core
 * one-event-one-document rule keeps them out of `inputs`.
 */
export function gibsonProvenanceRecord(
  creation: GibsonCreation,
  documentIds: readonly string[],
): {
  readonly id: string;
  readonly source: "gibson-assembly" | "in-fusion-assembly";
  readonly timestamp: null;
  readonly detail: JsonObject;
} {
  const length = creation.parameters["length"];
  const operation: "gibson-assembly" | "in-fusion-assembly" =
    creation.parameters["operation"] === "in-fusion-assembly"
      ? "in-fusion-assembly"
      : "gibson-assembly";
  return {
    id: `${operation}:${String(typeof length === "number" ? length : 0)}`,
    source: operation,
    timestamp: null,
    detail: {
      operation,
      history: { label: creation.label, parameters: creation.parameters },
      sourceDocumentIds: [...documentIds],
    },
  };
}

/** One designed Gibson pair placed at the insert's product junctions. */
export interface GibsonPrimerInput {
  readonly rowKey: string;
  readonly sourceDocumentId: string;
  /** 0-based product offset where the insert's kept region starts. */
  readonly insertProductStart: number;
  /**
   * Length of the kept insert region in product coordinates, including any
   * restored half-site bases on either end.
   */
  readonly regionLength: number;
  /**
   * The frame the pair was measured in. `forward` means the pair was measured
   * on the planned part, so product coordinates equal part coordinates; the
   * wizard always passes `forward` because `overlapping-primer-design` receives
   * the already-oriented draft. `reverse` is for a caller whose pair was
   * measured on the forward source region, whose product contribution is that
   * region's reverse complement.
   */
  readonly orientation: "forward" | "reverse";
  readonly pair: AssemblyPrimerPairView;
  readonly dateAdded: Timestamp;
}

export type GibsonPrimerOutcome =
  | { readonly ok: true; readonly primers: readonly Primer[] }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * The identity and date every Gibson primer record carries.
 *
 * The record writer reads nothing else from its caller, so the product path's
 * full `GibsonPrimerInput` and the amplicon document's narrower input share
 * this shape instead of duplicating the metadata writer.
 */
interface GibsonPrimerIdentity {
  readonly rowKey: string;
  readonly dateAdded: Timestamp;
}

function gibsonPrimerRecord(
  input: GibsonPrimerIdentity,
  side: "forward" | "reverse",
  view: AssemblyPrimerView,
  span: { readonly start: number; readonly end: number },
  strand: "forward" | "reverse",
): Primer {
  return {
    id: `gibson:${input.rowKey}:${side}`,
    name: view.name,
    sequence: view.sequence,
    notes: "",
    color: null,
    // Truthful optional metadata: the designed pair's request, never a guess.
    phosphorylated5Prime: view.phosphorylated5Prime === true,
    dateAdded: input.dateAdded,
    metadata: {
      // The legacy core convention: 0-based half-open product coordinates.
      binding: { start: span.start, end: span.end, strand },
      // The SnapGene convention the codec and the OVE adapter read: a 0-based
      // inclusive `start-end` location and the bound strand. The 5' tail is not
      // part of the footprint, so it never enters the location.
      snapgene: {
        parsedName: view.name,
        parsedSequence: view.sequence,
        bindingSite: {
          location: `${String(span.start)}-${String(span.end - 1)}`,
          boundStrand: strand === "forward" ? "0" : "1",
        },
      },
      // The preparation facts a synthesizer needs, kept in the core record so
      // they survive save/reopen in `.sdna`. `.dna` has no field for them
      // (see `SNAPGENE_CAPABILITIES`), so they are only guaranteed natively.
      gibson: {
        role: side,
        tail: view.tail,
        siteExtension: view.siteExtension,
        annealer: view.bindingRegion,
        overlapLength: view.overlapLength,
        annealingTmCelsius: view.tmCelsius,
        overlapTmCelsius: view.overlapTmCelsius,
        gcPercent: view.gcPercent,
      },
    },
  };
}

/** The pair's footprint in product coordinates, or the reason it has none. */
function gibsonPrimerSpan(
  input: GibsonPrimerInput,
  side: "forward" | "reverse",
  view: AssemblyPrimerView,
):
  | { readonly start: number; readonly end: number }
  | { readonly refusal: string; readonly code: string } {
  if (view.bindingStart === null || view.bindingEnd === null) {
    return {
      code: "assembly.gibson.primer-binding-unknown",
      refusal: `The ${side} primer ${JSON.stringify(view.name)} has no measured 3' footprint, so no binding site is recorded (none is guessed)`,
    };
  }
  if (view.bindingStart >= view.bindingEnd) {
    return {
      code: "adapter.wrapped-primer-unsupported",
      refusal: `The ${side} primer ${JSON.stringify(view.name)} footprint ${String(
        view.bindingStart,
      )}..${String(view.bindingEnd)} is inverted or wraps a circular template; it cannot be written as one product span`,
    };
  }
  // A restored half-site sits between the 5' tail and the binding region, so it
  // is part of the kept insert before the template region. The pair was
  // measured on the template, so the product footprint moves past the forward
  // primer's extension. On a rejected insert the same forward extension ends up
  // at the far side of the reverse-complemented template, which the subtraction
  // accounts for.
  const extensionOffset = input.pair.forward.siteExtension.length;
  const productStart =
    input.orientation === "forward"
      ? extensionOffset + view.bindingStart
      : input.regionLength - extensionOffset - view.bindingEnd;
  const productEnd =
    input.orientation === "forward"
      ? extensionOffset + view.bindingEnd
      : input.regionLength - extensionOffset - view.bindingStart;
  if (productStart < 0 || productEnd > input.regionLength || productStart >= productEnd) {
    return {
      code: "adapter.wrapped-primer-unsupported",
      refusal: `The ${side} primer ${JSON.stringify(
        view.name,
      )} footprint would leave the insert and wrap the circular product origin; it is refused rather than split or clamped`,
    };
  }
  return {
    start: input.insertProductStart + productStart,
    end: input.insertProductStart + productEnd,
  };
}

/**
 * The Primer records for a designed Gibson pair.
 *
 * Only the 3' annealing footprint is placed: the designed sequence keeps its 5'
 * homology tail, and the stored site is the product span the table and the map
 * draw. A footprint that is missing, inverted, or would leave the insert and
 * cross the product origin refuses by name; it is never split or clamped.
 */
export function gibsonPrimers(input: GibsonPrimerInput): GibsonPrimerOutcome {
  const forward = gibsonPrimerSpan(input, "forward", input.pair.forward);
  if ("refusal" in forward) {
    return { ok: false, code: forward.code, message: forward.refusal };
  }
  const reverse = gibsonPrimerSpan(input, "reverse", input.pair.reverse);
  if ("refusal" in reverse) {
    return { ok: false, code: reverse.code, message: reverse.refusal };
  }
  const forwardStrand = input.orientation === "forward" ? "forward" : "reverse";
  const reverseStrand = input.orientation === "forward" ? "reverse" : "forward";
  return {
    ok: true,
    primers: [
      gibsonPrimerRecord(input, "forward", input.pair.forward, forward, forwardStrand),
      gibsonPrimerRecord(input, "reverse", input.pair.reverse, reverse, reverseStrand),
    ],
  };
}

/** One designed pair written on its own amplicon document. */
interface GibsonAmpliconPrimerInput {
  readonly rowKey: string;
  /**
   * The amplicon's residues, in the document's own 5'->3' orientation. The pair
   * is written against this string: a primer that does not sit at the end it
   * claims refuses rather than being placed by guesswork.
   */
  readonly ampliconResidues: string;
  readonly pair: AssemblyPrimerPairView;
  readonly dateAdded: Timestamp;
}

function ampliconRefusal(
  code: string,
  side: "forward" | "reverse",
  view: AssemblyPrimerView,
  reason: string,
): { readonly refusal: string; readonly code: string } {
  return {
    code,
    refusal: `The ${side} primer ${JSON.stringify(view.name)} ${reason}`,
  };
}

/** One side's annealer span on the amplicon, from its own 5' extension. */
function ampliconBindingSpan(
  side: "forward" | "reverse",
  view: AssemblyPrimerView,
  length: number,
): { readonly start: number; readonly end: number } {
  const extension = view.sequence.length - view.bindingRegion.length;
  return side === "forward"
    ? { start: extension, end: extension + view.bindingRegion.length }
    : { start: length - extension - view.bindingRegion.length, end: length - extension };
}

/** True when the primer's whole sequence is the amplicon end it claims. */
function ampliconEdgeMatches(
  input: GibsonAmpliconPrimerInput,
  side: "forward" | "reverse",
  view: AssemblyPrimerView,
): boolean {
  const length = input.ampliconResidues.length;
  const edge =
    side === "forward"
      ? input.ampliconResidues.slice(0, view.sequence.length)
      : input.ampliconResidues.slice(length - view.sequence.length);
  const expected = side === "forward" ? view.sequence : reverseComplement(view.sequence);
  return edge.toUpperCase() === expected.toUpperCase();
}

/** Why one primer has no amplicon span, or null when its span is writable. */
function ampliconPrimerProblem(
  input: GibsonAmpliconPrimerInput,
  side: "forward" | "reverse",
  view: AssemblyPrimerView,
  span: { readonly start: number; readonly end: number },
): { readonly refusal: string; readonly code: string } | null {
  const length = input.ampliconResidues.length;
  if (view.bindingRegion.length === 0) {
    return ampliconRefusal(
      "assembly.gibson.primer-binding-unknown",
      side,
      view,
      "has no measured annealing region, so no binding site is recorded (none is guessed)",
    );
  }
  if (
    view.sequence.length !==
    view.tail.length + view.siteExtension.length + view.bindingRegion.length
  ) {
    return ampliconRefusal(
      "assembly.gibson.primer-inconsistent",
      side,
      view,
      "does not equal its 5' extension plus its annealer, so its amplicon span cannot be written",
    );
  }
  if (span.start < 0 || span.end > length || span.start >= span.end) {
    return ampliconRefusal(
      "assembly.gibson.primer-outside-amplicon",
      side,
      view,
      `does not fit inside the ${String(length)} bp amplicon; it is refused rather than clamped`,
    );
  }
  if (!ampliconEdgeMatches(input, side, view)) {
    return ampliconRefusal(
      "assembly.gibson.primer-amplicon-frame",
      side,
      view,
      `is not part of the amplicon's ${side === "forward" ? "5'" : "3'"} end, so the amplicon document keeps its physical frame and the span is refused rather than guessed`,
    );
  }
  return null;
}

/**
 * One primer's annealing footprint on the amplicon document, or the reason it
 * has none.
 *
 * The amplicon is the full physical PCR product in its assembly-frame
 * orientation: the forward primer's whole 5'->3' sequence leads it and the
 * reverse primer's whole sequence closes it, so the annealer starts after the
 * forward primer's synthetic extension and ends before the reverse primer's.
 * That extension is the homology tail *and* any restored half-site, which is
 * exactly `sequence.length - bindingRegion.length`. Nothing is clamped: a pair
 * whose sequence is not the amplicon's edge (a reversed row's pair is stored in
 * the physical frame, not the oriented one) refuses by name.
 */
function ampliconPrimerSpan(
  input: GibsonAmpliconPrimerInput,
  side: "forward" | "reverse",
):
  | { readonly start: number; readonly end: number }
  | { readonly refusal: string; readonly code: string } {
  const view = input.pair[side];
  const span = ampliconBindingSpan(side, view, input.ampliconResidues.length);
  return ampliconPrimerProblem(input, side, view, span) ?? span;
}

/**
 * The designed pair written in its own amplicon document's coordinates.
 *
 * This is the standalone PCR document's counterpart of `gibsonPrimers`: the
 * same record writer, but both footprints are read from the amplicon's own two
 * ends instead of a product offset. A pair that is not expressed in the
 * amplicon's frame refuses by name.
 */
export function gibsonAmpliconPrimers(input: GibsonAmpliconPrimerInput): GibsonPrimerOutcome {
  const forward = ampliconPrimerSpan(input, "forward");
  if ("refusal" in forward) {
    return { ok: false, code: forward.code, message: forward.refusal };
  }
  const reverse = ampliconPrimerSpan(input, "reverse");
  if ("refusal" in reverse) {
    return { ok: false, code: reverse.code, message: reverse.refusal };
  }
  if (forward.end > reverse.start) {
    return {
      ok: false,
      code: "assembly.gibson.primer-amplicon-overlap",
      message: `The pair's footprints overlap inside the ${String(
        input.ampliconResidues.length,
      )} bp amplicon (${String(forward.start)}..${String(forward.end)} and ${String(
        reverse.start,
      )}..${String(reverse.end)}); the pair is refused rather than written twice at one site`,
    };
  }
  return {
    ok: true,
    primers: [
      gibsonPrimerRecord(input, "forward", input.pair.forward, forward, "forward"),
      gibsonPrimerRecord(input, "reverse", input.pair.reverse, reverse, "reverse"),
    ],
  };
}

function capabilityVersion(engine: ScienceEngine, operation: string): string {
  const capability = engine.capabilities().find((entry) => entry.operation === operation);
  if (capability === undefined) {
    throw new Error(`The science engine does not advertise ${operation}`);
  }
  return capability.version;
}

/**
 * The envelope's required single source input. The operation is
 * parameter-complete and checks only that this input exists and is DNA, so
 * the first draft is the honest source; an empty linear DNA keeps the request
 * shape valid when the list is empty, leaving `too-few-fragments` as the
 * science's stated refusal instead of an envelope error.
 */
function sourceInput(drafts: readonly AssemblyFragmentDraft[]): ScienceSequenceInput {
  const first = drafts[0];
  return {
    kind: "sequence",
    molecule: "dna",
    topology: first?.topology ?? "linear",
    strandedness: "double",
    residues: first?.residues ?? "",
  };
}

function failureFrom(result: Extract<ScienceResult, { status: "error" }>): {
  readonly code: string;
  readonly message: string;
} {
  const diagnostic =
    result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
  return {
    code: diagnostic?.code ?? "science.unknown-error",
    message: diagnostic?.message ?? "The science engine rejected the request",
  };
}

interface AssemblyProductOutput {
  readonly products: readonly {
    readonly residues: string;
    readonly circular: boolean;
    readonly composition: readonly {
      readonly fragment: number;
      readonly orientation: 1 | -1;
    }[];
    readonly junctions?: readonly {
      readonly position: number;
      readonly overhang: string;
    }[];
    readonly terminalJunctions?: readonly GibsonAssemblyJunction[];
    readonly contributions?: readonly GibsonAssemblyContribution[];
  }[];
}

/**
 * `Array.isArray` narrows a `readonly T[]` to `any[]`, which erases the element
 * fields the checks below read. This predicate keeps the declared element type.
 */
function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function outputOf(result: Extract<ScienceResult, { status: "ok" }>): AssemblyProductOutput | null {
  const value = result.outputs[0]?.value as unknown as AssemblyProductOutput | undefined;
  if (
    value === undefined ||
    !isArray(value.products) ||
    value.products.some(
      (product) => typeof product.residues !== "string" || !Array.isArray(product.composition),
    )
  ) {
    return null;
  }
  return value;
}

function warningsFrom(
  result: Extract<ScienceResult, { status: "ok" }>,
): readonly AssemblyWarning[] {
  return result.diagnostics
    .filter((entry) => entry.severity === "warning")
    .map((entry) => ({ code: entry.code, message: entry.message }));
}

function describeCompositionEntry(
  drafts: readonly AssemblyFragmentDraft[],
  fragment: number,
  orientation: 1 | -1,
): AssemblyCompositionView {
  const draft = drafts[fragment];
  return {
    part: fragment,
    name: draft === undefined ? `Fragment ${String(fragment + 1)}` : draft.name,
    orientation: orientation > 0 ? "+" : "-",
  };
}

/**
 * GX4: only a join whose two prepared parts are both direct receives the
 * declared direct threshold. A designed part keeps its own junction policy;
 * no global minimum is tightened or relaxed on its behalf.
 */
// eslint-disable-next-line complexity -- GX wave: Each declared junction is a separate biological constraint; the branches mirror the frozen per-occurrence policy table.
function directJunctionPolicies(
  drafts: readonly AssemblyFragmentDraft[],
  threshold: number | undefined,
): readonly JunctionPolicy[] {
  if (
    threshold === undefined ||
    !Number.isSafeInteger(threshold) ||
    threshold <= 0 ||
    drafts.length < 2
  ) {
    return [];
  }
  const policies: JunctionPolicy[] = [];
  const count = drafts.length;
  for (let index = 0; index < count; index += 1) {
    const from = drafts[index];
    const to = drafts[(index + 1) % count];
    if (from === undefined || to === undefined) continue;
    if (from.preparation !== "direct" || to.preparation !== "direct") continue;
    policies.push({
      occurrenceA: from.key,
      occurrenceB: to.key,
      connection: index === count - 1 ? "closure" : "internal",
      origin: "direct",
      minimum: threshold,
    });
  }
  return policies;
}

/** A linear chain has no last-to-first join; only circular candidates can close. */
function policiesForTopology(
  policies: readonly JunctionPolicy[],
  topology: "circular" | "linear",
): readonly JunctionPolicy[] {
  return topology === "circular"
    ? policies
    : policies.filter((policy) => policy.connection !== "closure");
}

/** The science's actual joins, keyed by the same occurrence identity. */
function productJunctionMatches(
  product: AssemblyProductView,
  drafts: readonly AssemblyFragmentDraft[],
): readonly JunctionMatch[] {
  return (product.terminalJunctions ?? []).map((junction) => ({
    occurrenceA:
      drafts[junction.left.fragment]?.key ?? `fragment-${String(junction.left.fragment)}`,
    occurrenceB:
      drafts[junction.right.fragment]?.key ?? `fragment-${String(junction.right.fragment)}`,
    connection: junction.closure ? ("closure" as const) : ("internal" as const),
    length: junction.length,
    sequence: junction.sequence,
  }));
}

/**
 * Run the mode's operation over the fragment rows and map every returned
 * product to the dialog's view (length, topology, composition names and
 * +/− orientations). A refusal is returned by code and message exactly as the
 * science stated it; no product is privileged and the list order is the
 * science's documented order.
 */
// eslint-disable-next-line complexity -- GX wave: Candidate filtering combines topology, junction policies and legacy mode gates; splitting would duplicate the one science answer.
export async function runAssembly(
  engine: ScienceEngine,
  mode: AssemblyMode,
  drafts: readonly AssemblyFragmentDraft[],
  options: AssemblyOptions = {},
): Promise<AssemblyOutcome> {
  if (mode === "golden-gate") {
    return runGoldenGate(engine, drafts, options);
  }
  const operation = ASSEMBLY_MODES[mode].operation;
  const result = await engine.run({
    schemaVersion: 1,
    requestId: `${operation}-view`,
    operation,
    capabilityVersion: capabilityVersion(engine, operation),
    parameters: buildAssemblyParameters(drafts, options),
    inputs: [sourceInput(drafts)],
  });
  if (result.status !== "ok") {
    return { ok: false, mode, ...failureFrom(result) };
  }
  const output = outputOf(result);
  if (output === null) {
    return {
      ok: false,
      mode,
      code: "science.invalid-output",
      message: `The ${operation} operation returned no product list`,
    };
  }
  const views: readonly AssemblyProductView[] = output.products.map((product) => ({
    residues: product.residues,
    length: product.residues.length,
    topology: product.circular ? "circular" : "linear",
    composition: product.composition.map((entry) =>
      describeCompositionEntry(drafts, entry.fragment, entry.orientation),
    ),
    junctions: product.junctions ?? [],
    ...(product.contributions === undefined ? {} : { contributions: product.contributions }),
    ...(product.terminalJunctions === undefined
      ? {}
      : { terminalJunctions: product.terminalJunctions }),
  }));
  const policies = directJunctionPolicies(drafts, options.directOverlapMinimum);
  if (policies.length > 0 && views.length > 0) {
    const kept = views.filter((view) => {
      // A linear chain has no last-to-first junction. Applying a closure
      // policy to it would reject every valid open direct/direct assembly.
      return (
        firstJunctionPolicyViolation(
          productJunctionMatches(view, drafts),
          policiesForTopology(policies, view.topology),
        ) === null
      );
    });
    if (kept.length === 0) {
      const first = views[0];
      const violation =
        first === undefined
          ? null
          : firstJunctionPolicyViolation(
              productJunctionMatches(first, drafts),
              policiesForTopology(policies, first.topology),
            );
      const message =
        violation === null
          ? "No candidate survives the declared junction policies"
          : `${JSON.stringify(violation.policy.occurrenceA)} to ${JSON.stringify(
              violation.policy.occurrenceB,
            )} (${violation.policy.connection}) shares ${String(
              violation.match.length,
            )} bp, below its declared ${String(violation.policy.minimum)} bp direct-join minimum`;
      return {
        ok: false,
        mode,
        code: "assembly.junction-policy.below-minimum",
        message,
      };
    }
    return {
      ok: true,
      mode,
      products: [...kept],
      ...(kept.length === views.length ? {} : { returnedProductCount: views.length }),
      warnings: warningsFrom(result),
    };
  }
  return {
    ok: true,
    mode,
    products: [...views],
    warnings: warningsFrom(result),
  };
}

/**
 * Close ONE prepared fragment through its own terminal repeat, as the
 * vector-free entry does when it has a single row.
 *
 * The science closure is a pure derivation, not an engine operation, so this
 * maps its product onto the same `AssemblyOutcome` view `runAssembly` returns:
 * the product, its composition names and its published junctions travel through
 * the same published-run, selection and creation pipeline. A refusal is the
 * science's own code and message (`science.fragment-closure.*`), never a
 * substituted product.
 */
export function runSingleFragmentClosure(
  mode: AssemblyMode,
  draft: AssemblyFragmentDraft,
  options: AssemblyOptions = {},
): AssemblyOutcome {
  const outcome = closeSingleFragment({
    residues: draft.residues,
    ...(options.overlap === undefined ? {} : { overlap: options.overlap }),
  });
  if (!outcome.ok) {
    return { ok: false, mode, code: outcome.code, message: outcome.message };
  }
  return {
    ok: true,
    mode,
    products: [
      {
        residues: outcome.product.residues,
        length: outcome.product.residues.length,
        topology: outcome.product.circular ? "circular" : "linear",
        composition: outcome.product.composition.map((entry) =>
          describeCompositionEntry([draft], entry.fragment, entry.orientation),
        ),
        junctions: [],
        terminalJunctions: outcome.product.terminalJunctions,
        contributions: outcome.product.contributions,
      },
    ],
    warnings: [],
  };
}

/**
 * Golden Gate takes the vector and one or more inserts in declared order. The
 * fragment list is already vector-first (`wizardDrafts` emits the vector plan
 * before the rows), so the row-count checks are the only model-level refusal;
 * every scientific refusal is the handler's. One insert keeps the merged
 * slice's single-insert request shape; two or more travel as the ordered
 * `fragments` list.
 */
async function runGoldenGate(
  engine: ScienceEngine,
  drafts: readonly AssemblyFragmentDraft[],
  options: AssemblyOptions,
): Promise<AssemblyOutcome> {
  const vector = drafts[0];
  const inserts = drafts.slice(1);
  if (vector === undefined || inserts.length === 0) {
    return {
      ok: false,
      mode: "golden-gate",
      code: "assembly.golden-gate.vector-and-insert",
      message:
        "Golden Gate assembly needs the vector and at least one insert fragment; add a fragment row before running.",
    };
  }
  const single = inserts.length === 1 ? inserts[0] : undefined;
  const parameters =
    single === undefined
      ? buildGoldenGateFragmentsParameters(vector, inserts, options)
      : buildGoldenGateParameters(vector, single, options);
  const operation = ASSEMBLY_MODES["golden-gate"].operation;
  const result = await engine.run({
    schemaVersion: 1,
    requestId: `${operation}-view`,
    operation,
    capabilityVersion: capabilityVersion(engine, operation),
    parameters,
    inputs: [sourceInput([vector])],
  });
  if (result.status !== "ok") {
    return { ok: false, mode: "golden-gate", ...failureFrom(result) };
  }
  const output = outputOf(result);
  if (output === null) {
    return {
      ok: false,
      mode: "golden-gate",
      code: "science.invalid-output",
      message: `The ${operation} operation returned no product list`,
    };
  }
  return {
    ok: true,
    mode: "golden-gate",
    products: output.products.map((product) => ({
      residues: product.residues,
      length: product.residues.length,
      topology: product.circular ? "circular" : "linear",
      composition: product.composition.map((entry) =>
        describeCompositionEntry(drafts, entry.fragment, entry.orientation),
      ),
      junctions: product.junctions ?? [],
      ...(product.contributions === undefined ? {} : { contributions: product.contributions }),
      ...(product.terminalJunctions === undefined
        ? {}
        : { terminalJunctions: product.terminalJunctions }),
    })),
    warnings: warningsFrom(result),
  };
}

/**
 * Default product name. Provenance is in the name because a new document has
 * no description field and the codecs do not persist core provenance records:
 * the name says which workflow produced it from which fragments. The user may
 * edit it before creating the document.
 */
export function defaultAssemblyProductName(
  mode: AssemblyMode,
  fragmentNames: readonly string[],
): string {
  const { label } = ASSEMBLY_MODES[mode];
  const named = disambiguatedDisplayNames(fragmentNames.filter((name) => name.trim().length > 0));
  if (named.length === 0) return `${label} product`;
  return `${label} of ${named.join(" + ")}`;
}
