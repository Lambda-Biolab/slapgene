import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  SETTINGS_LIMITS,
  createSettings,
  parseSettingsFile,
  serializeSettingsFile,
  type SettingsFilePort,
} from "../../src/main/settings";
import { createSettingsFilePort } from "../../src/main/node-ports";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  DEFAULT_GOLDEN_GATE_SETTINGS,
  DEFAULT_HYBRIDIZATION_SETTINGS,
  type ThemePreference,
} from "../../src/shared/ipc";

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

/** The display group with today's render: both label groups and both strands. */
function display(
  overrides: Partial<{
    readonly showInfoPanel: boolean;
    readonly showFeatureLabels: boolean;
    readonly showCutsiteLabels: boolean;
    readonly showReverseStrand: boolean;
    readonly appearance: ThemePreference;
  }> = {},
) {
  return {
    showInfoPanel: true,
    showFeatureLabels: true,
    showCutsiteLabels: true,
    showReverseStrand: true,
    appearance: "system" as ThemePreference,
    ...overrides,
  };
}

describe("settings file", () => {
  it("treats a missing file as the defaults", () => {
    expect(parseSettingsFile(null)).toEqual({ ok: true, settings: DEFAULT_SETTINGS });
    // The default display values are today's render, not a new one.
    expect(DEFAULT_SETTINGS.display).toEqual(display());
    const service = createSettings({ files: memoryPort(null).port });
    expect(service.read()).toEqual({ ok: true, settings: DEFAULT_SETTINGS });
  });

  it("round-trips the exact supported values", () => {
    const values = {
      general: { openFilesFullScreen: true },
      display: display({ showInfoPanel: false, showCutsiteLabels: false }),
      enzymeSets: {
        userSets: [{ name: "Mine", enzymes: ["EcoRI", "BamHI"] }],
      },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    };
    const text = serializeSettingsFile(values);
    expect(parseSettingsFile(text)).toEqual({ ok: true, settings: values });
  });

  it("loads an older file without enzymeSets or the view toggles as the defaults", () => {
    const text =
      '{"schemaVersion":1,"settings":{"general":{"openFilesFullScreen":false},"display":{"showInfoPanel":true}}}';
    expect(parseSettingsFile(text)).toEqual({
      ok: true,
      settings: {
        general: { openFilesFullScreen: false },
        // A file written before appearance existed keeps today's light look.
        display: display({ appearance: "light" }),
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
  });

  it("refuses an update that omits the view toggles instead of resetting them", () => {
    const saved = serializeSettingsFile({
      general: { openFilesFullScreen: false },
      display: display({ showFeatureLabels: false, showReverseStrand: false }),
      enzymeSets: { userSets: [] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    });
    const memory = memoryPort(saved);
    const service = createSettings({ files: memory.port });
    // An outdated renderer's payload names the display group but not the toggles.
    expect(
      service.update({
        general: { openFilesFullScreen: false },
        display: { showInfoPanel: true },
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(memory.writes).toHaveLength(0);
    expect(memory.text()).toBe(saved);
    // The user's choices are still what the next read returns.
    expect(service.read()).toEqual({
      ok: true,
      settings: {
        general: { openFilesFullScreen: false },
        display: display({ showFeatureLabels: false, showReverseStrand: false }),
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
  });

  it("refuses a partial or non-boolean view toggle group", () => {
    const base = {
      general: { openFilesFullScreen: false },
      enzymeSets: { userSets: [] },
    };
    const parse = (value: Record<string, unknown>): unknown =>
      parseSettingsFile(
        JSON.stringify({ schemaVersion: 1, settings: { ...base, display: value } }),
      );
    expect(parse({ showInfoPanel: true, showFeatureLabels: true })).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.display" })],
    });
    expect(
      parse({
        showInfoPanel: true,
        showFeatureLabels: "no",
        showCutsiteLabels: true,
        showReverseStrand: true,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [expect.objectContaining({ path: "$.display.showFeatureLabels" })],
    });
    expect(
      parse({
        showInfoPanel: true,
        showFeatureLabels: true,
        showCutsiteLabels: true,
        showReverseStrand: true,
        extra: 1,
      }),
    ).toMatchObject({ ok: false });
  });

  it("refuses malformed enzyme sets", () => {
    const base = {
      general: { openFilesFullScreen: false },
      display: { showInfoPanel: true },
    };
    const parse = (enzymeSets: unknown): unknown =>
      parseSettingsFile(JSON.stringify({ schemaVersion: 1, settings: { ...base, enzymeSets } }));
    expect(parse({ userSets: "no" })).toMatchObject({ ok: false });
    expect(parse({ userSets: [{ name: "", enzymes: ["EcoRI"] }] })).toMatchObject({
      ok: false,
    });
    expect(
      parse({
        userSets: [
          { name: "Mine", enzymes: ["EcoRI"] },
          { name: "mine", enzymes: ["BamHI"] },
        ],
      }),
    ).toMatchObject({ ok: false, message: expect.stringContaining("unique") });
    expect(parse({ userSets: [] })).toMatchObject({ ok: true });
  });

  it("refuses malformed JSON, unknown keys, wrong versions and non-booleans", () => {
    expect(parseSettingsFile("{")).toMatchObject({ ok: false });
    expect(
      parseSettingsFile(
        '{"schemaVersion":1,"settings":{"general":{"openFilesFullScreen":false,"extra":true},"display":{"showInfoPanel":true}}}',
      ),
    ).toMatchObject({ ok: false });
    expect(
      parseSettingsFile(
        '{"schemaVersion":2,"settings":{"general":{"openFilesFullScreen":false},"display":{"showInfoPanel":true}}}',
      ),
    ).toMatchObject({ ok: false, message: expect.stringContaining("schema version") });
    expect(
      parseSettingsFile(
        '{"schemaVersion":1,"settings":{"general":{"openFilesFullScreen":"no"},"display":{"showInfoPanel":true}}}',
      ),
    ).toMatchObject({ ok: false });
  });

  it("writes validated values and refuses invalid update payloads", () => {
    const memory = memoryPort(null);
    const service = createSettings({ files: memory.port });
    const updated = service.update({
      general: { openFilesFullScreen: true },
      display: display({ showInfoPanel: false }),
      enzymeSets: { userSets: [{ name: "Mine", enzymes: ["EcoRI"] }] },
      hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    });
    expect(updated).toEqual({
      ok: true,
      settings: {
        general: { openFilesFullScreen: true },
        display: display({ showInfoPanel: false }),
        enzymeSets: { userSets: [{ name: "Mine", enzymes: ["EcoRI"] }] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      },
    });
    expect(memory.writes).toHaveLength(1);
    expect(memory.text()).toBe(
      serializeSettingsFile({
        general: { openFilesFullScreen: true },
        display: display({ showInfoPanel: false }),
        enzymeSets: { userSets: [{ name: "Mine", enzymes: ["EcoRI"] }] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      }),
    );

    expect(
      service.update({
        general: { openFilesFullScreen: true },
        display: { showInfoPanel: 1 },
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(
      service.update({ general: { openFilesFullScreen: true }, display: { showInfoPanel: true } }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(memory.writes).toHaveLength(1);
  });

  it("never overwrites a corrupt settings file", () => {
    const corrupt = '{"schemaVersion":1,"settings":';
    const memory = memoryPort(corrupt);
    const service = createSettings({ files: memory.port });
    expect(service.read()).toMatchObject({ ok: false, code: "invalid-settings" });
    expect(
      service.update({
        general: { openFilesFullScreen: false },
        display: { showInfoPanel: true },
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      }),
    ).toMatchObject({ ok: false, code: "invalid-settings" });
    expect(memory.writes).toHaveLength(0);
    expect(memory.text()).toBe(corrupt);
  });

  it("treats an unreadable file as a refusal and a failed write as a named refusal", () => {
    const unreadable = createSettings({
      files: {
        readSettings: () => {
          throw new Error("denied");
        },
        writeSettings: () => undefined,
      },
    });
    expect(unreadable.read()).toMatchObject({ ok: false, code: "invalid-settings" });

    const failing = createSettings({
      files: {
        readSettings: () => null,
        writeSettings: () => {
          throw new Error("disk full");
        },
      },
    });
    expect(
      failing.update({
        general: { openFilesFullScreen: false },
        display: display(),
        enzymeSets: { userSets: [] },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      }),
    ).toMatchObject({ ok: false, code: "settings-failed" });
  });
});

describe("settings file port", () => {
  it("refuses corrupt bytes and leaves the previous file intact", () => {
    const root = mkdtempSync(path.join(tmpdir(), "opengene-r7c-settings-"));
    try {
      const target = path.join(root, "settings.json");
      const corrupt = Buffer.concat([
        Buffer.from('{"schemaVersion":1,"settings":'),
        Buffer.from([0xff]),
      ]);
      writeFileSync(target, corrupt);
      const service = createSettings({ files: createSettingsFilePort(root) });
      expect(service.read()).toMatchObject({ ok: false, code: "invalid-settings" });
      expect(
        service.update({
          general: { openFilesFullScreen: true },
          display: { showInfoPanel: false },
        }),
      ).toMatchObject({ ok: false, code: "invalid-settings" });
      expect(readFileSync(target).equals(corrupt)).toBe(true);
      expect(readdirSync(root)).toEqual(["settings.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses an oversized file without replacing it", () => {
    const root = mkdtempSync(path.join(tmpdir(), "opengene-r7c-settings-"));
    try {
      const target = path.join(root, "settings.json");
      const oversized = Buffer.alloc(SETTINGS_LIMITS.maxFileBytes + 1, 0x20);
      writeFileSync(target, oversized);
      const service = createSettings({ files: createSettingsFilePort(root) });
      expect(service.read()).toMatchObject({ ok: false, code: "invalid-settings" });
      expect(
        service.update({
          general: { openFilesFullScreen: true },
          display: { showInfoPanel: false },
        }),
      ).toMatchObject({ ok: false, code: "invalid-settings" });
      expect(readFileSync(target).equals(oversized)).toBe(true);
      expect(readdirSync(root)).toEqual(["settings.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes the exact validated values through the durable port", () => {
    const root = mkdtempSync(path.join(tmpdir(), "opengene-r7c-settings-"));
    try {
      const target = path.join(root, "settings.json");
      const service = createSettings({ files: createSettingsFilePort(root) });
      const values = {
        general: { openFilesFullScreen: true },
        display: display({ showInfoPanel: false }),
        enzymeSets: {
          userSets: [{ name: "Mine", enzymes: ["EcoRI", "BamHI"] }],
        },
        hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
        assembly: DEFAULT_ASSEMBLY_SETTINGS,
        goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
      };
      expect(service.update(values)).toEqual({ ok: true, settings: values });
      expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({
        schemaVersion: 1,
        settings: values,
      });
      expect(readdirSync(root)).toEqual(["settings.json"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
