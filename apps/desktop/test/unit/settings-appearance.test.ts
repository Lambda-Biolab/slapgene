import { describe, expect, it } from "vitest";
import {
  LEGACY_SETTINGS_APPEARANCE,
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
  type SettingsValues,
  type ThemePreference,
} from "../../src/shared/ipc";

/** An in-memory settings file that records every write. */
function memoryPort(initial: string | null): {
  readonly port: SettingsFilePort;
  readonly writes: Uint8Array[];
  text(): string | null;
} {
  let stored = initial;
  const writes: Uint8Array[] = [];
  return {
    writes,
    port: {
      readSettings: () => stored,
      writeSettings: (bytes) => {
        writes.push(bytes);
        stored = new TextDecoder().decode(bytes);
      },
    },
    text: () => stored,
  };
}

function values(appearance: ThemePreference): SettingsValues {
  return {
    general: { openFilesFullScreen: false },
    display: {
      showInfoPanel: true,
      showFeatureLabels: true,
      showCutsiteLabels: true,
      showReverseStrand: true,
      appearance,
    },
    enzymeSets: { userSets: [{ name: "Mine", enzymes: ["EcoRI"] }] },
    hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    assembly: DEFAULT_ASSEMBLY_SETTINGS,
    goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
  };
}

function fileWith(display: Record<string, unknown>): string {
  return JSON.stringify({
    schemaVersion: SETTINGS_FILE_VERSION,
    settings: {
      general: { openFilesFullScreen: false },
      display,
      enzymeSets: { userSets: [{ name: "Mine", enzymes: ["BamHI"] }] },
    },
  });
}

describe("appearance settings", () => {
  it("defaults a new install to system and keeps resolving it at runtime", () => {
    const parsed = parseSettingsFile(null);
    expect(parsed).toMatchObject({ ok: true });
    if (!parsed.ok) return;
    expect(parsed.settings.display.appearance).toBe("system");
  });

  it("loads a legacy file without appearance as light and keeps every other value", () => {
    const legacy = fileWith({
      showInfoPanel: false,
      showFeatureLabels: false,
      showCutsiteLabels: true,
      showReverseStrand: false,
    });
    const parsed = parseSettingsFile(legacy);
    expect(parsed).toMatchObject({
      ok: true,
      settings: {
        general: { openFilesFullScreen: false },
        display: {
          showInfoPanel: false,
          showFeatureLabels: false,
          showCutsiteLabels: true,
          showReverseStrand: false,
          appearance: LEGACY_SETTINGS_APPEARANCE,
        },
        enzymeSets: { userSets: [{ name: "Mine", enzymes: ["BamHI"] }] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
    expect(LEGACY_SETTINGS_APPEARANCE).toBe("light");
  });

  it("round-trips each accepted preference and keeps system on disk", () => {
    for (const preference of ["light", "dark", "system"] as const) {
      const text = serializeSettingsFile(values(preference));
      expect(JSON.parse(text)).toMatchObject({
        schemaVersion: SETTINGS_FILE_VERSION,
        settings: { display: { appearance: preference } },
      });
      expect(parseSettingsFile(text)).toEqual({ ok: true, settings: values(preference) });
    }
  });

  it("refuses an invalid stored value by name without touching the file", () => {
    const corrupt = fileWith({
      showInfoPanel: true,
      showFeatureLabels: true,
      showCutsiteLabels: true,
      showReverseStrand: true,
      appearance: "sepia",
    });
    const memory = memoryPort(corrupt);
    const service = createSettings({ files: memory.port });

    const read = service.read();
    expect(read).toMatchObject({ ok: false, code: "invalid-settings" });
    if (read.ok) return;
    expect(read.diagnostics).toEqual([
      expect.objectContaining({ code: "settings.invalid", path: "$.display.appearance" }),
    ]);

    // A refused file refuses every write too: it is never repaired in place.
    expect(service.update(values("dark"))).toMatchObject({
      ok: false,
      code: "invalid-settings",
    });
    expect(memory.writes).toHaveLength(0);
    expect(memory.text()).toBe(corrupt);
  });

  it("refuses an update that omits appearance instead of erasing it", () => {
    const saved = serializeSettingsFile(values("dark"));
    const memory = memoryPort(saved);
    const service = createSettings({ files: memory.port });

    const refused = service.update({
      general: { openFilesFullScreen: false },
      display: {
        showInfoPanel: true,
        showFeatureLabels: true,
        showCutsiteLabels: true,
        showReverseStrand: true,
      },
      enzymeSets: { userSets: [] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    });
    expect(refused).toMatchObject({ ok: false, code: "invalid-payload" });
    if (refused.ok) return;
    expect(refused.diagnostics).toEqual([
      expect.objectContaining({ code: "settings.invalid", path: "$.display.appearance" }),
    ]);
    expect(memory.writes).toHaveLength(0);
    expect(service.read()).toEqual({ ok: true, settings: values("dark") });
  });

  it("refuses an invalid update value by name at the appearance path", () => {
    const memory = memoryPort(null);
    const service = createSettings({ files: memory.port });
    const refused = service.update({
      general: { openFilesFullScreen: false },
      display: {
        showInfoPanel: true,
        showFeatureLabels: true,
        showCutsiteLabels: true,
        showReverseStrand: true,
        appearance: "sepia",
      },
      enzymeSets: { userSets: [] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    });
    expect(refused).toMatchObject({ ok: false, code: "invalid-payload" });
    if (refused.ok) return;
    expect(refused.diagnostics).toEqual([
      expect.objectContaining({ code: "settings.invalid", path: "$.display.appearance" }),
    ]);
    expect(memory.writes).toHaveLength(0);
  });

  it("persists a chosen preference and writes it on the next save of a migrated file", () => {
    const legacy = fileWith({
      showInfoPanel: true,
      showFeatureLabels: true,
      showCutsiteLabels: true,
      showReverseStrand: true,
    });
    const memory = memoryPort(legacy);
    const service = createSettings({ files: memory.port });

    expect(service.read()).toEqual({
      ok: true,
      settings: {
        general: { openFilesFullScreen: false },
        display: values(LEGACY_SETTINGS_APPEARANCE).display,
        enzymeSets: { userSets: [{ name: "Mine", enzymes: ["BamHI"] }] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
    expect(service.update(values("dark"))).toEqual({ ok: true, settings: values("dark") });
    const written = memory.text();
    expect(written).not.toBeNull();
    if (written === null) return;
    expect(JSON.parse(written)).toEqual({
      schemaVersion: SETTINGS_FILE_VERSION,
      settings: values("dark"),
    });
    expect(Object.keys(JSON.parse(written).settings.display)).toEqual([
      "showInfoPanel",
      "showFeatureLabels",
      "showCutsiteLabels",
      "showReverseStrand",
      "appearance",
    ]);
  });
});
