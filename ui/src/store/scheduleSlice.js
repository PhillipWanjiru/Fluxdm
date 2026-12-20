/* FluxDM — store/scheduleSlice.js
 * Whether the schedule has been changed from outside the Scheduler's own view. The daemon owns the schedule and the view
 * reads it every few seconds; this is only a count of changes made elsewhere (the new-download dialog makes a task for the
 * download it has just added), which the view watches to read the schedule at once and not at its next turn.
 *
 *   scheduleChanged   a task was made, or changed, or removed, by something other than the view
 */
import { createSlice } from "@reduxjs/toolkit";

export const initialSchedule = { revision: 0 };

const slice = createSlice({
  name: "schedule",
  initialState: initialSchedule,
  reducers: {
    scheduleChanged: (state) => {
      state.revision += 1;
    },
  },
});

export const { scheduleChanged } = slice.actions;
export const selectScheduleRevision = (state) => state.schedule.revision;
export default slice.reducer;
