import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/i18n";
import "@/index.css";
import { App } from "@/App";

// i18n initializes synchronously at import time, so the first paint is already
// localized. The settings store applies the theme class at import time too.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
