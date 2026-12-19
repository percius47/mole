import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@mole/design-system/fonts.css";
import "@mole/design-system/tokens.css";
import "@mole/design-system/components.css";
import "./styles.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
