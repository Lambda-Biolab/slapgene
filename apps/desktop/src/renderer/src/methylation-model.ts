/**
 * Host-methylation flags and the restriction-site preview for the desktop.
 *
 * The document keeps three explicit flags, `dam`, `dcm` and `ecoki`, exactly
 * the core `MethylationFlags` shape. They cross to `@slapgene/science` as
 * `MethylationSource` names in the same order, so this module never knows what
 * GATC, CCWGG or the EcoKI patterns mean. The preview runs the real
 * `enzyme-site-search` operation over the shipped catalog with the proposed
 * flags and reports the operation's own blocked sites; no Dam/Dcm/EcoKI scan is
 * implemented here.
 *
 * One `set-methylation` command is the whole edit: one undo and one History
 * node. The core command bumps the revision even when the flags are unchanged,
 * so an identical combination is identified here (`methylationFlagsEqual`) and
 * refused before a command is built; the dialog also disables Apply for it.
 */
import type {
  MethylationFlags,
  MoleculeDocument,
  MutationOperation,
  ScienceEngine,
} from "@slapgene/core";
import type { MethylationSource } from "@slapgene/science";

import {
  CURATED_ENZYME_CATALOG,
  computeEnzymeSites,
  type EnzymeAnalysisFailure,
} from "./enzyme-model";

/** The three host-modification flags in the order the core and UI present them. */
export const METHYLATION_FLAG_KEYS = ["dam", "dcm", "ecoki"] as const;

export type MethylationFlagKey = (typeof METHYLATION_FLAG_KEYS)[number];

export interface MethylationFlagDefinition {
  readonly key: MethylationFlagKey;
  /** The science `MethylationSource` the flag crosses as. */
  readonly source: MethylationSource;
  readonly label: string;
  readonly siteLabel: string;
  readonly explanation: string;
}

/**
 * The flags and what each one does, stated once. The site strings are the
 * legacy `services/methylation.py` patterns; the science operation owns the
 * matching and the blocked-cut decision.
 */
export const METHYLATION_FLAGS: readonly MethylationFlagDefinition[] = Object.freeze([
  {
    key: "dam",
    source: "dam",
    label: "Dam methylation",
    siteLabel: "GATC",
    explanation: "Dam methylates the adenine in GATC. MboI cuts at GATC, so its cuts are blocked.",
  },
  {
    key: "dcm",
    source: "dcm",
    label: "Dcm methylation",
    siteLabel: "CCWGG",
    explanation:
      "Dcm methylates the internal cytosine in CCWGG. EcoRII cuts at CCWGG, so its cuts are blocked.",
  },
  {
    key: "ecoki",
    source: "ecoki",
    label: "EcoKI methylation",
    siteLabel: "AACNNNNNNGTGC / GCACNNNNNNGTT",
    explanation: "EcoKI methylates these asymmetric sites. A cut inside one is blocked.",
  },
] as const);

/** Copy the document's flags into the exact core shape the command takes. */
export function methylationFlagsFromDocument(document: MoleculeDocument): MethylationFlags {
  return {
    dam: document.methylation.dam,
    dcm: document.methylation.dcm,
    ecoki: document.methylation.ecoki,
  };
}

/** The science request's sources, in flag order and with no duplicates. */
export function methylationSourcesFromFlags(flags: MethylationFlags): readonly MethylationSource[] {
  const sources: MethylationSource[] = [];
  for (const definition of METHYLATION_FLAGS) {
    if (flags[definition.key]) sources.push(definition.source);
  }
  return sources;
}

/** Compare only the three modelled flags; misses are not equal. */
export function methylationFlagsEqual(left: MethylationFlags, right: MethylationFlags): boolean {
  return left.dam === right.dam && left.dcm === right.dcm && left.ecoki === right.ecoki;
}

