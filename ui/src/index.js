/* FluxDM — src/index.js: the entry point react-scripts expects */
import React from "react";
import { createRoot } from "react-dom/client";
import { store } from "./store";
import { startThemeSync } from "./store/themeSync";
import Root from "./Root";
import "./styles/global.css";
startThemeSync(store); /* before the first render, so that nothing is drawn in the wrong colours first */
createRoot(document.getElementById("root")).render(
  <React.StrictMode><Root store={store} /></React.StrictMode>
);
