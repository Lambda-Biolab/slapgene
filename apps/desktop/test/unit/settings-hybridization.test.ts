/**
 * The persisted primer-hybridization policy.
 *
 * The policy is stored settings, so it is untrusted input on every read and
 * required on every write. These tests pin the three behaviors the dialog
 * depends on: an older file keeps the frozen default, a custom policy
 * round-trips exactly, and a malformed policy is refused at its own path.
 * `effectiveHybridizationPolicy` is the one resolution rule the dialog and the
 * document-level analysis share, so its boundary is pinned here too.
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
  type HybridizationSettings,
  type SettingsValues,
} from "../../src/shared/ipc";
import {
  effectiveHybridizationPolicy,
  hybridizationPolicyEquals,
  hybridizationSettingsWithPolicy,
} from "../../src/shared/hybridization";

const display = {
  showInfoPanel: true,
  showFeatureLabels: true,
  showCutsiteLabels: true,
  showReverseStrand: true,
  appearance: "system" as const,
};

const CUSTOM: HybridizationSettings = {
  smallTemplatePolicy: {
    mismatchPolicy: "exact",
    minimumAnnealedBases: 12,
    minimumTmCelsius: 18.5,
  },
  largeTemplatePolicy: {
    mismatchPolicy: "single-isolated",
    minimumAnnealedBases: 20,
    minimumTmCelsius: null,
  },
  largeTemplateThresholdBases: 5_000,
};

function envelope(settings: Record<string, unknown>): string {
  return JSON.stringify({ schemaVersion: SETTINGS_FILE_VERSION, settings });
}

function memoryPort(initial: string | null): {
  readonly port: SettingsFilePort;
  writes(): number;
} {
  let stored = initial;
  let writes = 0;
  return {
    writes: () => writes,
    port: {
      readSettings: () => stored,
      writeSettings: (bytes) => {
        writes += 1;
        stored = new TextDecoder().decode(bytes);
      },
    },
  };
}

function values(hybridization: HybridizationSettings): SettingsValues {
  return {
    general: { openFilesFullScreen: false },
    display,
    enzymeSets: { userSets: [] },
    hybridization,
    assembly: DEFAULT_ASSEMBLY_SETTINGS,
    goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
  };
}

describe("hybridization settings", () => {
  it("keeps the frozen policy for a file written before it existed", () => {
    const parsed = parseSettingsFile(
      envelope({ general: { openFilesFullScreen: false }, display }),
    );
    expect(parsed).toEqual({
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
  });

  it("round-trips both template policies and the threshold exactly", () => {
    expect(parseSettingsFile(serializeSettingsFile(values(CUSTOM)))).toEqual({
      ok: true,
      settings: values(CUSTOM),
    });
  });

  it("requires the policy on an update instead of resetting it", () => {
    const memory = memoryPort(null);
    const service = createSettings({ files: memory.port });
    expect(
      service.update({
        general: { openFilesFullScreen: false },
        display,
        enzymeSets: { userSets: [] },
      }),
    ).toMatchObject({ ok: false, code: "invalid-payload" });
    expect(memory.writes()).toBe(0);
  });

  it("refuses each malformed member at its own path", () => {
    const base = {
      general: { openFilesFullScreen: false },
      display,
      enzymeSets: { userSets: [] },
      assembly: DEFAULT_ASSEMBLY_SETTINGS,
      goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    };
    const parse = (hybridization: unknown): unknown =>
      parseSettingsFile(envelope({ ...base, hybridization }));

    expect(
      parse({
        ...DEFAULT_HYBRIDIZATION_SETTINGS,
        largeTemplateThresholdBases: 0,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ path: "$.hybridization.largeTemplateThresholdBases" }),
      ],
    });
    expect(
      parse({
        ...DEFAULT_HYBRIDIZATION_SETTINGS,
        largeTemplateThresholdBases: 12.5,
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ path: "$.hybridization.largeTemplateThresholdBases" }),
      ],
    });
    expect(
      parse({
        ...DEFAULT_HYBRIDIZATION_SETTINGS,
        smallTemplatePolicy: {
          mismatchPolicy: "fuzzy",
          minimumAnnealedBases: 8,
          minimumTmCelsius: 10,
        },
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ path: "$.hybridization.smallTemplatePolicy.mismatchPolicy" }),
      ],
    });
    expect(
      parse({
        ...DEFAULT_HYBRIDIZATION_SETTINGS,
        largeTemplatePolicy: {
          mismatchPolicy: "exact",
          minimumAnnealedBases: 0,
          minimumTmCelsius: 10,
        },
      }),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({
          path: "$.hybridization.largeTemplatePolicy.minimumAnnealedBases",
        }),
      ],
    });
    expect(
      parse({
        ...DEFAULT_HYBRIDIZATION_SETTINGS,
        smallTemplatePolicy: {
          mismatchPolicy: "exact",
          minimumAnnealedBases: 8,
          minimumTmCelsius: 10,
          unexpected: true,
        },
      }),
    ).toMatchObject({ ok: false });
  });

  it("accepts and round-trips an optional anchoring", () => {
    const anchored: HybridizationSettings = {
      ...CUSTOM,
      smallTemplatePolicy: { ...CUSTOM.smallTemplatePolicy, anchoring: "5-prime" },
    };
    expect(parseSettingsFile(serializeSettingsFile(values(anchored)))).toEqual({
      ok: true,
      settings: values(anchored),
    });
    const parsed = parseSettingsFile(serializeSettingsFile(values(anchored)));
    expect(parsed.ok && parsed.settings.hybridization.smallTemplatePolicy.anchoring).toBe(
      "5-prime",
    );
  });

  it("refuses an unknown anchoring at its own path", () => {
    expect(
      parseSettingsFile(
        envelope({
          general: { openFilesFullScreen: false },
          display,
          enzymeSets: { userSets: [] },
          assembly: DEFAULT_ASSEMBLY_SETTINGS,
          goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
          hybridization: {
            ...DEFAULT_HYBRIDIZATION_SETTINGS,
            smallTemplatePolicy: {
              mismatchPolicy: "exact",
              minimumAnnealedBases: 8,
              minimumTmCelsius: 10,
              anchoring: "middle",
            },
          },
        }),
      ),
    ).toMatchObject({
      ok: false,
      diagnostics: [
        expect.objectContaining({ path: "$.hybridization.smallTemplatePolicy.anchoring" }),
      ],
    });
  });

  it("selects the large policy at the threshold, not above it", () => {
    expect(effectiveHybridizationPolicy(CUSTOM, 4_999)).toBe(CUSTOM.smallTemplatePolicy);
    expect(effectiveHybridizationPolicy(CUSTOM, 5_000)).toBe(CUSTOM.largeTemplatePolicy);
    expect(effectiveHybridizationPolicy(CUSTOM, 5_001)).toBe(CUSTOM.largeTemplatePolicy);
  });

  it("falls back to the small policy for a length that cannot name a document", () => {
    expect(effectiveHybridizationPolicy(CUSTOM, -1)).toBe(CUSTOM.smallTemplatePolicy);
    expect(effectiveHybridizationPolicy(CUSTOM, 5_000.5)).toBe(CUSTOM.smallTemplatePolicy);
  });

  it("writes only the policy slot the document length selects", () => {
    const changed: HybridizationSettings = {
      smallTemplatePolicy: CUSTOM.smallTemplatePolicy,
      largeTemplatePolicy: {
        mismatchPolicy: "exact",
        minimumAnnealedBases: 30,
        minimumTmCelsius: null,
      },
      largeTemplateThresholdBases: CUSTOM.largeTemplateThresholdBases,
    };
    expect(hybridizationSettingsWithPolicy(CUSTOM, 4_999, changed.smallTemplatePolicy)).toEqual({
      ...CUSTOM,
      smallTemplatePolicy: changed.smallTemplatePolicy,
    });
    expect(hybridizationSettingsWithPolicy(CUSTOM, 5_000, changed.largeTemplatePolicy)).toEqual({
      ...CUSTOM,
      largeTemplatePolicy: changed.largeTemplatePolicy,
    });
    expect(hybridizationSettingsWithPolicy(CUSTOM, -1, changed.smallTemplatePolicy)).toEqual({
      ...CUSTOM,
      smallTemplatePolicy: changed.smallTemplatePolicy,
    });
  });

  it("compares policies member by member", () => {
    expect(hybridizationPolicyEquals(CUSTOM.smallTemplatePolicy, CUSTOM.smallTemplatePolicy)).toBe(
      true,
    );
    expect(hybridizationPolicyEquals(CUSTOM.smallTemplatePolicy, CUSTOM.largeTemplatePolicy)).toBe(
      false,
    );
    expect(
      hybridizationPolicyEquals(CUSTOM.smallTemplatePolicy, {
        ...CUSTOM.smallTemplatePolicy,
        minimumTmCelsius: null,
      }),
    ).toBe(false);
  });
});
