/* FluxDM — store/selectors.js
 * Selectors that need more than one slice. */
import { createSelector } from "@reduxjs/toolkit";
import { selectStale } from "./connectionSlice";
import { selectTotalSpeed } from "./downloadsSlice";

/* The speed to show for all downloads together: what the running ones last reported while the feed is live, and
 * nothing while it is not, since their last report no longer says what they are doing (isStale in
 * model/connection.js). The downloads in the store are not touched; the speed is back with the link. */
export const selectLiveSpeed = createSelector([selectTotalSpeed, selectStale], (speed, stale) => (stale ? 0 : speed));
