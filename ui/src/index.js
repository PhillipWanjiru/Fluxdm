/* FluxDM — src/index.js: the entry point react-scripts expects */
import React from "react";
import { createRoot } from "react-dom/client";
import { store } from "./store";
import Root from "./Root";
import "./styles/global.css";
createRoot(document.getElementById("root")).render(
  <React.StrictMode><Root store={store} /></React.StrictMode>
);
