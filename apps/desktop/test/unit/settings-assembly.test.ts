/**
 * The persisted assembly-wizard design parameters.
 *
 * The group is stored settings, so it is untrusted input on every read and
 * required on every write. These tests pin the four behaviors the wizard and
 * the Preferences dialog depend on: an older file keeps the documented
 * defaults, a custom group round-trips exactly, a malformed member is refused
 * at its own path, and a refused update never resets an unrelated group.
 *
 * Only the design parameters and the keep-open choice are stored. The declared
 * product topology, the vector amplification and the PCR-document box are
 * per-assembly choices, so a group that tries to persist one is refused as an
 * unknown key rather than silently accepted.
 */
import { describe, expect, it } from "vitest";

import {
  SETTINGS_FILE_VERSION,
  createSettings,
  parseSettingsFile,
  serializeSettingsFile,
  type SettingsFilePort,
} from "../../src/main/settings";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  DEFAULT_GOLDEN_GATE_SETTINGS,
  DEFAULT_HYBRIDIZATION_SETTINGS,
  type AssemblySettings,
  type SettingsValues,
} from "../../src/shared/ipc";

const display = {
  showInfoPanel: true,
  showFeatureLabels: true,
  showCutsiteLabels: true,
  showReverseStrand: true,
  appearance: "system" as const,
};

/** GU1's additive overlap request, written as the reader's documented defaults. */
const GU1_OVERLAP_DEFAULTS = {
  fixedOverlapLength: 40,
  overlapLengthMin: 15,
  overlapLengthMax: 25,
  overlapLengthTarget: 20,
} as const;

const CUSTOM: AssemblySettings = {
  targetTmCelsius: 62,
  overlapTmTarget: 48,
  overlapMode: "length",
  phosphorylate5Prime: true,
  keepOpenAfterAssemble: true,
  ...GU1_OVERLAP_DEFAULTS,
};

/** The four-member assembly group GP13-1 shipped before phosphorylation. */
const GP13_1_ASSEMBLY: Omit<AssemblySettings, "phosphorylate5Prime"> = {
  targetTmCelsius: 62,
  overlapTmTarget: 48,
  overlapMode: "length",
  keepOpenAfterAssemble: true,
};

const ENZYME_SETS = {
  userSets: [{ name: "Mine", enzymes: ["EcoRI", "BamHI"] }],
} as const;

function envelope(settings: Record<string, unknown>): string {
  return JSON.stringify({ schemaVersion: SETTINGS_FILE_VERSION, settings });
}

function memoryPort(initial: string | null): {
  readonly port: SettingsFilePort;
  writes(): number;
  text(): string | null;
} {
  let stored = initial;
  let writes = 0;
  return {
    writes: () => writes,
    text: () => stored,
    port: {
      readSettings: () => stored,
      writeSettings: (bytes) => {
        writes += 1;
        stored = new TextDecoder().decode(bytes);
      },
    },
  };
}

function values(assembly: AssemblySettings): SettingsValues {
  return {
    general: { openFilesFullScreen: false },
    display,
    enzymeSets: { userSets: [] },
    hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    assembly,
    goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
  };
}

