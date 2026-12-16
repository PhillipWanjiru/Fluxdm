/* FluxDM — store/categoriesSlice.js
 * The categories as the daemon holds them, which one of them the download list is narrowed to, and whether the last
 * attempt to read them failed. The daemon owns the list: it is read when the app connects (hooks/useCategorySync.js)
 * and kept nowhere else. items is null until it has been read.
 *
 *   readStarted       a read of the list is on its way
 *   categoriesLoaded  it arrived
 *   categoriesFailed  it could not be read, and why (what was known stays)
 *   categoryChosen    the download list is narrowed to this category, or to none (null)
 *
 * `version` counts the reads that were started. A read says which one it is, and its outcome is dropped when another
 * has started since, so that an answer that comes late cannot put back what a newer one replaced.
 *
 * The choice cannot outlive its category: a list that does not hold it takes it away, and so does asking for one
 * that is not there. */
import { createSelector, createSlice } from "@reduxjs/toolkit";

export const initialCategories = { items: null, chosenId: null, error: "", version: 0 };

const slice = createSlice({
  name: "categories",
  initialState: initialCategories,
  reducers: {
    readStarted: (state) => {
      state.version += 1;
    },
    categoriesLoaded: (state, action) => {
      const { items, version } = action.payload;
      if (version !== state.version) return;
      state.items = items;
      state.error = "";
      if (state.chosenId !== null && !items.some((c) => c.id === state.chosenId)) state.chosenId = null;
    },
    categoriesFailed: (state, action) => {
      const { message, version } = action.payload;
      if (version !== state.version) return;
      state.error = message;
    },
    categoryChosen: (state, action) => {
      const id = action.payload;
      state.chosenId = id !== null && state.items !== null && state.items.some((c) => c.id === id) ? id : null;
    },
  },
});

export const { readStarted, categoriesLoaded, categoriesFailed, categoryChosen } = slice.actions;
export default slice.reducer;

/* ── Selectors ────────────────────────────────────────────────────────────────────────────────────────────── */

export const selectCategories = (state) => state.categories.items;
export const selectCategoriesError = (state) => state.categories.error;
export const selectChosenId = (state) => state.categories.chosenId;

/* The category the download list is narrowed to, or null. */
export const selectChosenCategory = createSelector([selectCategories, selectChosenId], (items, id) =>
  id === null || items === null ? null : items.find((c) => c.id === id) || null
);
