import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@blueprintjs/core/lib/css/blueprint.css";
import "@blueprintjs/icons/lib/css/blueprint-icons.css";
import "@slapgene/ui/tokens.css";
import "@slapgene/ui/primitives.css";
import { App } from "./App";
import "./styles.css";
import "./visualizations.css";
import { browserThemeRoot } from "./theme-browser";
import { connectTheme } from "./theme";

// Reason: `index.html` carries a documented light default so the document is
// never unthemed. Main resolves the real theme from the settings file before the
// window is created and passes it through the preload, so this runs before React
// mounts and replaces the default synchronously. The subscription then follows
// saved preferences and operating-system changes.
connectTheme(browserThemeRoot(), {
  bridge: window.slapgene,
  initialTheme: window.slapgene?.initialTheme ?? "light",
});

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("root element missing");

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
