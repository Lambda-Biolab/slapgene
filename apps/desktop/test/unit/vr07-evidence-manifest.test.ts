import { describe, expect, it } from "vitest";

import {
  VR07_EXPECTED_ENTRY_COUNT,
  VR07_STATES,
  VR07_THEMES,
  VR07_VIEWPORTS,
  buildVr07Manifest,
  summarizeVr07Coverage,
  validateVr07Entries,
  type Vr07CaptureEntry,
} from "../evidence/lib/vr07-manifest";

function makeEntry(
  stateId: string,
  variant: string,
  theme: (typeof VR07_THEMES)[number],
  viewport: (typeof VR07_VIEWPORTS)[number],
): Vr07CaptureEntry {
  const definition = VR07_STATES.find((state) => state.id === stateId);
  if (definition === undefined) throw new Error(`unknown state ${stateId}`);
  const captureId = `${stateId}-${variant}-${viewport.label}-${theme}`;
  return {
    schemaVersion: 1,
    requirementSystem: "VF06VR",
    requirementId: definition.requirementId,
    relatedRequirements: definition.relatedRequirements,
    stateId,
    state: definition.description,
    variant,
    captureId,
    theme,
    viewport,
    deviceScaleFactor: 1,
    zoom: 1,
    runtime: {
      runtimeCommit: "1111111111111111111111111111111111111111",
      runtimeTree: "2222222222222222222222222222222222222222",
      buildId: "tree-2222222222222222222222222222222222222222",
      ovePin: "b52e94f5e444054e5b93530eaf87382e9158b225", // pragma: allowlist secret
    },
    electronVersion: "45.3.1",
    chromiumVersion: "144.0.0.0",
    platform: "linux",
    arch: "x64",
    nodeVersion: "v24.13.1",
    fixture: {
      id: `fixture-${stateId}`,
      source: "test",
      synthetic: true,
      stressHarness: stateId === "V09",
      files: [{ name: "fixture.gb", role: "input", sha256: "a".repeat(64), bytes: 10 }],
      note: null,
    },
    expected: { stateId, variant },
    workflow: { command: "test" },
    applicationState: { state: "ready" },
    measurements: { entries: 1 },
    assertions: ["present"],
    capturedAt: "2026-12-19T00:00:00.000Z",
    testName: "vr07 manifest test",
    screenshotPath: `docs/qa/vf/vr07/${captureId}.png`,
    screenshotSha256: captureId.padEnd(64, "0").slice(0, 64),
    screenshotWidth: viewport.width,
    screenshotHeight: viewport.height,
    screenshotBytes: 100,
    jsonPath: `docs/qa/vf/vr07/${captureId}.json`,
    review: {
      reviewer: null,
      date: null,
      verdict: "PENDING_INDEPENDENT_REVIEW",
      residual: null,
    },
  };
}

function completeEntries(): Vr07CaptureEntry[] {
  const entries: Vr07CaptureEntry[] = [];
  for (const state of VR07_STATES) {
    for (const variant of state.variants) {
      for (const theme of VR07_THEMES) {
        for (const viewport of VR07_VIEWPORTS) {
          entries.push(makeEntry(state.id, variant, theme, viewport));
        }
      }
    }
  }
  return entries;
}

describe("VR07 evidence matrix validation", () => {
  it("requires 24 states with V19, V24, V11 final-row and V22/V23 split-pair variants at 8 conditions", () => {
    const entries = completeEntries();
    expect(VR07_STATES).toHaveLength(24);
    expect(VR07_EXPECTED_ENTRY_COUNT).toBe(240);
    expect(entries).toHaveLength(240);
    expect(validateVr07Entries(entries)).toEqual([]);
    const summary = summarizeVr07Coverage(entries);
    expect(summary.totalEntries).toBe(240);
    expect(summary.uniqueScreenshotHashes).toBe(240);
    expect(summary.duplicates).toEqual([]);
    expect(summary.byState["V19"]).toBe(16);
    expect(summary.byState["V24"]).toBe(24);
    expect(summary.byState["V11"]).toBe(16);
    expect(summary.byState["V22"]).toBe(16);
    expect(summary.byState["V23"]).toBe(16);
    expect(summary.byState["V01"]).toBe(8);
    expect(summary.byStateVariant["V24:blocked"]).toBe(8);
    expect(summary.byStateVariant["V11:final-row"]).toBe(8);
    expect(summary.byStateVariant["V22:map"]).toBe(8);
    expect(summary.byStateVariant["V22:preparation"]).toBe(8);
    expect(summary.byStateVariant["V23:map"]).toBe(8);
    expect(summary.byStateVariant["V23:preparation"]).toBe(8);
    expect(summary.byTheme).toEqual({ light: 120, dark: 120 });
  });

  it("pins the deliberate variant list for extra V11/V22/V23 evidence", () => {
    const definition = (id: string) => VR07_STATES.find((state) => state.id === id);
    expect(definition("V11")?.variants).toEqual(["default", "final-row"]);
    expect(definition("V22")?.variants).toEqual(["map", "preparation"]);
    expect(definition("V23")?.variants).toEqual(["map", "preparation"]);
  });

  it("fails the manifest when any required condition is missing", () => {
    const entries = completeEntries().slice(1);
    const errors = validateVr07Entries(entries);
    expect(errors[0]).toContain("matrix has 239 entries");
    expect(errors.some((error) => error.startsWith("missing matrix entry "))).toBe(true);
    expect(() => buildVr07Manifest({ generatedAt: "2026-12-19T00:00:00.000Z", entries })).toThrow(
      /incomplete/u,
    );
  });

  it("rejects unexpected state entries and duplicate screenshot hashes", () => {
    const complete = completeEntries();
    const duplicateHash = complete[0]!.screenshotSha256;
    const entries = [
      ...complete.map((entry, index) =>
        index === 1 ? { ...entry, screenshotSha256: duplicateHash } : entry,
      ),
      {
        ...complete[0]!,
        stateId: "V99",
        captureId: "V99-default-1280x800-light",
      },
    ];
    const errors = validateVr07Entries(entries);
    expect(
      errors.some((error) => error.includes("unexpected matrix entry V99|default|light|1280x800")),
    ).toBe(true);
    expect(errors.some((error) => error.includes("duplicate screenshot hash"))).toBe(true);
  });

  it("rejects missing provenance/state fields, bad fixture hashes and non-synthetic stress flags", () => {
    const complete = completeEntries();
    const broken = complete.map((entry) => {
      if (entry.captureId !== "V01-default-1280x800-light") return entry;
      return {
        ...entry,
        workflow: {},
        applicationState: {},
        measurements: {},
        assertions: [],
        fixture: {
          ...entry.fixture,
          stressHarness: true,
          synthetic: false,
          files: [{ name: "fixture.gb", role: "input", sha256: "not-a-hash", bytes: 0 }],
        },
        review: { ...entry.review, verdict: "UNKNOWN" as never },
      };
    });
    const errors = validateVr07Entries(broken);
    for (const expected of [
      "V01-default-1280x800-light: workflow",
      "V01-default-1280x800-light: applicationState",
      "V01-default-1280x800-light: measurements",
      "V01-default-1280x800-light: assertions",
      "V01-default-1280x800-light: fixture.files[0].sha256",
      "V01-default-1280x800-light: fixture.files[0].bytes",
      "V01-default-1280x800-light: stressHarness fixture must also be marked synthetic",
      "V01-default-1280x800-light: review.verdict",
    ]) {
      expect(errors).toContain(expected);
    }
  });
});
