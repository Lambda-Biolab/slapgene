import { describe, expect, it } from "vitest";
import {
  INITIAL_SHELL_STATE,
  VIEWS,
  activateView,
  isFlipShortcut,
  isInsertFragmentShortcut,
  isInfoShortcut,
  toggleInfo,
  toggleRail,
  viewForShortcut,
} from "../../src/renderer/src/shell-state";

describe("shell state", () => {
  it("starts on the Map view with the Info panel and project rail open", () => {
    expect(INITIAL_SHELL_STATE).toEqual({
      activeView: "map",
      infoOpen: true,
      railOpen: true,
    });
  });

  it("keeps the reference view order", () => {
    expect(VIEWS.map((view) => view.label)).toEqual([
      "Map",
      "Sequence",
      "Enzymes",
      "Features",
      "Primers",
      "History",
    ]);
  });

  it("selects a view without touching the Info panel", () => {
    const next = activateView(INITIAL_SHELL_STATE, "history");
    expect(next.activeView).toBe("history");
    expect(next.infoOpen).toBe(true);
  });

  it("returns the same object when the active view is reselected", () => {
    expect(activateView(INITIAL_SHELL_STATE, "map")).toBe(INITIAL_SHELL_STATE);
  });

  it("toggles the Info panel without changing the project rail", () => {
    const collapsed = toggleRail(INITIAL_SHELL_STATE);
    expect(collapsed.railOpen).toBe(false);
    expect(collapsed.infoOpen).toBe(true);
    const next = toggleInfo(collapsed);
    expect(next.infoOpen).toBe(false);
    expect(next.railOpen).toBe(false);
    expect(next.activeView).toBe("map");
  });

  it("toggles the project rail and returns the same state shape", () => {
    expect(toggleRail(INITIAL_SHELL_STATE).railOpen).toBe(false);
    expect(toggleRail(toggleRail(INITIAL_SHELL_STATE)).railOpen).toBe(true);
    expect(toggleInfo(INITIAL_SHELL_STATE)).not.toBe(INITIAL_SHELL_STATE);
  });

  it("maps Ctrl and Cmd number shortcuts to views", () => {
    expect(viewForShortcut("1", true, false, false)).toBe("map");
    expect(viewForShortcut("6", true, false, false)).toBe("history");
    expect(viewForShortcut("6", false, true, false)).toBe("history");
    expect(viewForShortcut("7", true, false, false)).toBeNull();
    expect(viewForShortcut("1", false, false, false)).toBeNull();
    expect(viewForShortcut("1", true, false, true)).toBeNull();
  });

  it("maps the Info panel shortcuts", () => {
    expect(isInfoShortcut("`", true, false, false)).toBe(true);
    expect(isInfoShortcut('"', false, true, false)).toBe(true);
    expect(isInfoShortcut("`", false, false, false)).toBe(false);
  });

  it("maps the Flip / Reverse Complement shortcut to Ctrl+Alt+Left only", () => {
    expect(isFlipShortcut("ArrowLeft", true, false, true)).toBe(true);
    expect(isFlipShortcut("ArrowLeft", false, true, true)).toBe(true);
    expect(isInsertFragmentShortcut("i", true, false, true)).toBe(true);
    expect(isInsertFragmentShortcut("I", false, true, true)).toBe(true);
    expect(isInsertFragmentShortcut("i", true, false, false)).toBe(false);
    expect(isInsertFragmentShortcut("l", true, false, true)).toBe(false);
    // Ctrl+Left is caret navigation, and Alt alone is the platform's.
    expect(isFlipShortcut("ArrowLeft", true, false, false)).toBe(false);
    expect(isFlipShortcut("ArrowLeft", false, false, false)).toBe(false);
    // The arrow key is required; other Ctrl+Alt chords belong elsewhere.
    expect(isFlipShortcut("ArrowRight", true, false, true)).toBe(false);
    expect(isFlipShortcut("4", true, false, true)).toBe(false);
  });
});
