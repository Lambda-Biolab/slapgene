import { useCallback, useEffect, useState } from "react";
import { DEFAULT_SETTINGS, type SettingsValues } from "../../shared/ipc";
import type { SettingsService } from "./settings-service";
import { applyStoredPreference } from "./theme";
import { browserThemeRoot } from "./theme-browser";

/**
 * User preferences: the stored settings, the read error the Preferences dialog
 * shows, and the save path.
 *
 * The theme effect stays gated on `settingsLoaded`, not on its position here. A
 * refused settings read leaves `settings` on the defaults while still marking
 * the read complete, which is deliberate: it is what makes the theme follow the
 * defaults instead of staying unset.
 *
 * The info-panel preference goes through `applyInfoOpen`, the shell chrome
 * hook's single writer, on load and on save alike, so a loaded preference and a
 * saved preference cannot disagree about whether the panel is open.
 */
export function usePreferences(args: {
  readonly settingsService: SettingsService;
  readonly applyInfoOpen: (open: boolean) => void;
}): {
  readonly settings: SettingsValues;
  readonly settingsError: string | null;
  readonly savePreferences: (values: SettingsValues) => Promise<string | null>;
} {
  const { settingsService, applyInfoOpen } = args;
  const [settings, setSettings] = useState<SettingsValues>(DEFAULT_SETTINGS);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const savePreferences = useCallback(
    async (values: SettingsValues): Promise<string | null> => {
      const response = await settingsService.updateSettings(values);
      if (response === null) return "The settings service did not respond";
      if (!response.ok) return `${response.code}: ${response.message}`;
      setSettings(response.settings);
      setSettingsError(null);
      applyInfoOpen(response.settings.display.showInfoPanel);
      return null;
    },
    [applyInfoOpen, settingsService],
  );

  useEffect(() => {
    let cancelled = false;
    void settingsService.readSettings().then((response) => {
      if (cancelled || response === null) return;
      if (!response.ok) {
        setSettingsError(`${response.code}: ${response.message}`);
        // Reason: a refused file still leaves the shell on the documented
        // defaults, and the theme effect must follow those defaults.
        setSettingsLoaded(true);
        return;
      }
      setSettings(response.settings);
      setSettingsError(null);
      setSettingsLoaded(true);
      applyInfoOpen(response.settings.display.showInfoPanel);
    });
    return () => {
      cancelled = true;
    };
  }, [applyInfoOpen, settingsService]);

  // Reason: the startup theme already arrived through the preload, so this only
  // follows the stored preference once it is known (a saved explicit choice must
  // not be briefly overridden by the `system` default) and after every
  // successful save. An explicit preference is applied here; `system` is left to
  // the main process, which owns the OS reading and pushes the resolved value.
  // Either way only the two root attributes change, so a switch never remounts a
  // surface, moves a selection or closes a dialog.
  useEffect(() => {
    if (!settingsLoaded) return;
    applyStoredPreference(browserThemeRoot(), settings.display.appearance);
  }, [settingsLoaded, settings.display.appearance]);

  return { settings, settingsError, savePreferences };
}
