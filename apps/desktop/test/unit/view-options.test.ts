import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_VIEW_OPTIONS } from "../../../../packages/ove-adapter/src/view-config";
import { DEFAULT_SETTINGS, type SettingsResponse } from "../../src/shared/ipc";
import {
  DEFAULT_DISPLAY_VIEW_OPTIONS,
  type DisplayViewOptions,
} from "../../src/shared/view-options";

type ViewOptionsModule = typeof import("../../src/renderer/src/view-options");

/**
 * The renderer mirror is a module singleton, so each case imports a fresh copy.
 * The bridge is a local fake: no Electron, no settings file, no DOM.
 */
async function loadModule(): Promise<ViewOptionsModule> {
  vi.resetModules();
  return import("../../src/renderer/src/view-options");
}

const persisted = (display: Partial<DisplayViewOptions>): SettingsResponse => ({
  ok: true,
  settings: {
    ...DEFAULT_SETTINGS,
    display: { ...DEFAULT_SETTINGS.display, ...display },
  },
});

describe("display view options", () => {
  afterEach(() => {
    vi.resetModules();
  });

  it("starts at the persisted defaults, which are the adapter's defaults", async () => {
    expect(DEFAULT_DISPLAY_VIEW_OPTIONS).toEqual(DEFAULT_VIEW_OPTIONS);
    expect(DEFAULT_SETTINGS.display).toMatchObject(DEFAULT_DISPLAY_VIEW_OPTIONS);
    const module = await loadModule();
    expect(module.currentViewOptions()).toEqual(DEFAULT_DISPLAY_VIEW_OPTIONS);
  });

  it("publishes only real changes and stops after unsubscribe", async () => {
    const module = await loadModule();
    const seen: DisplayViewOptions[] = [];
    const unsubscribe = module.subscribeViewOptions((options) => {
      seen.push(options);
    });

    module.publishViewOptions({ ...DEFAULT_DISPLAY_VIEW_OPTIONS });
    expect(seen).toHaveLength(0);

    module.publishViewOptions({
      ...DEFAULT_DISPLAY_VIEW_OPTIONS,
      showFeatureLabels: false,
    });
    expect(seen).toHaveLength(1);
    expect(module.currentViewOptions().showFeatureLabels).toBe(false);

    unsubscribe();
    module.publishViewOptions({
      ...DEFAULT_DISPLAY_VIEW_OPTIONS,
      showCutsiteLabels: false,
    });
    expect(seen).toHaveLength(1);
  });

  it("reads the persisted values once through the bridge", async () => {
    const module = await loadModule();
    const readSettings = vi.fn(async () =>
      persisted({ showFeatureLabels: false, showReverseStrand: false }),
    );
    const bridge = { readSettings };
    expect(module.currentViewOptions()).toEqual(DEFAULT_DISPLAY_VIEW_OPTIONS);

    await Promise.all([module.loadViewOptions(bridge), module.loadViewOptions(bridge)]);
    expect(readSettings).toHaveBeenCalledTimes(1);
    expect(module.currentViewOptions()).toEqual({
      showFeatureLabels: false,
      showCutsiteLabels: true,
      showReverseStrand: false,
    });
  });

  it("keeps the defaults when the read is refused or the bridge is absent", async () => {
    const refused = await loadModule();
    await refused.loadViewOptions({
      readSettings: async () => ({
        ok: false,
        code: "invalid-settings",
        message: "The settings file could not be read",
        diagnostics: [],
      }),
    });
    expect(refused.currentViewOptions()).toEqual(DEFAULT_DISPLAY_VIEW_OPTIONS);

    const absent = await loadModule();
    await absent.loadViewOptions(undefined);
    expect(absent.currentViewOptions()).toEqual(DEFAULT_DISPLAY_VIEW_OPTIONS);
  });

  it("keeps the defaults when the settings read rejects, without notifying or half-applying", async () => {
    const module = await loadModule();
    const seen: DisplayViewOptions[] = [];
    module.subscribeViewOptions((options) => {
      seen.push(options);
    });

    // The bridge can reject as well as return a refusal; the module documents
    // one read per renderer session, so a later read must not replace the
    // defaults inside that session.
    const throwing = (): Promise<never> => Promise.reject(new Error("no ipc"));
    await module.loadViewOptions({ readSettings: throwing });

    expect(module.currentViewOptions()).toEqual(DEFAULT_DISPLAY_VIEW_OPTIONS);
    expect(seen).toEqual([]);

    let laterReads = 0;
    await module.loadViewOptions({
      readSettings: async () => {
        laterReads += 1;
        return persisted({ showFeatureLabels: false });
      },
    });
    expect(laterReads).toBe(0);
    expect(module.currentViewOptions()).toEqual(DEFAULT_DISPLAY_VIEW_OPTIONS);
    expect(seen).toEqual([]);
  });
});
