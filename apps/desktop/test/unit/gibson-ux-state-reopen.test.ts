/**
 * GU4: the committed primer choice survives reopen and an unchanged accept.
 *
 * The dialog itself is lane C's JSX, so this suite drives the pure seed and
 * commit helpers it consumes plus the real science call. The round trip asserts
 * byte-identical oligos, site extensions and product residues; the original
 * choice is checked as untouched, which is the pure half of Cancel's contract.
 */
import { describe, expect, it } from "vitest";
import {
  amplifyWithPrimers,
  assemblyScienceEngine,
  designOverlappingPrimers,
  runAssembly,
  type AssemblyFragmentDraft,
} from "../../src/renderer/src/assembly-model";
import {
  committedPrimerChoiceOf,
  primerChoiceAfterRegenerationChange,
  regenerationSeedOf,
  type PrimerChoice,
  type RegenerationAvailability,
} from "../../src/renderer/src/components/assembly/assembly-helpers";

/** Synthetic vector/insert from the shipped restriction fixture. */
const VECTOR =
  "AAGCCCAATAAACCACTCTGACTGGCCGAATAGGGATATAGGCAACGACATGTGCGGCGACCCGGGCGACAGTGACGCTTTCGCCGTTGCCTAAACCTATTTGAAGGAGTCTAGCAGCCGCAGTAAGGCACAATACCTCGTCCGTGTTACCAGACCAAACAAGACGTCCTCTTCAATGTTTAAATGACCCTCTCGTCATA"; // pragma: allowlist secret
const INSERT = "AAACCTTTCTACTATGTGTTCCGCAAGAATCAACAACTACAATGGCGCGTCGTGAATAAC";
const CUT = 63;
const OPEN_VECTOR = `${VECTOR.slice(CUT)}${VECTOR.slice(0, CUT)}`;

const SITES = [
  { fragmentIndex: 1, primer: "forward" as const, recognition: "CCCGGG", cutOffset: 3 },
  { fragmentIndex: 1, primer: "reverse" as const, recognition: "CCCGGG", cutOffset: 3 },
];

function choice(overrides: Partial<PrimerChoice> = {}): PrimerChoice {
  return {
    targetTmCelsius: 60,
    overlapMode: "fixed40",
    circularAssembly: true,
    amplifyVector: false,
    phosphorylate5Prime: false,
    regenerateSites: SITES,
    regenerateUpstream: true,
    regenerateDownstream: true,
    ...overrides,
  };
}

const AVAILABLE: RegenerationAvailability = {
  forward: {
    ok: true,
    target: {
      primer: "forward",
      enzyme: "SmaI",
      label: "SmaI (64)",
      recognition: "CCCGGG",
      cutOffset: 3,
    },
  },
  reverse: {
    ok: true,
    target: {
      primer: "reverse",
      enzyme: "SmaI",
      label: "SmaI (64)",
      recognition: "CCCGGG",
      cutOffset: 3,
    },
  },
};

const UNAVAILABLE_REASON = {
  code: "assembly.wizard.regeneration-site-not-found",
  message: "The downstream cut no longer splits a recognition site, so it cannot be restored",
};

function draft(key: string, name: string, residues: string, topology: "linear" | "circular") {
  return { key, name, residues, topology };
}

async function designAndAssemble(selected: PrimerChoice) {
  const engine = assemblyScienceEngine();
  const vector = draft("v", "Vector", OPEN_VECTOR, "circular");
  const insert = draft("i", "Insert", INSERT, "linear");
  const designed = await designOverlappingPrimers(engine, [vector, insert], selected);
  if (!designed.ok) return null;
  const pair = designed.pairs[1];
  if (pair === undefined) return null;
  const amplified = await amplifyWithPrimers(
    engine,
    insert satisfies AssemblyFragmentDraft,
    { forward: pair.forward.sequence, reverse: pair.reverse.sequence },
    false,
  );
  if (!amplified.ok) return null;
  const outcome = await runAssembly(engine, "gibson", [
    vector,
    draft("i", "Insert", amplified.residues, "linear"),
  ]);
  if (!outcome.ok) return null;
  const product = outcome.products[0];
  if (product === undefined) return null;
  return {
    oligos: designed.pairs.map((entry) => [entry.forward.sequence, entry.reverse.sequence]),
    extensions: [pair.forward.siteExtension, pair.reverse.siteExtension],
    product: product.residues,
    topology: product.topology,
  };
}

describe("GU4 committed primer choice", () => {
  it("reopens from the committed flags and clears only the side a source change made unavailable", () => {
    // ARRANGE
    const committed = choice();
    // ACT
    const reopened = regenerationSeedOf(committed, AVAILABLE);
    const changed = regenerationSeedOf(committed, {
      forward: AVAILABLE.forward,
      reverse: { ok: false, ...UNAVAILABLE_REASON },
    });
    const revised = primerChoiceAfterRegenerationChange(committed, {
      forward: AVAILABLE.forward,
      reverse: { ok: false, ...UNAVAILABLE_REASON },
    });
    // ASSERT
    expect(reopened).toEqual({
      regenerateUpstream: true,
      regenerateDownstream: true,
      unavailable: [],
    });
    expect(changed.regenerateUpstream).toBe(true);
    expect(changed.regenerateDownstream).toBe(false);
    expect(changed.unavailable).toEqual([{ side: "downstream", ...UNAVAILABLE_REASON }]);
    expect(revised.choice.regenerateUpstream).toBe(true);
    expect(revised.choice.regenerateDownstream).toBe(false);
    expect(revised.notice).toContain(UNAVAILABLE_REASON.message);
    // Cancel/read-only: deriving a seed never rewrites the committed choice.
    expect(committed.regenerateUpstream).toBe(true);
    expect(committed.regenerateDownstream).toBe(true);
  });

  it("commits the accepted choice exactly, and derives flags for older callers", () => {
    // ARRANGE
    const explicit = choice({ regenerateUpstream: false, regenerateDownstream: true });
    // Reason: an older caller has no flags at all; `exactOptionalPropertyTypes`
    // forbids writing `undefined` into an optional boolean.
    const legacy: PrimerChoice = {
      targetTmCelsius: 60,
      overlapMode: "fixed40",
      circularAssembly: true,
      amplifyVector: false,
      phosphorylate5Prime: false,
      regenerateSites: SITES,
    };
    // ACT
    const committed = committedPrimerChoiceOf(explicit);
    const derived = committedPrimerChoiceOf(legacy);
    // ASSERT
    expect(committed).toBe(explicit);
    expect(derived.regenerateUpstream).toBe(true);
    expect(derived.regenerateDownstream).toBe(true);
    expect(derived.regenerateSites).toEqual(SITES);
  });

  it("designs byte-identical oligos and product after reopen and unchanged accept", async () => {
    // ARRANGE
    const committed = committedPrimerChoiceOf(choice());
    const seed = regenerationSeedOf(committed, AVAILABLE);
    const reopened: PrimerChoice = {
      ...committed,
      regenerateUpstream: seed.regenerateUpstream,
      regenerateDownstream: seed.regenerateDownstream,
    };
    // ACT
    const accepted = committedPrimerChoiceOf(reopened);
    const first = await designAndAssemble(committed);
    const second = await designAndAssemble(accepted);
    // ASSERT
    expect(accepted).toEqual(committed);
    expect(first).not.toBeNull();
    expect(first?.extensions).toEqual(["GGG", "GGG"]);
    expect(second).toEqual(first);
  });
});
