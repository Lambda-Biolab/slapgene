import type { Primer } from "@slapgene/core";
import { reverseComplement } from "@slapgene/science";
import { describe, expect, it } from "vitest";

import { resolvePrimerBinding } from "../src/primer-binding.js";

const LENGTH = 240;
/**
 * A 20-base primer. `ACGT` repeated is its own reverse complement, so the exact
 * search skips the reverse strand and every count in this file is the number of
 * top-strand occurrences.
 */
const SEQUENCE = "ACGTACGTACGTACGTACGT";
/** 240 residues in which SEQUENCE occurs at each of `starts` and nowhere else. */
function residuesWithSites(starts: readonly number[]): string {
  const residues = new Array<string>(LENGTH).fill("G");
  for (const start of starts) {
    for (let offset = 0; offset < SEQUENCE.length; offset += 1) {
      residues[start + offset] = SEQUENCE[offset] as string;
    }
  }
  return residues.join("");
}

/** 240 residues in which SEQUENCE never occurs. */
const NO_SITE = "G".repeat(LENGTH);

/** SEQUENCE with the listed 0-based bases replaced, for one imperfect site. */
function mutated(changes: readonly (readonly [number, string])[]): string {
  const bases = [...SEQUENCE];
  for (const [index, base] of changes) {
    bases[index] = base;
  }
  return bases.join("");
}

/** 240 residues carrying `payload` at `start` and G everywhere else. */
function residuesWithPayload(start: number, payload: string): string {
  const residues = new Array<string>(LENGTH).fill("G");
  for (let offset = 0; offset < payload.length; offset += 1) {
    residues[start + offset] = payload[offset] as string;
  }
  return residues.join("");
}

/** A single internal unpaired base, the frozen `single-isolated` shape. */
const INTERNAL_MISMATCH = mutated([[5, "A"]]);
const AT_10 = residuesWithSites([10]);
const AT_0 = residuesWithSites([0]);
const AT_20 = residuesWithSites([20]);
const AT_200 = residuesWithSites([200]);

function primer(metadata: Primer["metadata"]): Primer {
  return {
    id: "primer-1",
    name: "Test primer",
    sequence: SEQUENCE,
    notes: "",
    color: null,
    phosphorylated5Prime: false,
    dateAdded: null,
    metadata,
  };
}

function resolve(
  input: Primer,
  residues: string,
  topology: "linear" | "circular",
): ReturnType<typeof resolvePrimerBinding> {
  return resolvePrimerBinding(input, { residues, topology, strandedness: "double" });
}

function circular(input: Primer, residues = AT_10) {
  return resolve(input, residues, "circular");
}

function linear(input: Primer, residues = AT_10) {
  return resolve(input, residues, "linear");
}

