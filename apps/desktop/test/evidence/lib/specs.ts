/**
 * The committed evidence specs for Wave A / G18.
 *
 * Each spec pins every capture condition: fixture, content size, zoom, theme,
 * readiness selector and volatile-region masks. Adding a capture means adding
 * a spec here; the driver refuses one that leaves a condition unset.
 */
import {
  DEFAULT_FIXTURE,
  DEFAULT_WINDOW,
  MINIMUM_WINDOW,
  type CaptureSpec,
  type VolatileRegion,
} from "./spec";

/**
 * The only volatile region in the shell capture is the transient status
 * message: an asynchronous operation can leave "Working…" in place of the last
 * message on a frame boundary. Masking that region keeps the whole-image
 * tolerance at zero instead of loosening it for the entire screenshot.
 */
const STATUS_MESSAGE_MASK: VolatileRegion = {
  id: "status-message",
  selector: '[data-testid="status-message"]',
  reason:
    "Transient operation status can read 'Working…' or the last message depending on async completion timing; masked by coordinate so every other pixel must match exactly.",
};

const REQUIREMENT_ID = "G18 evidence harness (packet rewrite-r4/evidence-harness)";

export const CAPTURE_SPECS: readonly CaptureSpec[] = [
  {
    id: "main-window-puc19-1600x1000",
    requirementId: REQUIREMENT_ID,
    fixture: DEFAULT_FIXTURE,
    window: DEFAULT_WINDOW,
    zoom: 1,
    theme: "light",
    readySelector: '[data-testid="ove-surface-map"] .veCircularView',
    volatileRegions: [STATUS_MESSAGE_MASK],
  },
  {
    id: "main-window-puc19-960x640",
    requirementId: REQUIREMENT_ID,
    fixture: DEFAULT_FIXTURE,
    window: MINIMUM_WINDOW,
    zoom: 1,
    theme: "light",
    readySelector: '[data-testid="ove-surface-map"] .veCircularView',
    volatileRegions: [STATUS_MESSAGE_MASK],
  },
];
