/**
 * Open agarose-gel ladder definitions (public band sizes in bp).
 *
 * These are the five ladders shipped as open facts: short lists of measured
 * fragment lengths, not a vendor marker library. No vendor file, image,
 * sequence, metadata or curated composition is imported. Every definition
 * records its source so the provenance is visible next to the data, and the
 * licensing basis is stated with each definition.
 *
 * A caller may pass its own `{name, sizes}` ladder instead; nothing in the
 * gel model requires a shipped definition.
 */
import type { GelLadderParameter } from "./operations.js";

export interface GelLadderDefinition extends GelLadderParameter {
  /** Where the band lengths come from. */
  readonly source: string;
  /** Why redistributing this short factual list is permitted. */
  readonly license: string;
}

const OPEN_FACT_LICENSE =
  "Measured band lengths are facts, not creative expression; no vendor marker library, " +
  "image, sequence or curated metadata is copied.";

/** Canonical shipped ladders, largest band first, matching the legacy module. */
export const GEL_LADDERS: readonly GelLadderDefinition[] = [
  {
    name: "1 kb DNA Ladder",
    sizes: [10000, 8000, 6000, 5000, 4000, 3000, 2000, 1500, 1000, 500],
    source:
      "open-fact set; composition matches the published " +
      "NEB N3232 1 kb DNA Ladder band lengths",
    license: OPEN_FACT_LICENSE,
  },
  {
    name: "1 kb Plus DNA Ladder",
    sizes: [
      12000, 11000, 10000, 9000, 8000, 7000, 6000, 5000, 4000, 3000, 2000, 1650, 1000, 850, 650,
      500, 400, 300, 200, 100,
    ],
    source:
      "open-fact set; composition matches the published " +
      "Thermo Fisher 1 Kb Plus DNA Ladder band lengths",
    license: OPEN_FACT_LICENSE,
  },
  {
    name: "100 bp DNA Ladder",
    sizes: [1500, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100],
    source:
      "open-fact set; a round-number 100-1500 bp composition, " +
      "not a specific vendor catalog file",
    license: OPEN_FACT_LICENSE,
  },
  {
    name: "50 bp DNA Ladder",
    sizes: [500, 450, 400, 350, 300, 250, 200, 150, 100, 50],
    source:
      "open-fact set; a round-number 50-500 bp composition, " +
      "not a specific vendor catalog file",
    license: OPEN_FACT_LICENSE,
  },
  {
    name: "Lambda DNA/HindIII",
    sizes: [23130, 9416, 6557, 4361, 2322, 2027, 564, 125],
    source:
      "open-fact set; the classic lambda DNA-HindIII digest " +
      "fragment lengths (also published as NEB N3012)",
    license: OPEN_FACT_LICENSE,
  },
];

/** Look up a shipped ladder by its exact name. */
export function findGelLadder(name: string): GelLadderDefinition | undefined {
  return GEL_LADDERS.find((entry) => entry.name === name);
}

/** Strip provenance metadata for use as a request parameter. */
export function gelLadderParameter(ladder: GelLadderDefinition): GelLadderParameter {
  return { name: ladder.name, sizes: ladder.sizes };
}
