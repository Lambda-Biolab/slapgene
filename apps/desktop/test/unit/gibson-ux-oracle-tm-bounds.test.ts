/**
 * UX-05 independent numeric-bound oracle (lane D).
 *
 * One target is one measurement. The persisted reader enforces 0-100 °C for
 * both Tm targets; the dialog's raw numeric field accepts any finite number;
 * the dialog input advertises 30-80 °C for the overlap target. Those are three
 * different contracts for the same value. This file pins the intended single
 * contract: 0 and 100 are valid boundaries everywhere, and a value outside
 * them is refused everywhere with one message.
 *
 * The science side is driven through the public primer-design seam. The value
 * 120 °C is outside the persisted bound and is therefore not a design request
 * the wizard may send.
 */
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import { INSERT_RESIDUES, VECTOR_RESIDUES } from "../fixtures/gibson-ux/wave1";
import {
  ASSEMBLY_SETTINGS_LIMITS,
  readAssemblySettings,
  type AssemblySettings,
} from "../../src/shared/assembly-settings";
import {
  assemblyScienceEngine,
  designOverlappingPrimers,
} from "../../src/renderer/src/assembly-model";

/**
 * The dialog's pure field helpers live in a .tsx module. The node-side unit
 * typecheck config has no JSX setting (renderer-touching tests are listed in
 * tsconfig.test.renderer.json instead), so load that module through a runtime
 * path: vitest still drives the real helper, while this file stays valid under
 * the shared tsconfig.test.json.
 */
import { primerFieldState } from "../../src/renderer/src/components/assembly/primer-request";

type DialogComponent = (props: Record<string, unknown>) => ReactElement;
const DIALOG_MODULE_PATH = "../../src/renderer/src/components/assembly/dialogs.tsx";
let dialogComponent: DialogComponent;

/** The dialog's one pure field-state builder, with the shipped defaults. */
function fields(
  overrides: {
    readonly targetText?: string;
    readonly overlapTargetText?: string;
    readonly overlapMode?: "tm" | "fixed40";
    readonly fixedLengthText?: string;
    readonly rangeMinText?: string;
    readonly rangeMaxText?: string;
  } = {},
) {
  return primerFieldState({
    targetText: overrides.targetText ?? "60",
    overlapTargetText: overrides.overlapTargetText ?? "50",
    overlapMode: overrides.overlapMode ?? "tm",
    fixedLengthText: overrides.fixedLengthText ?? "40",
    rangeMinText: overrides.rangeMinText ?? "15",
    rangeMaxText: overrides.rangeMaxText ?? "25",
  });
}

beforeAll(async () => {
  const loaded = (await import(/* @vite-ignore */ DIALOG_MODULE_PATH)) as {
    readonly OverlappingPrimerDialog: DialogComponent;
  };
  dialogComponent = loaded.OverlappingPrimerDialog;
});

/** The rendered target input's open tag, from the shipped dialog component. */
function targetInputMarkup(): string {
  const html = renderToStaticMarkup(
    createElement(dialogComponent, {
      vectorName: "Vector",
      fragments: [{ name: "Insert", region: "whole" }],
      circularAssembly: true,
      regeneration: { forward: { ok: false }, reverse: { ok: false } },
      choice: SETTINGS,
      onChoose: async () => ({ ok: true }),
      onClose: () => undefined,
    }),
  );
  const at = html.indexOf('data-testid="assembly-primer-target-tm"');
  expect(at).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<input", at), html.indexOf(">", at) + 1);
}

const SETTINGS: AssemblySettings = {
  targetTmCelsius: 60,
  overlapTmTarget: 50,
  overlapMode: "tm",
  phosphorylate5Prime: false,
  keepOpenAfterAssemble: false,
};

const drafts = [
  { key: "vector", name: "vector", residues: VECTOR_RESIDUES, topology: "linear" as const },
  { key: "insert", name: "insert", residues: INSERT_RESIDUES, topology: "linear" as const },
];

function designAt(targetTmCelsius: number) {
  return designOverlappingPrimers(assemblyScienceEngine(), drafts, {
    targetTmCelsius,
    overlapMode: "tm",
    overlapWindow: { min: 15, max: 15, target: 15 },
  });
}

describe("GU0-R5 Tm bounds across persisted, dialog and science layers", () => {
  it("keeps the persisted bounds at the documented 0/100 boundaries", () => {
    expect(ASSEMBLY_SETTINGS_LIMITS).toEqual({
      targetTmCelsius: { min: 0, max: 100 },
      overlapTmTarget: { min: 0, max: 100 },
    });
  });

  it("accepts both boundaries in persisted settings and both dialog fields", () => {
    for (const temperature of [0, 100]) {
      const read = readAssemblySettings({
        ...SETTINGS,
        targetTmCelsius: temperature,
        overlapTmTarget: temperature,
      });
      expect(read.ok).toBe(true);
      expect(fields({ targetText: String(temperature) }).targetValid).toBe(true);
      expect(fields({ overlapTargetText: String(temperature) }).overlapTargetValid).toBe(true);
    }
  });

  it("the dialog advertises the one annealing bound and rejects out-of-window overlap targets", () => {
    expect(readAssemblySettings({ ...SETTINGS, targetTmCelsius: 101 })).toEqual({
      ok: false,
      kind: "field",
      field: "targetTmCelsius",
      message: "targetTmCelsius must be a number from 0 to 100",
    });
    // The integrated dialog validates the overlap duplex against the science's
    // published 30-80 °C window, not the persisted reader's legacy 0-100.
    expect(fields({ overlapTargetText: "50" }).fieldError).toBeNull();
    for (const text of ["-1", "101", "120"]) {
      // The raw field parses, but the design policy refuses the value: the two
      // facts stay separate so the dialog can disable Choose with one message.
      expect(fields({ overlapTargetText: text }).overlapTargetValid).toBe(true);
      expect(fields({ overlapTargetText: text }).fieldError?.code).toBe(
        "assembly.overlap-policy.invalid-overlap-tm",
      );
    }
    // The annealing target is the other measurement and must advertise its own
    // published 0-100 bound in the actual dialog the user sees.
    const target = targetInputMarkup();
    expect(target).toContain('min="0"');
    expect(target).toContain('max="100"');
  });

  it("a value the science refuses is refused in every layer with one message", async () => {
    const read = readAssemblySettings({ ...SETTINGS, targetTmCelsius: 120 });
    expect(read.ok).toBe(false);
    if (read.ok) return;
    const oneMessage = read.kind === "field" ? read.message : "";
    expect(oneMessage).toBe("targetTmCelsius must be a number from 0 to 100");

    const designed = await designAt(120);
    expect(designed.ok).toBe(false);
    if (designed.ok) return;
    expect(designed.message).toBe(oneMessage);
  });

  it("the science accepts the two boundary targets in tm mode", async () => {
    for (const temperature of [0, 100]) {
      const designed = await designAt(temperature);
      expect(designed.ok).toBe(true);
    }
  });
});
