/**
 * GP13-1: the assembly wizard's persisted design parameters.
 *
 * The stored `assembly` group seeds the primer design parameters of a fresh
 * dialog and is written back only after a successful Assemble. The declared
 * product topology, the vector amplification and the PCR-document box are
 * per-assembly choices: they must stay at the dialog's own defaults, so a
 * stored setting never changes a later dialog or redesigns a committed plan.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_ASSEMBLY_SETTINGS,
  assemblySettingsEqual,
  type AssemblySettings,
} from "../../src/shared/ipc";
import {
  assemblySettingsAfterAssemble,
  assemblyWithSharedOverlapPreference,
  assemblyWizardSeedOf,
} from "../../src/renderer/src/components/assembly/assembly-settings";
import type { PrimerChoice } from "../../src/renderer/src/components/assembly/assembly-helpers";

const CUSTOM: AssemblySettings = {
  targetTmCelsius: 62,
  overlapTmTarget: 47,
  overlapMode: "length",
  phosphorylate5Prime: true,
  keepOpenAfterAssemble: true,
};

/** One committed primer choice as the dialog holds it after a design. */
function primerChoice(overrides: Partial<PrimerChoice> = {}): PrimerChoice {
  return {
    targetTmCelsius: 62,
    overlapTmTarget: 47,
    overlapMode: "fixed40",
    circularAssembly: true,
    amplifyVector: true,
    phosphorylate5Prime: false,
    ...overrides,
  };
}

