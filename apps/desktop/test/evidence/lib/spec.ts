/**
 * Declarative capture specifications for the Electron evidence harness.
 *
 * A spec is the only place capture conditions are written down. The capture
 * driver refuses a spec that does not pin every condition the manifest
 * records, so a later packet cannot add a capture that quietly omits the
 * window size, zoom, theme, fixture or volatile-region masks.
 *
 * This module is deliberately free of Electron and Playwright imports so the
 * desktop unit suite can validate specs without launching the app.
 */

export const EVIDENCE_THEMES = ["light", "dark"] as const;
export type EvidenceTheme = (typeof EVIDENCE_THEMES)[number];

/** Documented Electron floor for the shell (see docs/ui-reference.md). */
export const MINIMUM_WINDOW = { width: 960, height: 640 } as const;
/** Default conditioned capture size. */
export const DEFAULT_WINDOW = { width: 1600, height: 1000 } as const;
/** Committed, clean-room fixture (public-domain pUC19, NCBI L09137.2). */
export const DEFAULT_FIXTURE = "tests/data/pUC19.gb";

export interface WindowSize {
  readonly width: number;
  readonly height: number;
}

/**
 * A region whose pixels are allowed to differ between two captures of the same
 * spec. The selector is resolved against the renderer at capture time and the
 * resolved rectangle is written to the manifest, so the mask follows the real
 * layout instead of a hand-guessed pixel box.
 */
export interface VolatileRegion {
  readonly id: string;
  readonly selector: string;
  readonly reason: string;
}

export interface CaptureSpec {
  readonly id: string;
  /** Free text: SGUG step, packet id or requirement id. */
  readonly requirementId: string;
  /** Repo-relative path of the committed fixture opened through the seam. */
  readonly fixture: string;
  readonly window: WindowSize;
  readonly zoom: number;
  readonly theme: EvidenceTheme;
  /** Selector that must be visible before the settle loop starts. */
  readonly readySelector: string;
  readonly volatileRegions: readonly VolatileRegion[];
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateWindow(value: unknown): string[] {
  if (!isRecord(value)) return ["window must be an object with integer width and height"];
  const errors: string[] = [];
  for (const key of ["width", "height"] as const) {
    const size = value[key];
    if (typeof size !== "number" || !Number.isInteger(size)) {
      errors.push(`window.${key} must be an integer`);
    } else if (size < MINIMUM_WINDOW[key]) {
      errors.push(
        `window.${key} ${String(size)} is below the documented ${String(MINIMUM_WINDOW[key])} floor`,
      );
    } else if (size > 4096) {
      errors.push(`window.${key} ${String(size)} is above the 4096 ceiling`);
    }
  }
  return errors;
}

function validateVolatileRegions(value: unknown): string[] {
  if (!Array.isArray(value)) return ["volatileRegions must be an array (empty is allowed)"];
  const errors: string[] = [];
  const seen = new Set<string>();
  value.forEach((region: unknown, index) => {
    if (!isRecord(region)) {
      errors.push(`volatileRegions[${String(index)}] must be an object`);
      return;
    }
    const { id, selector, reason } = region;
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      errors.push(`volatileRegions[${String(index)}].id must match ${ID_PATTERN.source}`);
    } else if (seen.has(id)) {
      errors.push(`volatileRegions[${String(index)}].id "${id}" is duplicated`);
    } else {
      seen.add(id);
    }
    if (typeof selector !== "string" || selector.trim() === "") {
      errors.push(`volatileRegions[${String(index)}].selector must be a non-empty CSS selector`);
    }
    if (typeof reason !== "string" || reason.trim() === "") {
      errors.push(`volatileRegions[${String(index)}].reason must say why the region is volatile`);
    }
  });
  return errors;
}

function requireText(value: unknown, message: string, errors: string[]): void {
  if (typeof value !== "string" || value.trim() === "") errors.push(message);
}

function validateSpecId(value: unknown, errors: string[]): void {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    errors.push(`id must match ${ID_PATTERN.source}`);
  }
}

/** Repo-relative, and never able to escape the repository. */
function validateFixture(value: unknown, errors: string[]): void {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push("fixture must be a repo-relative path");
    return;
  }
  if (value.startsWith("/") || value.split("/").includes("..")) {
    errors.push("fixture must be repo-relative and may not escape the repository");
  }
}

function validateZoom(value: unknown, errors: string[]): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 4) {
    errors.push("zoom must be a finite number in (0, 4]");
  }
}

function validateTheme(value: unknown, errors: string[]): void {
  if (!EVIDENCE_THEMES.includes(value as EvidenceTheme)) {
    errors.push(`theme must be one of ${EVIDENCE_THEMES.join(", ")}`);
  }
}

/** Returns every condition that is missing or malformed; empty means valid. */
export function validateCaptureSpec(value: unknown): string[] {
  if (!isRecord(value)) return ["capture spec must be an object"];
  const errors: string[] = [];

  validateSpecId(value["id"], errors);
  requireText(value["requirementId"], "requirementId must be non-empty free text", errors);
  validateFixture(value["fixture"], errors);
  errors.push(...validateWindow(value["window"]));
  validateZoom(value["zoom"], errors);
  validateTheme(value["theme"], errors);
  requireText(value["readySelector"], "readySelector must be a non-empty CSS selector", errors);
  errors.push(...validateVolatileRegions(value["volatileRegions"]));
  return errors;
}

/** Validates a whole run: every spec plus id uniqueness. */
export function validateCaptureSpecs(specs: readonly unknown[]): string[] {
  const errors: string[] = [];
  if (specs.length === 0) errors.push("at least one capture spec is required");
  const seen = new Set<string>();
  specs.forEach((spec, index) => {
    for (const error of validateCaptureSpec(spec)) {
      errors.push(`captureSpecs[${String(index)}]: ${error}`);
    }
    if (isRecord(spec) && typeof spec["id"] === "string") {
      if (seen.has(spec["id"]))
        errors.push(`captureSpecs[${String(index)}]: id "${spec["id"]}" is duplicated`);
      seen.add(spec["id"]);
    }
  });
  return errors;
}
