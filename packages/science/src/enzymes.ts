/**
 * The default open restriction-enzyme catalog.
 *
 * This is deliberately small. It contains the public textbook set plus MboI
 * and EcoRII, the two methylation-sensitive controls the R5b corpus needs for
 * Dam (`GATC`) and Dcm (`CCWGG`). Every entry records where its recognition
 * site, cut offsets and overhang came from. The full LibreGene-derived
 * catalogue lives in `enzyme-catalog.generated.ts` and is exported separately
 * as `fullEnzymeDefinitions()`; this curated set stays the default so the
 * desktop surface does not change. See that generated file for the full
 * catalogue's pinned source metadata and attribution.
 *
 * The catalog carries no algorithm and is not read by a handler; callers pass
 * `openEnzymeDefinitions()` as the `enzymes` request parameter.
 */
import { FULL_ENZYME_CATALOG } from "./enzyme-catalog.generated.js";
import type { EnzymeDefinition, OverhangKind } from "./operations.js";

export {
  EXCLUDED_ENZYME_RECORDS,
  FULL_ENZYME_CATALOG,
  FULL_ENZYME_SOURCE_COMMIT,
  FULL_ENZYME_SOURCE_COUNTS,
  FULL_ENZYME_SOURCE_FILE,
  FULL_ENZYME_SOURCE_LICENSE,
  FULL_ENZYME_SOURCE_REPOSITORY_HEAD,
  FULL_ENZYME_SOURCE_SHA256,
  type ExcludedEnzymeRecord,
  type FullEnzymeCatalogEntry,
  type FullEnzymeProvenance,
} from "./enzyme-catalog.generated.js";

export interface EnzymeProvenance {
  /** Where the recognition site and cut offsets came from. */
  readonly source: string;
  /** Why the entry is safe to redistribute. */
  readonly license: string;
  /** The independent cross-check, when one exists. */
  readonly reference: string;
}

export interface EnzymeCatalogEntry extends EnzymeDefinition {
  readonly provenance: EnzymeProvenance;
}

const LEGACY_SOURCE = "curated public textbook enzyme facts";
const LEGACY_LICENSE = "public-domain-fact";
const LEGACY_REFERENCE =
  "Public textbook recognition sequence and 0-based cut offsets; not copied from a restriction-site database";

function legacyEnzyme(
  name: string,
  site: string,
  cutFwd: number,
  cutRev: number,
  overhang: OverhangKind,
): EnzymeCatalogEntry {
  return {
    name,
    site,
    cutFwd,
    cutRev,
    overhang,
    provenance: { source: LEGACY_SOURCE, license: LEGACY_LICENSE, reference: LEGACY_REFERENCE },
  };
}

export const OPEN_ENZYME_CATALOG: readonly EnzymeCatalogEntry[] = [
  legacyEnzyme("EcoRI", "GAATTC", 1, 5, "5'"),
  legacyEnzyme("BamHI", "GGATCC", 1, 5, "5'"),
  legacyEnzyme("HindIII", "AAGCTT", 1, 5, "5'"),
  legacyEnzyme("NotI", "GCGGCCGC", 2, 6, "5'"),
  legacyEnzyme("XhoI", "CTCGAG", 1, 5, "5'"),
  legacyEnzyme("SalI", "GTCGAC", 1, 5, "5'"),
  legacyEnzyme("XbaI", "TCTAGA", 1, 5, "5'"),
  legacyEnzyme("NcoI", "CCATGG", 1, 5, "5'"),
  legacyEnzyme("NdeI", "CATATG", 2, 4, "5'"),
  legacyEnzyme("PstI", "CTGCAG", 5, 1, "3'"),
  legacyEnzyme("KpnI", "GGTACC", 5, 1, "3'"),
  legacyEnzyme("SacI", "GAGCTC", 5, 1, "3'"),
  legacyEnzyme("SmaI", "CCCGGG", 3, 3, "blunt"),
  legacyEnzyme("EcoRV", "GATATC", 3, 3, "blunt"),
  {
    name: "MboI",
    site: "GATC",
    cutFwd: 0,
    cutRev: 4,
    overhang: "5'",
    provenance: {
      source: "published MboI recognition site GATC with 0/4 offsets",
      license: "public-domain-fact",
      reference:
        "Public textbook enzyme fact; the Dam-methylation-sensitive control case is recomputed from the legacy methylation service",
    },
  },
  {
    name: "EcoRII",
    site: "CCWGG",
    cutFwd: 0,
    cutRev: 5,
    overhang: "5'",
    provenance: {
      source: "published EcoRII recognition site CCWGG with 0/5 offsets",
      license: "public-domain-fact",
      reference:
        "Public textbook enzyme fact; the Dcm-methylation-sensitive control case is recomputed from the legacy methylation service",
    },
  },
];

/** The catalog as request parameters, without the provenance metadata. */
export function openEnzymeDefinitions(): readonly EnzymeDefinition[] {
  return OPEN_ENZYME_CATALOG.map(({ name, site, cutFwd, cutRev, overhang }) => ({
    name,
    site,
    cutFwd,
    cutRev,
    overhang,
  }));
}

/**
 * The full LibreGene-derived catalogue as request parameters.
 *
 * This is a separate accessor so the desktop keeps using the curated
 * `openEnzymeDefinitions()` default until the enzyme-set lane wires the full
 * list. The 11 `is_cut_twice` records are not here: they are listed in
 * `EXCLUDED_ENZYME_RECORDS`, and the digest and site-search handlers refuse them
 * by name rather than folding two cuts into one.
 */
export function fullEnzymeDefinitions(): readonly EnzymeDefinition[] {
  return FULL_ENZYME_CATALOG.map(({ name, site, cutFwd, cutRev, overhang }) => ({
    name,
    site,
    cutFwd,
    cutRev,
    overhang,
  }));
}
