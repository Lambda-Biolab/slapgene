/**
 * GP13-1 — a four-member persisted group loads with `phosphorylate5Prime`
 * defaulted to false, an unknown key is refused, and the seed/write helpers map
 * the members by hand.
 *
 * Independent derivation
 * ----------------------
 * The GP13-1 group written before the phosphorylation member existed had these
 * four members, and only these:
 *
 *   { targetTmCelsius: 64, overlapTmTarget: 48,
 *     overlapMode: "length", keepOpenAfterAssemble: true }
 *
 * Reading it must yield the same four values plus `phosphorylate5Prime: false`;
 * the absent member is defaulted, never invented. An unrecognised key makes the
 * group a shape failure rather than being silently ignored.
 *
 * The seed maps the stored vocabulary to the wizard's own: `"length"` becomes
 * the fixed-40 arm and `"tm"` stays `"tm"`; the overlap window is the mode's
 * own (15-25, target 20 for Gibson), never a stored value. The write helper
 * keeps `keepOpenAfterAssemble` and every member the dialog did not change.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_ASSEMBLY_SETTINGS,
  readAssemblySettings,
} from "../../src/shared/assembly-settings";
import {
  assemblySettingsAfterAssemble,
  assemblyWizardSeedOf,
} from "../../src/renderer/src/components/assembly/assembly-settings";
import type { PrimerChoice } from "../../src/renderer/src/components/assembly/assembly-helpers";

/** The exact group GP13-1 wrote in its four-member era. */
const GP13_1_GROUP = Object.freeze({
  targetTmCelsius: 64,
  overlapTmTarget: 48,
  overlapMode: "length",
  keepOpenAfterAssemble: true,
});

function choice(overrides: Partial<PrimerChoice> = {}): PrimerChoice {
  return {
    targetTmCelsius: 64,
    overlapTmTarget: 48,
    overlapMode: "tm",
    amplifyVector: false,
    phosphorylate5Prime: true,
    ...overrides,
  };
}

describe("GP13-1 persisted assembly group", () => {
  it("loads the four-member group with phosphorylate5Prime false", () => {
    const read = readAssemblySettings(GP13_1_GROUP);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.assembly).toEqual({
      targetTmCelsius: 64,
      overlapTmTarget: 48,
      overlapMode: "length",
      phosphorylate5Prime: false,
      keepOpenAfterAssemble: true,
      // GU1's additive overlap request defaults, written by the reader.
      fixedOverlapLength: 40,
      overlapLengthMin: 15,
      overlapLengthMax: 25,
      overlapLengthTarget: 20,
    });
    // The absent member is the documented default, not a guessed true.
    expect(read.assembly.phosphorylate5Prime).toBe(DEFAULT_ASSEMBLY_SETTINGS.phosphorylate5Prime);
  });

  it("refuses an unknown key instead of ignoring it", () => {
    const read = readAssemblySettings({ ...GP13_1_GROUP, phosphorylateFivePrime: true });
    expect(read).toEqual({ ok: false, kind: "shape" });
  });

  it("names the one member whose value is the wrong type", () => {
    const read = readAssemblySettings({ ...GP13_1_GROUP, targetTmCelsius: "64" });
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.kind).toBe("field");
    if (read.kind !== "field") return;
    expect(read.field).toBe("targetTmCelsius");
  });
});

describe("GP13-1 seed and write mapping", () => {
  it("seeds the stored parameters and maps the fixed-length arm by name", () => {
    const read = readAssemblySettings(GP13_1_GROUP);
    if (!read.ok) throw new Error("the four-member group must load");
    const seed = assemblyWizardSeedOf(read.assembly, "gibson");

    expect(seed.targetTmCelsius).toBe(64);
    expect(seed.overlapTmTarget).toBe(48);
    expect(seed.phosphorylate5Prime).toBe(false);
    // Settings store "length"; the science request's fixed arm is fixed40.
    expect(seed.overlapMode).toBe("fixed40");
    // The overlap window is the Gibson mode's own row, not a stored default.
    expect(seed.overlapWindow).toEqual({ min: 15, max: 25, target: 20 });
  });

  it("writes the design parameters and keeps the untouched members", () => {
    const read = readAssemblySettings(GP13_1_GROUP);
    if (!read.ok) throw new Error("the four-member group must load");
    const written = assemblySettingsAfterAssemble(read.assembly, choice());

    expect(written).toEqual({
      targetTmCelsius: 64,
      overlapTmTarget: 48,
      // "tm" from the dialog maps back to the stored "tm".
      overlapMode: "tm",
      phosphorylate5Prime: true,
      // Never the dialog's: the Preferences dialog owns this member.
      keepOpenAfterAssemble: true,
      // GU1: an older group's absent overlap request keeps the defaults.
      fixedOverlapLength: 40,
      overlapLengthMin: 15,
      overlapLengthMax: 25,
      overlapLengthTarget: 20,
    });
  });

  it("keeps the stored target when the design never recorded one", () => {
    const read = readAssemblySettings(GP13_1_GROUP);
    if (!read.ok) throw new Error("the four-member group must load");
    const written = assemblySettingsAfterAssemble(read.assembly, {
      overlapMode: "fixed40",
      amplifyVector: false,
      phosphorylate5Prime: false,
    });
    expect(written.targetTmCelsius).toBe(64);
    expect(written.overlapTmTarget).toBe(48);
    expect(written.overlapMode).toBe("length");
    expect(written.phosphorylate5Prime).toBe(false);
  });
});