describe("primer binding resolution", () => {
  it("reads the SnapGene 0-based inclusive convention the codec writes", () => {
    const resolved = circular(
      primer({ snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } } }),
    );
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 10, end: 30, strand: "forward", source: "snapgene.bindingSite" },
      healed: null,
    });
  });

  it("maps boundStrand 1 to a reverse binding on the top-strand span", () => {
    const resolved = circular(
      primer({ snapgene: { bindingSite: { location: "200-219", boundStrand: "1" } } }),
      AT_200,
    );
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 200, end: 220, strand: "reverse", source: "snapgene.bindingSite" },
      healed: null,
    });
  });

  it("defaults a missing boundStrand to the top strand, as the codec does", () => {
    const resolved = linear(primer({ snapgene: { bindingSite: { location: "0-19" } } }), AT_0);
    expect(resolved.ok && resolved.binding.strand).toBe("forward");
  });

  it("falls back to the legacy half-open metadata.binding", () => {
    const resolved = linear(
      primer({ binding: { start: 200, end: 220, strand: "reverse" } }),
      AT_200,
    );
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 200, end: 220, strand: "reverse", source: "metadata.binding" },
      healed: null,
    });
  });

  it("prefers snapgene.bindingSite when both conventions are present", () => {
    const resolved = linear(
      primer({
        snapgene: { bindingSite: { location: "10-29", boundStrand: "1" } },
        binding: { start: 200, end: 220, strand: "forward" },
      }),
    );
    expect(resolved.ok && resolved.binding).toMatchObject({
      start: 10,
      end: 30,
      strand: "reverse",
      source: "snapgene.bindingSite",
    });
  });

  it("treats a null bindingSite as absent and uses the legacy record", () => {
    const resolved = linear(
      primer({
        snapgene: { bindingSite: null },
        binding: { start: 200, end: 220, strand: "forward" },
      }),
      AT_200,
    );
    expect(resolved.ok && resolved.binding.source).toBe("metadata.binding");
  });

  it("refuses a malformed snapgene.bindingSite without falling back", () => {
    const malformedLocation = linear(
      primer({
        snapgene: { bindingSite: { location: "10..29", boundStrand: "0" } },
        binding: { start: 200, end: 220, strand: "forward" },
      }),
    );
    expect(malformedLocation).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-invalid",
      path: "metadata.snapgene.bindingSite",
    });
    expect(malformedLocation.ok === false && malformedLocation.message).toContain("primer-1");

    const malformedStrand = linear(
      primer({ snapgene: { bindingSite: { location: "10-29", boundStrand: "2" } } }),
    );
    expect(malformedStrand).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-invalid",
    });

    const notAnObject = linear(primer({ snapgene: { bindingSite: "10-29" } }));
    expect(notAnObject).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-invalid",
    });
  });

  it("heals a stored span that an upstream insert shifted", () => {
    // The record still names 10-29 while the residues moved to 20-39: exactly
    // what a core insert of ten bases before the primer leaves behind.
    const resolved = linear(
      primer({ snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } } }),
      AT_20,
    );
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 20, end: 40, strand: "forward", source: "sequence" },
      healed: {
        path: "metadata.snapgene.bindingSite",
        storedLabel: "10-29",
        derivedLabel: "20-39",
        matchCount: 1,
      },
    });
  });

  it("heals a legacy binding with the legacy span notation", () => {
    const resolved = linear(primer({ binding: { start: 10, end: 30, strand: "forward" } }), AT_20);
    expect(resolved.ok && resolved.healed).toEqual({
      path: "metadata.binding",
      storedLabel: "10..30",
      derivedLabel: "20..40",
      matchCount: 1,
    });
  });

  it("prefers the exact site nearest the stale span when several exist", () => {
    const resolved = linear(
      primer({ snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } } }),
      residuesWithSites([60, 200]),
    );
    expect(resolved.ok && resolved.binding).toMatchObject({ start: 60, end: 80 });
    expect(resolved.ok && resolved.healed).toMatchObject({
      storedLabel: "10-29",
      derivedLabel: "60-79",
      matchCount: 2,
    });
  });

  it("refuses two equally near exact sites instead of picking one", () => {
    const resolved = linear(
      primer({ snapgene: { bindingSite: { location: "100-119", boundStrand: "0" } } }),
      residuesWithSites([60, 140]),
    );
    expect(resolved).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-ambiguous",
      path: "metadata.snapgene.bindingSite",
    });
    expect(resolved.ok === false && resolved.message).toContain("equally near");
  });

  it("refuses a stale record whose sequence no longer occurs exactly", () => {
    const resolved = linear(
      primer({ snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } } }),
      NO_SITE,
    );
    expect(resolved).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-stale",
      path: "metadata.snapgene.bindingSite",
    });
    expect(resolved.ok === false && resolved.message).toContain("10-29");
    expect(resolved.ok === false && resolved.message).toContain("no longer occurs");
  });

  it("heals a stored span an edit pushed outside the molecule", () => {
    const resolved = linear(
      primer({ snapgene: { bindingSite: { location: "230-249", boundStrand: "0" } } }),
    );
    expect(resolved.ok && resolved.binding).toMatchObject({ start: 10, end: 30 });
    expect(resolved.ok && resolved.healed).toMatchObject({ storedLabel: "230-249" });

    const unfindable = linear(
      primer({ snapgene: { bindingSite: { location: "230-249", boundStrand: "0" } } }),
      NO_SITE,
    );
    expect(unfindable).toMatchObject({ ok: false, code: "adapter.primer-binding-stale" });
  });

  it("refuses a wrapping binding by name instead of drawing half of it", () => {
    const snapgene = circular(
      primer({ snapgene: { bindingSite: { location: "238-4", boundStrand: "0" } } }),
    );
    expect(snapgene).toMatchObject({
      ok: false,
      code: "adapter.wrapped-primer-unsupported",
      path: "metadata.snapgene.bindingSite",
    });

    const legacy = circular(primer({ binding: { start: 238, end: 5, strand: "forward" } }));
    expect(legacy).toMatchObject({
      ok: false,
      code: "adapter.wrapped-primer-unsupported",
      path: "metadata.binding",
    });

    // A start after the end on a linear molecule is not a wrap, it is invalid.
    expect(
      linear(primer({ snapgene: { bindingSite: { location: "38-4", boundStrand: "0" } } })),
    ).toMatchObject({ ok: false, code: "adapter.primer-binding-invalid" });
  });

  it("refuses an empty or non-integer legacy span", () => {
    expect(linear(primer({ binding: { start: 10, end: 10, strand: "forward" } }))).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-invalid",
    });
    expect(linear(primer({ binding: { start: 1.5, end: 10, strand: "forward" } }))).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-invalid",
    });
  });

  it("omits a primer with neither convention as unavailable", () => {
    const resolved = circular(primer({}));
    expect(resolved).toEqual({
      ok: false,
      code: "adapter.primer-binding-unavailable",
      message:
        "Primer primer-1 is not drawn: it has neither metadata.snapgene.bindingSite nor " +
        "metadata.binding and its binding is never guessed",
      path: "metadata.binding",
    });
  });

  it("does not mutate the primer record while healing", () => {
    const input = primer({
      snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } },
    });
    const before = JSON.stringify(input);
    const resolved = linear(input, AT_20);
    expect(resolved.ok).toBe(true);
    expect(JSON.stringify(input)).toBe(before);
  });
});