describe("assembly wizard parameters", () => {
  it("seeds only the documented primer parameters", () => {
    const seed = assemblyWizardSeedOf(DEFAULT_ASSEMBLY_SETTINGS, "gibson");
    expect(seed).toEqual({
      targetTmCelsius: 60,
      overlapTmTarget: 50,
      overlapMode: "tm",
      phosphorylate5Prime: false,
      // GU1 wiring (lane B2): the overlap request is now the stored group's
      // editable numbers, not a second copy of the mode's own row. The defaults
      // happen to be the same 15/25/20; the fixed arm is seeded alongside it.
      overlapWindow: { min: 15, max: 25, target: 20 },
      fixedOverlapLength: 40,
      // GX5: the meaning of the number is now published explicitly. An old
      // saved group without the field is v1-arm, never a shared-junction 40.
      overlapSemantics: "v1-arm",
    });
    // No per-assembly choice is seeded from the group.
    expect(Object.keys(seed).sort()).toEqual(
      [
        "fixedOverlapLength",
        "overlapMode",
        "overlapTmTarget",
        "overlapWindow",
        "phosphorylate5Prime",
        "targetTmCelsius",
        "overlapSemantics",
      ].sort(),
    );
  });

  it("seeds every stored parameter, mapping the fixed-length arm by name", () => {
    const seed = assemblyWizardSeedOf(CUSTOM, "gibson");
    expect(seed.targetTmCelsius).toBe(62);
    expect(seed.overlapTmTarget).toBe(47);
    expect(seed.phosphorylate5Prime).toBe(true);
    // The settings vocabulary says "length"; the science request's fixed option
    // is the documented 40-base arm.
    expect(seed.overlapMode).toBe("fixed40");
  });

  it("keeps Golden Gate's missing overlap window out of the seed", () => {
    const seed = assemblyWizardSeedOf(CUSTOM, "golden-gate");
    expect("overlapWindow" in seed).toBe(false);
  });

  it("writes only the design parameters and keeps the keep-open choice", () => {
    const written = assemblySettingsAfterAssemble(DEFAULT_ASSEMBLY_SETTINGS, primerChoice());
    expect(written).toEqual({
      targetTmCelsius: 62,
      overlapTmTarget: 47,
      overlapMode: "length",
      phosphorylate5Prime: false,
      keepOpenAfterAssemble: DEFAULT_ASSEMBLY_SETTINGS.keepOpenAfterAssemble,
      // GU1: the additive overlap request keeps its documented defaults until
      // the dialog supplies edited numbers.
      fixedOverlapLength: 40,
      overlapLengthMin: 15,
      overlapLengthMax: 25,
      overlapLengthTarget: 20,
    });
    // No per-assembly choice reaches the stored group.
    expect(Object.keys(written).sort()).toEqual(
      [
        "fixedOverlapLength",
        "keepOpenAfterAssemble",
        "overlapLengthMax",
        "overlapLengthMin",
        "overlapLengthTarget",
        "overlapMode",
        "overlapTmTarget",
        "phosphorylate5Prime",
        "targetTmCelsius",
      ].sort(),
    );
  });

  it("round-trips a stored group through the seed and the write", () => {
    const seed = assemblyWizardSeedOf(CUSTOM, "gibson");
    const written = assemblySettingsAfterAssemble(CUSTOM, primerChoice(seed));
    expect(assemblySettingsEqual(written, CUSTOM)).toBe(true);
    expect(written.overlapMode).toBe("length");
  });

  it("detects a change so an unchanged Assemble writes nothing", () => {
    expect(assemblySettingsEqual(CUSTOM, { ...CUSTOM })).toBe(true);
    expect(assemblySettingsEqual(CUSTOM, { ...CUSTOM, targetTmCelsius: 61 })).toBe(false);
    expect(assemblySettingsEqual(CUSTOM, { ...CUSTOM, overlapMode: "tm" })).toBe(false);
    expect(assemblySettingsEqual(CUSTOM, { ...CUSTOM, keepOpenAfterAssemble: false })).toBe(false);
  });

  it("keeps a stored target when the design never recorded one", () => {
    const written = assemblySettingsAfterAssemble(CUSTOM, {
      overlapMode: "tm",
      amplifyVector: false,
      circularAssembly: true,
      phosphorylate5Prime: false,
    });
    expect(written.targetTmCelsius).toBe(62);
    expect(written.overlapTmTarget).toBe(47);
    expect(written.overlapMode).toBe("tm");
  });

  it("R3: compares the version field by its legacy v1-arm default", () => {
    expect(assemblySettingsEqual(CUSTOM, { ...CUSTOM, overlapSemantics: "v1-arm" })).toBe(true);
    expect(assemblySettingsEqual(CUSTOM, { ...CUSTOM, overlapSemantics: "v2-shared" })).toBe(false);
    expect(
      assemblySettingsEqual(
        { ...CUSTOM, overlapSemantics: "v2-shared" },
        { ...CUSTOM, overlapSemantics: "v2-shared" },
      ),
    ).toBe(true);
  });

  it("R3: writes the committed semantic value without rewriting a legacy group", () => {
    // A legacy group with no field stays byte-identical when the choice is v1.
    const v1 = assemblySettingsAfterAssemble(CUSTOM, primerChoice({ overlapSemantics: "v1-arm" }));
    expect(Object.hasOwn(v1, "overlapSemantics")).toBe(false);
    // A deliberate v2 choice adds the field explicitly.
    const v2 = assemblySettingsAfterAssemble(
      CUSTOM,
      primerChoice({ overlapSemantics: "v2-shared" }),
    );
    expect(v2.overlapSemantics).toBe("v2-shared");
    // A group that already stores the field updates it from the committed choice.
    const stored = { ...CUSTOM, overlapSemantics: "v2-shared" as const };
    const back = assemblySettingsAfterAssemble(
      stored,
      primerChoice({ overlapSemantics: "v1-arm" }),
    );
    expect(back.overlapSemantics).toBe("v1-arm");
  });

  it("VF06E: seeds a v2-shared dialog into fixed mode when stored mode is range/Tm", () => {
    // The default stored mode is tm (range); v2 supports only fixed length.
    const stored: AssemblySettings = {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      overlapSemantics: "v2-shared",
      fixedOverlapLength: 41,
    };
    const seed = assemblyWizardSeedOf(stored, "gibson");
    expect(seed.overlapSemantics).toBe("v2-shared");
    expect(seed.overlapMode).toBe("fixed40");
    expect(seed.fixedOverlapLength).toBe(41);
    // v1 seeding stays unchanged for the same stored shape.
    const v1 = assemblyWizardSeedOf(
      { ...DEFAULT_ASSEMBLY_SETTINGS, fixedOverlapLength: 41 },
      "gibson",
    );
    expect(v1.overlapSemantics).toBe("v1-arm");
    expect(v1.overlapMode).toBe("tm");
    expect(v1.fixedOverlapLength).toBe(41);
  });

  it("VF06E: a v2 committed fixed choice round-trips through the existing writer", () => {
    const stored: AssemblySettings = {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      overlapMode: "length",
      fixedOverlapLength: 41,
      overlapSemantics: "v2-shared",
    };
    const seed = assemblyWizardSeedOf(stored, "gibson");
    const committed: PrimerChoice = {
      ...seed,
      amplifyVector: false,
      circularAssembly: true,
      overlapMode: "fixed40",
      fixedOverlapLength: 41,
      overlapSemantics: "v2-shared",
    };
    const written = assemblySettingsAfterAssemble(stored, committed);
    expect(written.overlapSemantics).toBe("v2-shared");
    expect(written.overlapMode).toBe("length");
    expect(written.fixedOverlapLength).toBe(41);
    expect(assemblySettingsEqual(written, stored)).toBe(true);
  });

  it("VF06E: keeps the stored overlap mode unchanged for modes that design no primers", () => {
    const stored: AssemblySettings = {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      overlapMode: "tm",
      overlapSemantics: "v2-shared",
    };
    for (const mode of ["golden-gate", "in-fusion"] as const) {
      const seed = assemblyWizardSeedOf(stored, mode);
      expect(seed.overlapMode, mode).toBe("tm");
      const written = assemblySettingsAfterAssemble(stored, {
        ...seed,
        amplifyVector: false,
        circularAssembly: true,
      });
      expect(written.overlapMode, mode).toBe("tm");
      expect(assemblySettingsEqual(written, stored), mode).toBe(true);
    }
  });

  it("VF06E: Preferences opt-in writes v2 and off writes explicit v1 without touching legacy", () => {
    const legacy: AssemblySettings = { ...DEFAULT_ASSEMBLY_SETTINGS };
    expect(Object.hasOwn(legacy, "overlapSemantics")).toBe(false);

    const optedIn = assemblyWithSharedOverlapPreference(legacy, true);
    expect(optedIn.overlapSemantics).toBe("v2-shared");
    expect(optedIn).toMatchObject({
      targetTmCelsius: legacy.targetTmCelsius,
      overlapTmTarget: legacy.overlapTmTarget,
      overlapMode: legacy.overlapMode,
      keepOpenAfterAssemble: legacy.keepOpenAfterAssemble,
      fixedOverlapLength: legacy.fixedOverlapLength,
    });
    expect(Object.hasOwn(legacy, "overlapSemantics")).toBe(false);

    const optedOut = assemblyWithSharedOverlapPreference(optedIn, false);
    expect(optedOut.overlapSemantics).toBe("v1-arm");
    expect(optedOut).toMatchObject({
      targetTmCelsius: legacy.targetTmCelsius,
      overlapTmTarget: legacy.overlapTmTarget,
      overlapMode: legacy.overlapMode,
      keepOpenAfterAssemble: legacy.keepOpenAfterAssemble,
    });
  });
});
