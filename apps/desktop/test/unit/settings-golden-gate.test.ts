/**
 * Persisted Golden Gate settings.
 *
 * The group is untrusted input on read and required on every update, like the
 * other persisted groups. These tests pin the defaults, the read-only fallback
 * for older files, named refusals for unsupported/empty/duplicate sets and an
 * invalid default, exact custom round-trips, equality and update behavior.
 */
import { describe, expect, it } from "vitest";
import { GOLDEN_GATE_ENZYME_NAMES } from "@slapgene/science";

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
  GOLDEN_GATE_SETTINGS_ENZYME_NAMES,
  goldenGateSettingsEqual,
  goldenGateSettingsProblem,
  type GoldenGateSettings,
  type SettingsValues,
} from "../../src/shared/ipc";

const display = {
  showInfoPanel: true,
  showFeatureLabels: true,
  showCutsiteLabels: true,
  showReverseStrand: true,
  appearance: "system" as const,
};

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

function values(goldenGate: GoldenGateSettings): SettingsValues {
  return {
    general: { openFilesFullScreen: false },
    display,
    enzymeSets: { userSets: [] },
    hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    assembly: DEFAULT_ASSEMBLY_SETTINGS,
    goldenGate,
  };
}

const CUSTOM: GoldenGateSettings = {
  enabledEnzymes: ["BsaI", "SapI"],
  defaultEnzyme: "SapI",
  chooseSetWhenSimulating: false,
};

describe("golden gate settings group", () => {
  it("defaults to all nine supported enzymes, BsaI and choose-set on", () => {
    expect(GOLDEN_GATE_SETTINGS_ENZYME_NAMES).toEqual(GOLDEN_GATE_ENZYME_NAMES);
    expect(DEFAULT_GOLDEN_GATE_SETTINGS).toEqual({
      enabledEnzymes: [...GOLDEN_GATE_ENZYME_NAMES],
      defaultEnzyme: "BsaI",
      chooseSetWhenSimulating: true,
    });
    expect(DEFAULT_GOLDEN_GATE_SETTINGS.enabledEnzymes).toHaveLength(9);
  });

  it("loads a file that omits the group with defaults without writing it back", () => {
    const legacy = envelope({
      general: { openFilesFullScreen: false },
      display,
      enzymeSets: { userSets: [] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
    });
    const memory = memoryPort(legacy);
    const service = createSettings({ files: memory.port });

    expect(service.read()).toEqual({
      ok: true,
      settings: values(DEFAULT_GOLDEN_GATE_SETTINGS),
    });
    expect(memory.writes()).toBe(0);
    expect(memory.text()).toBe(legacy);
  });

  it("round-trips a custom subset, default and checkbox choice", () => {
    const text = serializeSettingsFile(values(CUSTOM));
    expect(JSON.parse(text)).toMatchObject({
      schemaVersion: SETTINGS_FILE_VERSION,
      settings: { goldenGate: CUSTOM },
    });
    expect(parseSettingsFile(text)).toEqual({ ok: true, settings: values(CUSTOM) });
  });

  it("requires the group on an update instead of silently resetting it", () => {
    const saved = serializeSettingsFile(values(CUSTOM));
    const memory = memoryPort(saved);
    const service = createSettings({ files: memory.port });

    expect(
      service.update({
        general: { openFilesFullScreen: false },
        display,
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(memory.writes()).toBe(0);
    expect(memory.text()).toBe(saved);
    expect(service.read()).toEqual({ ok: true, settings: values(CUSTOM) });
  });

  it("refuses a malformed group by shape and named setting path", () => {
    const base = {
      general: { openFilesFullScreen: false },
      display,
      enzymeSets: { userSets: [] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
    };
    const parse = (goldenGate: unknown): unknown =>
      parseSettingsFile(envelope({ ...base, goldenGate }));

    expect(parse(null)).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate" })],
    });
    expect(parse({ ...CUSTOM, unexpected: true })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate" })],
    });
    expect(parse({ ...CUSTOM, enabledEnzymes: "BsaI" })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate.enabledEnzymes" })],
    });
    expect(parse({ ...CUSTOM, enabledEnzymes: [] })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate.enabledEnzymes" })],
    });
    expect(parse({ ...CUSTOM, enabledEnzymes: ["BsaI", "EcoRI"] })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate.enabledEnzymes" })],
    });
    expect(parse({ ...CUSTOM, enabledEnzymes: ["BsaI", "BsaI"] })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate.enabledEnzymes" })],
    });
    expect(parse({ ...CUSTOM, defaultEnzyme: "EcoRI" })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate.defaultEnzyme" })],
    });
    expect(parse({ ...CUSTOM, enabledEnzymes: ["BsaI"], defaultEnzyme: "SapI" })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate.defaultEnzyme" })],
    });
    expect(parse({ ...CUSTOM, chooseSetWhenSimulating: "yes" })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.goldenGate.chooseSetWhenSimulating" })],
    });
  });

  it("refuses an invalid update without touching the stored file", () => {
    const saved = serializeSettingsFile(values(CUSTOM));
    const memory = memoryPort(saved);
    const service = createSettings({ files: memory.port });

    const refused = service.update(
      values({
        enabledEnzymes: ["BsaI"],
        defaultEnzyme: "SapI",
        chooseSetWhenSimulating: false,
      }),
    );
    expect(refused).toMatchObject({ ok: false, code: "invalid-payload" });
    if (refused.ok) return;
    expect(refused.diagnostics).toEqual([
      expect.objectContaining({ path: "$.goldenGate.defaultEnzyme" }),
    ]);
    expect(memory.writes()).toBe(0);
    expect(memory.text()).toBe(saved);
  });

  it("writes a valid update and reads it back", () => {
    const memory = memoryPort(null);
    const service = createSettings({ files: memory.port });

    expect(service.update(values(CUSTOM))).toEqual({ ok: true, settings: values(CUSTOM) });
    expect(memory.writes()).toBe(1);
    expect(service.read()).toEqual({ ok: true, settings: values(CUSTOM) });
  });

  it("compares settings by value with the enabled list treated as a set", () => {
    expect(goldenGateSettingsEqual(CUSTOM, { ...CUSTOM, enabledEnzymes: ["SapI", "BsaI"] })).toBe(
      true,
    );
    expect(goldenGateSettingsEqual(CUSTOM, { ...CUSTOM, defaultEnzyme: "BsaI" })).toBe(false);
    expect(goldenGateSettingsEqual(CUSTOM, { ...CUSTOM, chooseSetWhenSimulating: true })).toBe(
      false,
    );
    expect(goldenGateSettingsEqual(CUSTOM, { ...CUSTOM, enabledEnzymes: ["BsaI"] })).toBe(false);
  });

  it("reports a user-facing problem for invalid drafts and null for valid ones", () => {
    expect(goldenGateSettingsProblem(DEFAULT_GOLDEN_GATE_SETTINGS)).toBeNull();
    expect(goldenGateSettingsProblem(CUSTOM)).toBeNull();
    expect(
      goldenGateSettingsProblem({ ...DEFAULT_GOLDEN_GATE_SETTINGS, enabledEnzymes: [] }),
    ).toContain("at least one");
    expect(
      goldenGateSettingsProblem({
        enabledEnzymes: ["BsaI"],
        defaultEnzyme: "SapI",
        chooseSetWhenSimulating: true,
      }),
    ).toContain("default");
    expect(
      goldenGateSettingsProblem({
        ...DEFAULT_GOLDEN_GATE_SETTINGS,
        enabledEnzymes: ["BsaI", "BsaI"],
      }),
    ).toContain("repeats");
  });
});
