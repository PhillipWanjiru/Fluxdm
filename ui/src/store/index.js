/* FluxDM — store/index.js */
import { configureStore } from "@reduxjs/toolkit";
import downloadsReducer from "./downloadsSlice";
import settingsReducer, { initialSettings } from "./settingsSlice";
import bandwidthReducer from "./bandwidthSlice";
import connectionReducer from "./connectionSlice";
import categoriesReducer from "./categoriesSlice";
import { loadSettings, persistSettings } from "./persist";

/* A function so a test can have a store of its own. */
export const makeStore = (preloadedState) => configureStore({
  reducer: {
    downloads: downloadsReducer, settings: settingsReducer, bandwidth: bandwidthReducer,
    connection: connectionReducer, categories: categoriesReducer,
  },
  preloadedState,
});

export const store = makeStore({ settings: { ...initialSettings, ...loadSettings() } });
persistSettings(store);
