/**
 * The Preferences Primers tab.
 *
 * The desktop unit suite has no DOM, so the section is rendered to static
 * markup and the assertions read the controls the window receives: both
 * template policies, the threshold, and the inline refusal that blocks Save.
 * The persisted values themselves are covered by `settings-hybridization`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PrimersSection } from "../../src/renderer/src/components/PreferencesPrimers";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  DEFAULT_GOLDEN_GATE_SETTINGS,
  DEFAULT_HYBRIDIZATION_SETTINGS,
  type SettingsValues,
} from "../../src/shared/ipc";

function settings(overrides: Partial<SettingsValues> = {}): SettingsValues {
  return {
    general: { openFilesFullScreen: false },
    display: {
      showInfoPanel: true,
      showFeatureLabels: true,
      showCutsiteLabels: true,
      showReverseStrand: true,
      appearance: "system",
    },
    enzymeSets: { userSets: [] },
    hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    assembly: DEFAULT_ASSEMBLY_SETTINGS,
    goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
    ...overrides,
  };
}

function render(draft: SettingsValues, errors: Readonly<Record<string, string>> = {}): string {
  return renderToStaticMarkup(
    createElement(PrimersSection, {
      draft,
      errors,
      onDraft: () => undefined,
      onErrors: () => undefined,
    }),
  );
}

describe("Preferences Primers section", () => {
  it("shows both policies, their defaults and the threshold", () => {
    const markup = render(settings());
    expect(markup).toContain('data-testid="preference-primer-small"');
    expect(markup).toContain('data-testid="preference-primer-large"');
    expect(markup).toContain('data-testid="preference-primer-small-anchoring"');
    expect(markup).toContain('data-testid="preference-primer-large-anchoring"');
    expect(markup).toContain('data-testid="preference-primer-small-mismatch"');
    expect(markup).toContain('data-testid="preference-primer-large-mismatch"');
    expect(markup).toContain('data-testid="preference-primer-small-bases"');
    expect(markup).toContain('data-testid="preference-primer-small-tm"');
    expect(markup).toContain('data-testid="preference-primer-large-bases"');
    expect(markup).toContain('data-testid="preference-primer-large-tm"');
    expect(markup).toContain('data-testid="preference-primer-threshold"');
    // Both policies default to the frozen 8-base, 10 °C exact match.
    expect(markup.match(/value="8"/gu)).toHaveLength(2);
    expect(markup.match(/value="10"/gu)).toHaveLength(2);
    expect(markup).toContain('value="1500"');
    expect(markup).toContain("Exact match");
    expect(markup).toContain("At most one internal mismatch");
    // Both template policies default to the 3' anchor.
    expect(markup.match(/value="3-prime" selected=""/gu)).toHaveLength(2);
    expect(markup).toContain("5′ end");
    // The empty Tm field is the explicit no-floor state, not a missing control.
    expect(markup).not.toContain('data-testid="preference-primer-error"');
  });

  it("renders a stored custom policy instead of the defaults", () => {
    const markup = render(
      settings({
        hybridization: {
          smallTemplatePolicy: {
            mismatchPolicy: "single-isolated",
            anchoring: "5-prime",
            minimumAnnealedBases: 14,
            minimumTmCelsius: null,
          },
          largeTemplatePolicy: {
            mismatchPolicy: "exact",
            minimumAnnealedBases: 22,
            minimumTmCelsius: 35.5,
          },
          largeTemplateThresholdBases: 2400,
        },
      }),
    );
    expect(markup).toContain('value="14"');
    expect(markup).toContain('value="22"');
    expect(markup).toContain('value="35.5"');
    expect(markup).toContain('value="2400"');
    // The stored 5' anchor is rendered as the selected option, not a hidden default.
    expect(markup.match(/value="5-prime" selected=""/gu)).toHaveLength(1);
    expect(markup).toContain("Applies below 2400 bases.");
    expect(markup).toContain("Applies at or above 2400 bases.");
  });

  it("shows the refusal that keeps Save disabled", () => {
    const markup = render(settings(), { threshold: "Large-template threshold cannot be empty." });
    expect(markup).toContain('data-testid="preference-primer-error"');
    expect(markup).toContain("Large-template threshold cannot be empty.");
  });
});
