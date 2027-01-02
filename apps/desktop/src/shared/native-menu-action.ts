/**
 * Shared validation for native menu action identifiers.
 *
 * Kept Electron-free so both the main process and the bundled sandboxed preload
 * can import the identical rule. The action shape and length are enforced at
 * both IPC boundaries; the allowed character class excludes control characters.
 */
const NATIVE_MENU_ACTION_LIMIT = 160;
const NATIVE_MENU_ACTION_PATTERN = /^[a-z][a-z0-9-]*:[A-Za-z0-9_.:-]+$/u;

export function isNativeMenuAction(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= NATIVE_MENU_ACTION_LIMIT &&
    NATIVE_MENU_ACTION_PATTERN.test(value)
  );
}
