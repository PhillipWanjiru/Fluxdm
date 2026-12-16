/* FluxDM — store/selectors.js
 * Selectors that need more than one slice. */
import { createSelector } from "@reduxjs/toolkit";
import { countByCategory, inCategory } from "../model/categories";
import { inTab, tabCounts } from "../model/downloads";
import { selectCategories, selectChosenId } from "./categoriesSlice";
import { selectStale } from "./connectionSlice";
import { selectAllDownloads, selectTotalSpeed } from "./downloadsSlice";

/* The speed to show for all downloads together: what the running ones last reported while the feed is live, and
 * nothing while it is not, since their last report no longer says what they are doing (isStale in
 * model/connection.js). The downloads in the store are not touched; the speed is back with the link. */
export const selectLiveSpeed = createSelector([selectTotalSpeed, selectStale], (speed, stale) => (stale ? 0 : speed));

/* ── Categories ───────────────────────────────────────────────────────────────────────────────────────────── */

const sameOverview = (a, b) =>
  a !== null && b !== null && a.total === b.total && a.rows.length === b.rows.length &&
  a.rows.every((row, i) => row.category === b.rows[i].category && row.count === b.rows[i].count);

/* What the sidebar shows: how many downloads there are, and in each category: { total, rows: [{ category, count }] },
 * or null while the categories are not known. It stays the same object while no number and no category has changed,
 * so that a report of progress, which changes the downloads many times a second, does not draw the sidebar again. */
export const selectCategoryOverview = createSelector(
  [selectAllDownloads, selectCategories],
  (downloads, categories) => (categories === null ? null : { total: downloads.length, rows: countByCategory(downloads, categories) }),
  { memoizeOptions: { resultEqualityCheck: sameOverview } }
);

/* A function for filter() that keeps the downloads of the chosen category, or null when none is chosen. */
const selectCategoryFilter = createSelector([selectCategories, selectChosenId], (categories, id) =>
  categories === null || id === null ? null : inCategory(categories, id)
);

/* The downloads the list is about: all of them, or those of the chosen category. */
export const selectShownDownloads = createSelector([selectAllDownloads, selectCategoryFilter], (downloads, filter) =>
  filter === null ? downloads : downloads.filter(filter)
);

/* What each tab of the list counts, and the downloads one tab shows, for those (tabCounts and inTab). */
export const selectShownCounts = createSelector([selectShownDownloads], tabCounts);
export const selectShownTab = createSelector([selectShownDownloads, (_state, tab) => tab], inTab);
