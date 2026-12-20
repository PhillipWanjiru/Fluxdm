import { makeStore } from "./index";
import reducer, { initialSchedule, scheduleChanged, selectScheduleRevision } from "./scheduleSlice";

describe("the schedule's revision", () => {
  test("starts at nothing changed", () => {
    expect(reducer(undefined, { type: "@@init" })).toEqual(initialSchedule);
    expect(initialSchedule.revision).toBe(0);
  });

  test("goes up by one for each change, and for nothing else", () => {
    let state = reducer(undefined, { type: "@@init" });
    state = reducer(state, scheduleChanged());
    expect(state.revision).toBe(1);
    state = reducer(state, { type: "downloads/upserted" });
    expect(state.revision).toBe(1);
    state = reducer(state, scheduleChanged());
    expect(state.revision).toBe(2);
  });

  test("is in every store, and is read by its selector", () => {
    const store = makeStore();
    expect(selectScheduleRevision(store.getState())).toBe(0);
    store.dispatch(scheduleChanged());
    store.dispatch(scheduleChanged());
    expect(selectScheduleRevision(store.getState())).toBe(2);
  });

  test("is there, at nothing, in a store that was made with only some of its state", () => {
    expect(selectScheduleRevision(makeStore({ settings: { theme: "light" } }).getState())).toBe(0);
  });
});