/**
 * Verification of a stored span mirrors the frozen science `single-isolated`
 * rule: zero mismatches is unchanged, one strictly internal unpaired base is a
 * valid stored binding, and every other shape falls through to the exact heal
 * path unchanged.
 */
describe("primer binding tolerance at the stored span", () => {
  const storedAt = (location: string, boundStrand: "0" | "1") =>
    primer({ snapgene: { bindingSite: { location, boundStrand } } });

  it("accepts one internal unpaired base on the top strand without healing", () => {
    const resolved = linear(storedAt("10-29", "0"), residuesWithPayload(10, INTERNAL_MISMATCH));
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 10, end: 30, strand: "forward", source: "snapgene.bindingSite" },
      healed: null,
    });
  });

  it("accepts one internal unpaired base on the bottom strand without healing", () => {
    const top = reverseComplement(INTERNAL_MISMATCH);
    const resolved = linear(storedAt("200-219", "1"), residuesWithPayload(200, top));
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 200, end: 220, strand: "reverse", source: "snapgene.bindingSite" },
      healed: null,
    });
  });

  it("refuses a 3'-terminal mismatch as stale", () => {
    // The 3' terminus must pair, so an unpaired last base is not a stored
    // binding even though the other nineteen bases match.
    const resolved = linear(storedAt("10-29", "0"), residuesWithPayload(10, mutated([[19, "A"]])));
    expect(resolved).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-stale",
      path: "metadata.snapgene.bindingSite",
    });
  });

  it("refuses two unpaired bases as stale", () => {
    const twoMismatches = mutated([
      [5, "A"],
      [12, "T"],
    ]);
    const resolved = linear(storedAt("10-29", "0"), residuesWithPayload(10, twoMismatches));
    expect(resolved).toMatchObject({ ok: false, code: "adapter.primer-binding-stale" });
  });

  it("refuses a 5'-edge mismatch instead of accepting the longer span", () => {
    // A mismatch at the region's 5'-most base means the true region is shorter.
    // The full primer occurs nowhere, so the exact heal path refuses by name.
    const resolved = linear(storedAt("10-29", "0"), residuesWithPayload(10, mutated([[0, "C"]])));
    expect(resolved).toMatchObject({ ok: false, code: "adapter.primer-binding-stale" });
  });

  it("heals a stored span with an extra 5' base to the shorter exact site", () => {
    // The record spans 21 bases while the primer is 20; its 5'-most base cannot
    // be the primer's, so the record is not accepted and the exact heal path
    // finds the 20-base site at the same locus.
    const resolved = linear(storedAt("9-29", "0"), AT_10);
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 10, end: 30, strand: "forward", source: "sequence" },
      healed: {
        path: "metadata.snapgene.bindingSite",
        storedLabel: "9-29",
        derivedLabel: "10-29",
        matchCount: 1,
      },
    });
  });

  it("refuses an extra 5' base when no exact site exists", () => {
    const resolved = linear(storedAt("9-29", "0"), NO_SITE);
    expect(resolved).toMatchObject({
      ok: false,
      code: "adapter.primer-binding-stale",
      path: "metadata.snapgene.bindingSite",
    });
    expect(resolved.ok === false && resolved.message).toContain("9-29");
  });

  it("keeps an exact stored span unchanged", () => {
    // The tolerance must not alter today's exact result byte for byte.
    const resolved = linear(storedAt("10-29", "0"), AT_10);
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 10, end: 30, strand: "forward", source: "snapgene.bindingSite" },
      healed: null,
    });
  });

  it("keeps a stored 5'-anchored span whose primer carries a 3' tail", () => {
    // A 5'-anchored Add Primer record stores the annealed prefix as the binding
    // span while the full oligo carries a 3' tail. The `.dna` record has no
    // anchor field, so the span is accepted by reading it as the 5' prefix.
    const anchored: Primer = {
      ...primer({ snapgene: { bindingSite: { location: "10-29", boundStrand: "0" } } }),
      sequence: `${SEQUENCE}TTTT`,
    };
    const resolved = linear(anchored, AT_10);
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 10, end: 30, strand: "forward", source: "snapgene.bindingSite" },
      healed: null,
    });
  });

  it("resolves the preview window's throwaway candidate at a mismatched site", () => {
    // The hybridization preview projects a linear window document whose only
    // primer stores the window-local footprint in snapgene.bindingSite and
    // carries the full oligo. The same resolver verifies it, so a valid
    // single-isolated site keeps the candidate arc instead of a stale refusal.
    const windowResidues = residuesWithPayload(5, INTERNAL_MISMATCH);
    const resolved = linear(
      primer({ snapgene: { bindingSite: { location: "5-24", boundStrand: "0" } } }),
      windowResidues,
    );
    expect(resolved).toEqual({
      ok: true,
      binding: { start: 5, end: 25, strand: "forward", source: "snapgene.bindingSite" },
      healed: null,
    });
  });
});
