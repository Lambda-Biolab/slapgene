/**
 * Golden Gate Settings dialog static markup and validation.
 *
 * The unit suite has no DOM, so the dialog renders to static markup. These
 * tests read the controls the user gets (nine enzyme checkboxes, the enabled
 * default select, the choose-set checkbox, reset/cancel/save), the focus and
 * modal contract, and the disabled Save with its visible reason for an invalid
 * draft. The persisted values themselves are covered by settings-golden-gate.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GoldenGateSettingsDialog } from "../../src/renderer/src/components/GoldenGateSettingsDialog";
import {
  DEFAULT_GOLDEN_GATE_SETTINGS,
  GOLDEN_GATE_SETTINGS_ENZYME_NAMES,
  type GoldenGateSettings,
} from "../../src/shared/ipc";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const COMPONENTS_DIR = path.resolve(TEST_DIR, "../../src/renderer/src/components");

function markup(settings: GoldenGateSettings = DEFAULT_GOLDEN_GATE_SETTINGS): string {
  return renderToStaticMarkup(
    createElement(GoldenGateSettingsDialog, {
      settings,
      onSave: async () => null,
      onClose: () => undefined,
    }),
  );
}

/** The open button tag carrying `testId`. */
function buttonMarkup(html: string, testId: string): string {
  const at = html.indexOf(`data-testid="${testId}"`);
  expect(at, testId).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<button", at), html.indexOf(">", at) + 1);
}

describe("Golden Gate Settings dialog", () => {
  it("is a labelled modal with the heading the user reads", () => {
    const html = markup();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-labelledby="golden-gate-settings-dialog-title"');
    expect(html).toContain(">Golden Gate Settings</h2>");
    expect(html).toContain('data-testid="golden-gate-settings-dialog"');
  });

  it("renders the nine supported enzymes checked by default and BsaI selected", () => {
    const html = markup();
    for (const name of GOLDEN_GATE_SETTINGS_ENZYME_NAMES) {
      expect(html, name).toContain(`data-testid="golden-gate-settings-enzyme-${name}"`);
      expect(html, name).toContain(`<span>${name}</span>`);
    }
    expect(html.match(/data-testid="golden-gate-settings-enzyme-/gu)).toHaveLength(9);
    expect(html).toContain('data-testid="golden-gate-settings-default-enzyme"');
    expect(html).toContain('<option value="BsaI" selected="">BsaI</option>');
    expect(html).toContain('data-testid="golden-gate-settings-choose-set"');
    expect(html).toContain("Choose the enabled set when simulating Golden Gate Assembly");
    expect(html).toContain('data-testid="golden-gate-settings-reset"');
    expect(html).toContain('data-testid="golden-gate-settings-cancel"');
    expect(html).toContain('data-testid="golden-gate-settings-save"');
  });

  it("shows saved custom values and keeps the default select on the enabled set", () => {
    const html = markup({
      enabledEnzymes: ["SapI", "BsaI"],
      defaultEnzyme: "SapI",
      chooseSetWhenSimulating: false,
    });
    expect(html).toContain('<option value="SapI" selected="">SapI</option>');
    expect(html).toContain('<option value="BsaI">BsaI</option>');
    expect(html).toContain('<option value="BbsI" disabled="">BbsI</option>');
    expect(html.match(/<option /gu)).toHaveLength(GOLDEN_GATE_SETTINGS_ENZYME_NAMES.length);
    expect(html).toContain('data-testid="golden-gate-settings-save"');
    expect(html).not.toContain('data-testid="golden-gate-settings-error"');
  });

  it("marks Save disabled with a visible reason when unchanged", () => {
    const html = markup();
    expect(buttonMarkup(html, "golden-gate-settings-save")).toContain('disabled=""');
    expect(html).toContain("No changes to save.");
    expect(buttonMarkup(html, "golden-gate-settings-reset")).toContain('disabled=""');
  });

  it("refuses an invalid draft with a visible error and keeps Save disabled", () => {
    const html = markup({
      enabledEnzymes: ["BsaI"],
      defaultEnzyme: "SapI",
      chooseSetWhenSimulating: true,
    });
    expect(html).toContain('data-testid="golden-gate-settings-error"');
    expect(html).toContain("The default Golden Gate enzyme must be one of the enabled enzymes.");
    expect(html).toContain('role="alert"');
    expect(buttonMarkup(html, "golden-gate-settings-save")).toContain('disabled=""');
    expect(html).toContain("Reset Defaults");
  });

  it("scopes its stylesheet under the dialog's own prefix", () => {
    const css = readFileSync(path.join(COMPONENTS_DIR, "golden-gate-settings-dialog.css"), "utf8");
    expect(css).toContain(".golden-gate-settings-dialog");
    expect(css).not.toMatch(/^\.modal\s*\{/mu);
  });
});
