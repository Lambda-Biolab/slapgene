import { describe, expect, it } from "vitest";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  DEFAULT_GOLDEN_GATE_SETTINGS,
  DEFAULT_HYBRIDIZATION_SETTINGS,
  type SettingsValues,
  type ThemePreference,
} from "../../src/shared/ipc";
import { chooseAppearance } from "../../src/renderer/src/appearance-choice";
import { DARK_CLASS, THEME_ATTRIBUTE, type ThemeRoot } from "../../src/renderer/src/theme";
import { menuActionHandlers } from "../../src/renderer/src/menu/action-handlers";
import type { MenuActionDeps } from "../../src/renderer/src/menu/action-deps";
import type { MenuActionId } from "../../src/renderer/src/menu-model";

/**
 * View ▸ Appearance.
 *
 * The menu entry and the Preferences dialog must agree on one thing: the stored
 * `display.appearance` value, written through `updateSettings`. These tests pin
 * that value and the application it causes, without a DOM: the applier's root is
 * injected exactly as `./theme` already expects.
 */

/** The smallest stand-in for `document.documentElement`, counting every write. */
function fakeRoot(): {
  readonly root: ThemeRoot;
  readonly attributes: Map<string, string>;
  readonly classes: Set<string>;
  readonly writes: () => number;
} {
  const attributes = new Map<string, string>();
  const classes = new Set<string>();
  let writes = 0;
  return {
    attributes,
    classes,
    writes: () => writes,
    root: {
      setAttribute: (name, value) => {
        writes += 1;
        attributes.set(name, value);
      },
      classList: {
        toggle: (token, force) => {
          if (force) classes.add(token);
          else classes.delete(token);
          return force;
        },
      },
    },
  };
}

/** Settings as the shell holds them, with one preference stored. */
function settings(stored: ThemePreference): SettingsValues {
  return {
    general: { openFilesFullScreen: false },
    display: {
      showInfoPanel: true,
      showFeatureLabels: true,
      showCutsiteLabels: true,
      showReverseStrand: true,
      appearance: stored,
    },
    enzymeSets: { userSets: [{ name: "Mine", enzymes: ["EcoRI"] }] },
    hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
    assembly: DEFAULT_ASSEMBLY_SETTINGS,
    goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
  };
}

/** A save stub that records the values it was given. */
function saveStub(failure: string | null = null): {
  readonly save: (values: SettingsValues) => Promise<string | null>;
  readonly calls: SettingsValues[];
} {
  const calls: SettingsValues[] = [];
  return {
    calls,
    save: (values) => {
      calls.push(values);
      return Promise.resolve(failure);
    },
  };
}

/** The three ids the View submenu declares, in menu order. */
const COMMAND_IDS: ReadonlyArray<readonly [MenuActionId, ThemePreference]> = [
  ["appearance:system", "system"],
  ["appearance:light", "light"],
  ["appearance:dark", "dark"],
];

describe("View ▸ Appearance commands", () => {
  it("sends each of the three menu commands to its own preference", () => {
    const chosen: ThemePreference[] = [];
    const deps = {
      appearance: "system",
      ui: {},
      commands: {
        chooseAppearance: (preference: ThemePreference) => {
          chosen.push(preference);
        },
      },
    } as unknown as MenuActionDeps;
    const table = menuActionHandlers(deps);

    for (const [action, preference] of COMMAND_IDS) {
      table.get(action)?.();
      expect(chosen, action).toEqual([preference]);
      chosen.length = 0;
    }
  });

  it("writes the picked preference to the stored value the dialog writes", async () => {
    for (const preference of ["light", "dark"] as const) {
      const stored = preference === "light" ? "dark" : "light";
      const fake = fakeRoot();
      const stub = saveStub();
      const loaded = settings(stored);

      const failure = await chooseAppearance({
        preference,
        stored,
        settings: loaded,
        root: fake.root,
        save: stub.save,
      });

      expect(failure).toBeNull();
      // One write, through the same settings shape the dialog saves, and the
      // rest of the preferences ride along untouched.
      expect(stub.calls).toEqual([
        { ...loaded, display: { ...loaded.display, appearance: preference } },
      ]);
      // The applier is the one from `./theme`; an explicit preference sets the
      // frozen root contract in the same step.
      expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe(preference);
      expect(fake.classes.has(DARK_CLASS)).toBe(preference === "dark");
    }
  });

  it("stores system as system and leaves the application to main", async () => {
    const fake = fakeRoot();
    const stub = saveStub();
    const loaded = settings("dark");

    const failure = await chooseAppearance({
      preference: "system",
      stored: "dark",
      settings: loaded,
      root: fake.root,
      save: stub.save,
    });

    expect(failure).toBeNull();
    // `system` stays `system` on disk; it is never resolved before the write.
    expect(stub.calls).toEqual([
      { ...loaded, display: { ...loaded.display, appearance: "system" } },
    ]);
    // Main resolves the OS reading and pushes it, so the renderer applies none
    // of its own, exactly as the dialog's System choice behaves.
    expect(fake.writes()).toBe(0);
    expect(fake.attributes.size).toBe(0);
  });

  it("does nothing when the stored preference is chosen again", async () => {
    for (const stored of ["system", "light", "dark"] as const) {
      const fake = fakeRoot();
      const stub = saveStub();

      const failure = await chooseAppearance({
        preference: stored,
        stored,
        settings: settings(stored),
        root: fake.root,
        save: stub.save,
      });

      expect(failure).toBeNull();
      // No settings write, so the file is not rewritten, and no application, so
      // the checked entry cannot repaint the shell.
      expect(stub.calls).toEqual([]);
      expect(fake.writes()).toBe(0);
    }
  });

  it("decides a no-op on the stored preference, not the resolved theme", async () => {
    // A dark OS with Light stored: the pixels are dark, the stored value is
    // Light. Choosing System changes the stored value even though this frame
    // does not change, so it must save.
    const fake = fakeRoot();
    fake.root.setAttribute(THEME_ATTRIBUTE, "dark");
    fake.root.classList.toggle(DARK_CLASS, true);
    const stub = saveStub();

    const failure = await chooseAppearance({
      preference: "system",
      stored: "light",
      settings: settings("light"),
      root: fake.root,
      save: stub.save,
    });

    expect(failure).toBeNull();
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.display.appearance).toBe("system");
  });

  it("keeps the running theme on the stored preference when the write is refused", async () => {
    const fake = fakeRoot();
    fake.root.setAttribute(THEME_ATTRIBUTE, "light");
    const stub = saveStub("io-error: the settings file is read-only");

    const failure = await chooseAppearance({
      preference: "dark",
      stored: "light",
      settings: settings("light"),
      root: fake.root,
      save: stub.save,
    });

    expect(failure).toBe("io-error: the settings file is read-only");
    // The file and the running theme still agree: the refused preference was not
    // applied, which is the state the Preferences dialog's revert also leaves.
    expect(fake.attributes.get(THEME_ATTRIBUTE)).toBe("light");
    expect(fake.classes.has(DARK_CLASS)).toBe(false);
  });
});
