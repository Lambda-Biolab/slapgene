const RESOURCES_APP_PAYLOAD = /(?:^|[\\/])resources[\\/]app$/i;

/**
 * True when `appPath` is Electron's packaged `resources/app` payload directory.
 *
 * Electron reports the payload as `.../resources/app` on Linux,
 * `...\\resources\\app` on Windows and
 * `.../Contents/Resources/app` inside a macOS `.app` bundle. The comparison is
 * case-insensitive and accepts either separator so one assertion covers all
 * three layouts, but it still requires a terminal `resources/app` path.
 */
export function isResourcesAppPayloadPath(appPath: string): boolean {
  return RESOURCES_APP_PAYLOAD.test(appPath);
}