/** Toggle one flag without touching the other two. */
export function toggleMethylationFlag(
  flags: MethylationFlags,
  key: MethylationFlagKey,
): MethylationFlags {
  return {
    dam: key === "dam" ? !flags.dam : flags.dam,
    dcm: key === "dcm" ? !flags.dcm : flags.dcm,
    ecoki: key === "ecoki" ? !flags.ecoki : flags.ecoki,
  };
}

/** The exact operation the store submits; one command, one History node. */
export function buildSetMethylationOperation(flags: MethylationFlags): MutationOperation {
  return {
    kind: "set-methylation",
    flags: { dam: flags.dam, dcm: flags.dcm, ecoki: flags.ecoki },
  };
}

export interface MethylationGuardFailure {
  readonly ok: false;
  readonly code: "no-document" | "unsupported-molecule";
  readonly message: string;
}

/** Why this dialog cannot edit the active document, or null when it can. */
export function methylationGuard(
  document: MoleculeDocument | null,
): MethylationGuardFailure | null {
  if (document === null) {
    return {
      ok: false,
      code: "no-document",
      message: "Open a DNA document before editing methylation",
    };
  }
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "unsupported-molecule",
      message: `Methylation flags apply to DNA documents; this document is ${document.molecule.toUpperCase()}`,
    };
  }
  return null;
}

export interface MethylationPreview {
  readonly ok: true;
  readonly flags: MethylationFlags;
  readonly sources: readonly MethylationSource[];
  readonly catalogSize: number;
  /** Catalog sites in the document, including blocked ones. */
  readonly siteCount: number;
  /** Sites whose cut is covered by one of the proposed methylation sources. */
  readonly blockedSiteCount: number;
  /** Distinct blocked nicks reported by `enzyme-site-search`. */
  readonly blockedCutCount: number;
  readonly blockedEnzymes: readonly string[];
}

export type MethylationPreviewOutcome = MethylationPreview | EnzymeAnalysisFailure;

/**
 * Count the shipped catalog's blocked sites for a proposed combination.
 *
 * The document's flags are replaced on a copy and the whole catalog crosses to
 * `computeEnzymeSites`, so the preview and the Enzymes view use one mapping and
 * one operation. A non-DNA document or a science refusal is returned as-is.
 */
export async function computeMethylationPreview(
  engine: ScienceEngine,
  document: MoleculeDocument | null,
  flags: MethylationFlags,
): Promise<MethylationPreviewOutcome> {
  if (document === null) {
    return {
      ok: false,
      code: "no-document",
      message: "Open a DNA document before editing methylation",
    };
  }
  const guard = methylationGuard(document);
  if (guard !== null) return guard;
  const proposed: MoleculeDocument = {
    ...document,
    methylation: { dam: flags.dam, dcm: flags.dcm, ecoki: flags.ecoki },
  };
  // The methylation preview stays over the curated 16-enzyme catalog: the full
  // catalog contains non-palindromic entries the science refuses whenever any
  // methylation source is set, so previewing all 612 would fail rather than
  // report which sites Dam/Dcm/EcoKI block. The selection-driven Enzymes view
  // and digest still use the full catalog.
  const outcome = await computeEnzymeSites(engine, proposed, CURATED_ENZYME_CATALOG);
  if (!outcome.ok) return outcome;
  const blockedNames = new Set(outcome.rows.filter((row) => row.blocked).map((row) => row.enzyme));
  // Report enzymes in catalog order, independent of where their sites fall.
  const blockedEnzymes = CURATED_ENZYME_CATALOG.filter((enzyme) =>
    blockedNames.has(enzyme.name),
  ).map((enzyme) => enzyme.name);
  return {
    ok: true,
    flags: { dam: flags.dam, dcm: flags.dcm, ecoki: flags.ecoki },
    sources: methylationSourcesFromFlags(flags),
    catalogSize: CURATED_ENZYME_CATALOG.length,
    siteCount: outcome.siteCount,
    blockedSiteCount: outcome.blockedSiteCount,
    blockedCutCount: outcome.blockedCuts.length,
    blockedEnzymes,
  };
}
