import { unavailable, type MenuDefinition } from "./shared";

const WINDOW_REASON = "Multi-window management is outside this document workspace slice";

export function windowMenu(): MenuDefinition {
  return {
    id: "window",
    label: "Window",
    items: [
      unavailable("minimize", "Minimize", WINDOW_REASON),
      unavailable("zoom", "Zoom", WINDOW_REASON),
      unavailable("previous-tab", "Show Previous Tab", WINDOW_REASON),
      unavailable("next-tab", "Show Next Tab", WINDOW_REASON),
      unavailable("move-tab", "Move Tab to New Window", WINDOW_REASON),
      unavailable("move-all-tabs", "Move All Tabs to New Windows", WINDOW_REASON),
      unavailable("merge-windows", "Merge All Windows", WINDOW_REASON),
    ],
  };
}
