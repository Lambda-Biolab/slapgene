import { unavailable, type MenuDefinition } from "./shared";

const HELP_REASON = "Help content and external links are outside this offline slice";

export function helpMenu(): MenuDefinition {
  return {
    id: "help",
    label: "Help",
    items: [
      { id: "about", label: "About SlapGene", action: "help:about" },
      {
        id: "third-party-licences",
        label: "Third-Party Licences…",
        action: "help:licences",
      },
      unavailable("user-guide", "User Guide", HELP_REASON),
      unavailable("keyboard-shortcuts", "Keyboard Shortcuts", HELP_REASON),
      unavailable("online-resources", "Online Resources", HELP_REASON),
      unavailable("search-tips", "Search Tips", HELP_REASON),
      unavailable("symbols", "Symbols and Abbreviations", HELP_REASON),
      unavailable("ask", "Ask a Question…", HELP_REASON),
      unavailable("report-bug", "Report a Bug…", HELP_REASON),
      unavailable("suggest", "Make a Suggestion…", HELP_REASON),
    ],
  };
}
