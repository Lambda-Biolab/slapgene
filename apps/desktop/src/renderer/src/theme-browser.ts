/**
 * The real renderer root for {@link ./theme}.
 *
 * This file is DOM-typed and is only imported by the renderer entry points, so
 * the pure controller stays testable in the node vitest environment.
 */
import type { ThemeRoot } from "./theme";

export function browserThemeRoot(): ThemeRoot {
  return document.documentElement;
}
