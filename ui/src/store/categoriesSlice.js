/* FluxDM — store/categoriesSlice.js
 * The categories as the daemon holds them, which one of them the download list is narrowed to, and whether the last
 * attempt to read them failed. The daemon owns the list: it is read when the app connects (hooks/useCategorySync.js)
 * and kept nowhere else. items is null until it has been read.
 *
 *   readStarted       a read of the list is on its way
 *   categoriesLoaded  it arrived
 *   categoriesFailed  it could not be read, and why (what was known stays)
 *   categoryChosen    the download list is narrowed to this category, or to none (null)
 *   categorySaved     the daemon made a category or changed one, and answered with it
 *   categoryRemoved   the daemon deleted a category, or has none with that id
 *
 * `version` counts the reads that were started, and the writes that were done. A read says which one it is, and its
 * outcome is dropped when another has started since, or a write has been done: an answer that comes late cannot put
 * back what a newer one, or a change made here, has replaced.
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
    categorySaved: (state, action) => {
      state.version += 1;
      if (state.items === null) return; /* the others are not known, so the list cannot be made from this one */
      const category = action.payload;
      state.items = [...state.items.filter((c) => c.id !== category.id), category].sort((a, b) => a.id - b.id); /* the daemon lists by id */
    },
    categoryRemoved: (state, action) => {
      state.version += 1;
      const id = action.payload;
      if (state.items !== null) state.items = state.items.filter((c) => c.id !== id);
      if (state.chosenId === id) state.chosenId = null;
    },
    categoryChosen: (state, action) => {
      const id = action.payload;
      state.chosenId = id !== null && state.items !== null && state.items.some((c) => c.id === id) ? id : null;
    },
  },
});

export const { readStarted, categoriesLoaded, categoriesFailed, categorySaved, categoryRemoved, categoryChosen } = slice.actions;
export default slice.reducer;

/* ── Selectors ────────────────────────────────────────────────────────────────────────────────────────────── */

export const selectCategories = (state) => state.categories.items;
export const selectCategoriesError = (state) => state.categories.error;
export const selectChosenId = (state) => state.categories.chosenId;

/* The category the download list is narrowed to, or null. */
export const selectChosenCategory = createSelector([selectCategories, selectChosenId], (items, id) =>
  id === null || items === null ? null : items.find((c) => c.id === id) || null
);
