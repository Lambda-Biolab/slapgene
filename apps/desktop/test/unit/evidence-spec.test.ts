import { describe, expect, it } from "vitest";
import {
  DEFAULT_FIXTURE,
  DEFAULT_WINDOW,
  validateCaptureSpec,
  validateCaptureSpecs,
  type CaptureSpec,
} from "../evidence/lib/spec";

function validSpec(overrides: Partial<CaptureSpec> = {}): CaptureSpec {
  return {
    id: "main-window-puc19-1600x1000",
    requirementId: "G18 evidence harness",
    fixture: DEFAULT_FIXTURE,
    window: DEFAULT_WINDOW,
    zoom: 1,
    theme: "light",
    readySelector: '[data-testid="ove-surface-map"]',
    volatileRegions: [
      {
        id: "status-message",
        selector: '[data-testid="status-message"]',
        reason: "transient async status",
      },
    ],
    ...overrides,
  };
}

describe("evidence capture spec validation", () => {
  it("accepts a fully pinned spec", () => {
    expect(validateCaptureSpec(validSpec())).toEqual([]);
  });

  it("accepts an explicitly empty mask list", () => {
    expect(validateCaptureSpec(validSpec({ volatileRegions: [] }))).toEqual([]);
  });

  it("rejects a missing or malformed id and requirement", () => {
    expect(validateCaptureSpec(validSpec({ id: "Main Window" }))).toContain(
      "id must match ^[a-z0-9][a-z0-9-]*$",
    );
    expect(validateCaptureSpec(validSpec({ requirementId: "  " }))).toContain(
      "requirementId must be non-empty free text",
    );
  });

  it("rejects a fixture that is absolute or escapes the repository", () => {
    expect(validateCaptureSpec(validSpec({ fixture: "/etc/passwd" }))).toContain(
      "fixture must be repo-relative and may not escape the repository",
    );
    expect(validateCaptureSpec(validSpec({ fixture: "tests/../../secret.gb" }))).toContain(
      "fixture must be repo-relative and may not escape the repository",
    );
  });

  it("rejects a window below the documented floor or a non-integer size", () => {
    expect(validateCaptureSpec(validSpec({ window: { width: 959, height: 640 } }))).toContain(
      "window.width 959 is below the documented 960 floor",
    );
    expect(validateCaptureSpec(validSpec({ window: { width: 1600.5, height: 1000 } }))).toContain(
      "window.width must be an integer",
    );
  });

  it("rejects an absent zoom, theme or readiness selector", () => {
    expect(validateCaptureSpec(validSpec({ zoom: 0 }))).toContain(
      "zoom must be a finite number in (0, 4]",
    );
    expect(validateCaptureSpec(validSpec({ theme: "dark" as never }))).toEqual([]);
    expect(validateCaptureSpec(validSpec({ theme: "sepia" as never }))).toContain(
      "theme must be one of light, dark",
    );
    expect(validateCaptureSpec(validSpec({ readySelector: "" }))).toContain(
      "readySelector must be a non-empty CSS selector",
    );
  });

  it("rejects a volatile region without a selector, a reason or a unique id", () => {
    const errors = validateCaptureSpec(
      validSpec({
        volatileRegions: [
          { id: "status-message", selector: "", reason: "" },
          { id: "status-message", selector: ".x", reason: "why" },
        ],
      }),
    );
    expect(errors).toContain("volatileRegions[0].selector must be a non-empty CSS selector");
    expect(errors).toContain("volatileRegions[0].reason must say why the region is volatile");
    expect(errors).toContain('volatileRegions[1].id "status-message" is duplicated');
  });

  it("rejects duplicate spec ids across a run and an empty run", () => {
    expect(validateCaptureSpecs([])).toEqual(["at least one capture spec is required"]);
    expect(validateCaptureSpecs([validSpec(), validSpec()])).toContain(
      'captureSpecs[1]: id "main-window-puc19-1600x1000" is duplicated',
    );
  });
});
