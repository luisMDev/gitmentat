import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./index.css";
import { App } from "./App.tsx";
import { connect } from "./store.ts";
import { applyTheme } from "./theme.ts";
import { TooltipProvider } from "./components/ui/tooltip.tsx";

// Set the theme class before the first paint.
applyTheme();
connect();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TooltipProvider delayDuration={300}>
      <App />
    </TooltipProvider>
  </StrictMode>,
);
