/**
 * The View menu's Appearance command.
 *
 * One choice does exactly what the Preferences dialog's appearance radio does,
 * through the same two paths: it saves the whole settings value with
 * `savePreferences` (the settings service's `updateSettings`, the one write
 * path) and it applies the stored preference with `applyStoredPreference`
 * (the one applier). Neither is reimplemented here.
 *
 * The comparison is against the stored preference, never the resolved theme. On
 * a dark OS with Light stored, the pixels are dark while the stored value is
 * Light: choosing System must still save, because the stored value changes even
 * though this frame does not.
 *
 * The module is DOM-free for the same reason `./theme` is: the root is injected,
 * so it is unit-tested in the node vitest environment without jsdom.
 */
import type { SettingsValues, ThemePreference } from "../../shared/ipc";
import { applyStoredPreference, type ThemeRoot } from "./theme";

interface AppearanceChoice {
  /** The entry the user picked. */
  readonly preference: ThemePreference;
  /** The preference on disk today; this, not the resolved theme, decides a no-op. */
  readonly stored: ThemePreference;
  /** The loaded settings the save carries, so no other preference is lost. */
  readonly settings: SettingsValues;
  readonly root: ThemeRoot;
  readonly save: (values: SettingsValues) => Promise<string | null>;
}

/**
 * Choose one appearance. Returns `null` when the choice is already in force or
 * the save succeeded, and the refusal message otherwise.
 *
 * Choosing the stored preference is a no-op by design: no settings write, so the
 * file is untouched, and no application, so clicking the checked entry again
 * cannot cause a paint. The apply runs after the durable save, so a refused
 * write leaves the running theme on the stored value, which is the state the
 * Preferences dialog also falls back to.
 */
export async function chooseAppearance(choice: AppearanceChoice): Promise<string | null> {
  if (choice.preference === choice.stored) return null;
  const next: SettingsValues = {
    ...choice.settings,
    display: { ...choice.settings.display, appearance: choice.preference },
  };
  const failure = await choice.save(next);
  if (failure !== null) return failure;
  // `system` is main's call: the applier applies nothing and main pushes the
  // resolved theme, exactly as it does after the dialog's save.
  applyStoredPreference(choice.root, choice.preference);
  return null;
}