describe("assembly settings", () => {
  it("keeps the documented defaults for a file written before the group existed", () => {
    expect(
      parseSettingsFile(envelope({ general: { openFilesFullScreen: false }, display })),
    ).toEqual({
      ok: true,
      settings: {
        general: { openFilesFullScreen: false },
        display,
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
    // The defaults are the values the wizard used before they were persisted.
    expect(DEFAULT_ASSEMBLY_SETTINGS).toEqual({
      targetTmCelsius: 60,
      overlapTmTarget: 50,
      overlapMode: "tm",
      phosphorylate5Prime: false,
      keepOpenAfterAssemble: false,
      ...GU1_OVERLAP_DEFAULTS,
    });
  });

  it("loads a GP13-1 four-member group with phosphorylation defaulted to false", () => {
    const stored = {
      general: { openFilesFullScreen: true },
      display,
      enzymeSets: ENZYME_SETS,
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: GP13_1_ASSEMBLY,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    };
    expect(parseSettingsFile(envelope(stored))).toEqual({
      ok: true,
      settings: {
        ...stored,
        assembly: {
          ...GP13_1_ASSEMBLY,
          phosphorylate5Prime: false,
          ...GU1_OVERLAP_DEFAULTS,
        },
      },
    });

    // The fallback tolerates only the missing optional member; an unknown key
    // and a bad legacy value are still refused at their own paths.
    expect(
      parseSettingsFile(
        envelope({ ...stored, assembly: { ...GP13_1_ASSEMBLY, unexpected: true } }),
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly" })],
    });
    expect(
      parseSettingsFile(
        envelope({ ...stored, assembly: { ...GP13_1_ASSEMBLY, targetTmCelsius: 101 } }),
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly.targetTmCelsius" })],
    });
  });

  it("round-trips a custom group exactly", () => {
    expect(parseSettingsFile(serializeSettingsFile(values(CUSTOM)))).toEqual({
      ok: true,
      settings: values(CUSTOM),
    });
  });

  it("requires the group on an update instead of resetting it", () => {
    const memory = memoryPort(null);
    const service = createSettings({ files: memory.port });
    expect(
      service.update({
        general: { openFilesFullScreen: false },
        display,
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(memory.writes()).toBe(0);
  });

  it("refuses each malformed member at its own path", () => {
    const base = {
      general: { openFilesFullScreen: false },
      display,
      enzymeSets: { userSets: [] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    };
    const parse = (assembly: unknown): unknown =>
      parseSettingsFile(envelope({ ...base, assembly }));

    expect(parse({ ...CUSTOM, targetTmCelsius: 101 })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly.targetTmCelsius" })],
    });
    expect(parse({ ...CUSTOM, targetTmCelsius: "60" })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly.targetTmCelsius" })],
    });
    expect(parse({ ...CUSTOM, overlapTmTarget: -1 })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly.overlapTmTarget" })],
    });
    expect(parse({ ...CUSTOM, overlapMode: "fixed40" })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly.overlapMode" })],
    });
    expect(parse({ ...CUSTOM, phosphorylate5Prime: "yes" })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly.phosphorylate5Prime" })],
    });
    expect(parse({ ...CUSTOM, keepOpenAfterAssemble: null })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.assembly.keepOpenAfterAssemble" })],
    });
    expect(parse({ ...CUSTOM, unexpected: true })).toMatchObject({ ok: false });
  });

  it("refuses a group that tries to persist a per-assembly choice", () => {
    const base = {
      general: { openFilesFullScreen: false },
      display,
      enzymeSets: { userSets: [] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    };
    // The previous draft persisted these; they are per-assembly choices and
    // must not reach the file, so the shape refuses them by name.
    for (const extra of [
      { productTopology: "linear" },
      { amplifyVector: true },
      { savePcrDocuments: true },
    ]) {
      expect(
        parseSettingsFile(envelope({ ...base, assembly: { ...CUSTOM, ...extra } })),
      ).toMatchObject({
        ok: false,
        diagnostics: [expect.objectContaining({ path: "$.assembly" })],
      });
    }
  });

  it("never resets an unrelated group when the assembly group is refused", () => {
    const saved = serializeSettingsFile({
      general: { openFilesFullScreen: true },
      display,
      enzymeSets: ENZYME_SETS,
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: CUSTOM,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    });
    const memory = memoryPort(saved);
    const service = createSettings({ files: memory.port });
    expect(
      service.update({
        general: { openFilesFullScreen: true },
        display,
        enzymeSets: ENZYME_SETS,
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: { ...CUSTOM, overlapMode: "both" },
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(memory.writes()).toBe(0);
    expect(memory.text()).toBe(saved);
    // The enzyme sets, the policy and the stored assembly group all survive.
    expect(service.read()).toEqual({
      ok: true,
      settings: {
        general: { openFilesFullScreen: true },
        display,
        enzymeSets: ENZYME_SETS,
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: CUSTOM,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
  });

  it("writes a valid assembly update beside the other groups", () => {
    const memory = memoryPort(null);
    const service = createSettings({ files: memory.port });
    expect(
      service.update({
        general: { openFilesFullScreen: false },
        display,
        enzymeSets: ENZYME_SETS,
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: CUSTOM,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      }),
    ).toEqual({
      ok: true,
      settings: {
        general: { openFilesFullScreen: false },
        display,
        enzymeSets: ENZYME_SETS,
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: CUSTOM,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
    expect(memory.writes()).toBe(1);
  });

  it("R3: writes overlapSemantics only when present and round-trips it through save/reload", () => {
    // A legacy group without the version field serializes exactly as before.
    expect(serializeSettingsFile(values(CUSTOM))).not.toContain("overlapSemantics");
    const v2 = { ...CUSTOM, overlapSemantics: "v2-shared" as const };
    const saved = serializeSettingsFile(values(v2));
    expect(saved).toContain('"overlapSemantics": "v2-shared"');
    // Reload reads the explicit value, and a rewrite keeps the file identical.
    const memory = memoryPort(saved);
    const service = createSettings({ files: memory.port });
    expect(service.read()).toEqual({ ok: true, settings: values(v2) });
    expect(service.update(values(v2))).toEqual({ ok: true, settings: values(v2) });
    expect(memory.text()).toBe(saved);
  });
});
