import {
  Phase,
  REPEAT_CHOICES,
  SCHEDULABLE_STATES,
  describeRepeat,
  followsClock,
  phaseOf,
  sortTasks,
  taskFromDaemon,
  taskToDaemon,
  validateTask,
  validateWhen,
} from "./tasks";
import { State } from "./downloads";

const task = (over) => ({ id: 1, downloadId: 7, triggerAt: 1000, repeatSecs: 0, zone: null, enabled: true, ...over });

describe("describeRepeat", () => {
  test.each([
    [0, "Once"],
    [86400, "Every day"],
    [604800, "Every week"],
    [3600, "Every hour"],
    [172800, "Every 2 days"],
    [7200, "Every 2 hours"],
    [1209600, "Every 2 weeks"],
    [90, "Every 90 seconds"],
    [120, "Every 2 minutes"],
  ])("%d seconds is %s", (secs, text) => expect(describeRepeat(secs)).toBe(text));

  test("nothing that is not a positive number repeats", () => {
    for (const secs of [-5, NaN, undefined, null, "x"]) expect(describeRepeat(secs)).toBe("Once");
  });

  test("a part of a second is not counted", () => {
    expect(describeRepeat(90.7)).toBe("Every 90 seconds");
    expect(describeRepeat(0.5)).toBe("Once");
    expect(describeRepeat("3600")).toBe("Every hour");
  });

  test("the form offers once, every day and every week", () => {
    expect(REPEAT_CHOICES.map(({ secs, label }) => [secs, label])).toEqual([[0, "Once"], [86400, "Every day"], [604800, "Every week"]]);
  });

  test("every choice the form offers reads back as its own label", () => {
    for (const { secs, label } of REPEAT_CHOICES) expect(describeRepeat(secs)).toBe(label);
  });
});

describe("phaseOf", () => {
  test("a task waits until its time, is due from then until the daemon has run it, and is finished after", () => {
    expect(phaseOf(task({ triggerAt: 1001 }), 1000)).toBe(Phase.WAITING);
    expect(phaseOf(task({ triggerAt: 1000 }), 1000)).toBe(Phase.DUE);
    expect(phaseOf(task({ triggerAt: 900 }), 1000)).toBe(Phase.DUE);
    expect(phaseOf(task({ triggerAt: 900, enabled: false }), 1000)).toBe(Phase.FINISHED);
    expect(phaseOf(task({ triggerAt: 5000, enabled: false }), 1000)).toBe(Phase.FINISHED);
  });
});

describe("sortTasks", () => {
  test("the ones that will still run come first, soonest first; then the finished, the latest first", () => {
    const sorted = sortTasks([
      task({ id: 1, triggerAt: 300, enabled: false }),
      task({ id: 2, triggerAt: 900 }),
      task({ id: 3, triggerAt: 100, enabled: false }),
      task({ id: 4, triggerAt: 500 }),
      task({ id: 5, triggerAt: 500 }),
    ]);
    expect(sorted.map((t) => t.id)).toEqual([4, 5, 2, 1, 3]);
  });

  test("tasks for the same time are in the order they were made, the finished ones too", () => {
    const sorted = sortTasks([
      task({ id: 9, triggerAt: 500 }),
      task({ id: 4, triggerAt: 500 }),
      task({ id: 8, triggerAt: 700, enabled: false }),
      task({ id: 3, triggerAt: 700, enabled: false }),
      task({ id: 6, triggerAt: 500 }),
    ]);
    expect(sorted.map((t) => t.id)).toEqual([4, 6, 9, 3, 8]);
  });

  test("does not change what it is given", () => {
    const given = [task({ id: 2, triggerAt: 9 }), task({ id: 1, triggerAt: 1 })];
    sortTasks(given);
    expect(given.map((t) => t.id)).toEqual([2, 1]);
  });
});

describe("what can be scheduled", () => {
  test("a paused or a failed download: resuming one has a meaning", () => {
    expect([...SCHEDULABLE_STATES]).toEqual([State.PAUSED, State.FAILED]);
  });
});

describe("taskFromDaemon", () => {
  test("reads what the daemon sends, with the zone of a task that has one", () => {
    expect(taskFromDaemon({ id: 1, downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "Africa/Nairobi", enabled: true })).toEqual({
      id: 1, downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "Africa/Nairobi", enabled: true,
    });
  });

  test("a task without a zone has none, whether the daemon sends null, nothing or something that is not a name", () => {
    for (const zone of [null, undefined, "", 5, {}, []]) expect(taskFromDaemon({ id: 1, zone }).zone).toBeNull();
  });

  test("odd numbers are read safely", () => {
    expect(taskFromDaemon({ id: "4", downloadId: "9", triggerAt: -1, repeatSecs: "x" })).toEqual({
      id: 4, downloadId: 9, triggerAt: 0, repeatSecs: 0, zone: null, enabled: true,
    });
    expect(taskFromDaemon(null).enabled).toBe(true);
    expect(taskFromDaemon({ enabled: false }).enabled).toBe(false);
  });

  test("a time and a repeat are whole seconds: a fraction is cut off, and what is not finite is nothing", () => {
    expect(taskFromDaemon({ id: 1, triggerAt: 1790000000.9, repeatSecs: 90.9 })).toMatchObject({ triggerAt: 1790000000, repeatSecs: 90 });
    for (const odd of [Infinity, "Infinity", -Infinity, NaN]) expect(taskFromDaemon({ id: 1, triggerAt: odd, repeatSecs: odd })).toMatchObject({ triggerAt: 0, repeatSecs: 0 });
  });

  test("a task that names no download has none, not download 0", () => {
    expect(taskFromDaemon({ id: 1 }).downloadId).toBeNull();
    expect(taskFromDaemon({ id: 1, downloadId: null }).downloadId).toBeNull();
    expect(taskFromDaemon({ id: 1, downloadId: 0 }).downloadId).toBe(0);
  });
});

describe("followsClock", () => {
  test.each([
    [86400, true],
    [172800, true],
    [604800, true],
    [1209600, true],
    [0, false],
    [3600, false],
    [43200, false],
    [86401, false],
    [129600, false],
    [-86400, false],
    [NaN, false],
    [undefined, false],
    ["86400", true],
    ["x", false],
  ])("a repeat of %s seconds %s", (secs, follows) => expect(followsClock(secs)).toBe(follows));

  test("is the repeat the form offers that is a number of days", () => {
    expect(REPEAT_CHOICES.filter(({ secs }) => followsClock(secs)).map(({ secs }) => secs)).toEqual([86400, 604800]);
  });
});

describe("taskToDaemon", () => {
  const at = { downloadId: 7, triggerAt: 1790000000 };

  test("sends the three things every task has, and nothing else the daemon would not read", () => {
    expect(taskToDaemon({ ...at, junk: true, enabled: true, id: 9 })).toEqual({ downloadId: 7, triggerAt: 1790000000, repeatSecs: 0 });
  });

  test("a repeat of whole days goes with its zone", () => {
    expect(taskToDaemon({ ...at, repeatSecs: 86400, zone: "Africa/Nairobi" })).toEqual({
      downloadId: 7, triggerAt: 1790000000, repeatSecs: 86400, zone: "Africa/Nairobi",
    });
    expect(taskToDaemon({ ...at, repeatSecs: 604800, zone: "America/New_York" }).zone).toBe("America/New_York");
  });

  test("a task that runs once, or repeats by the hour, does not: the daemon would not read it", () => {
    for (const repeatSecs of [0, undefined, 3600, 90000]) expect(taskToDaemon({ ...at, repeatSecs, zone: "Africa/Nairobi" })).not.toHaveProperty("zone");
  });

  test("a repeat of whole days with no zone given leaves the choice to the daemon", () => {
    for (const zone of [undefined, null, ""]) expect(taskToDaemon({ ...at, repeatSecs: 86400, zone })).not.toHaveProperty("zone");
  });
});

describe("validateWhen", () => {
  const nowMs = Date.UTC(2026, 10, 5, 12, 0, 0); /* 12:00 UTC on 5 November: 15:00 in Nairobi, 07:00 in New York */
  const ok = { when: "2026-11-06T02:00", zone: "Africa/Nairobi", nowMs };

  test("a time in the future is fine", () => {
    expect(validateWhen(ok)).toBeNull();
  });

  test("a time must be given, and be one", () => {
    expect(validateWhen({ ...ok, when: "" })).toEqual({ field: "when", message: "Choose when to start it." });
    expect(validateWhen({ ...ok, when: undefined })).toEqual({ field: "when", message: "Choose when to start it." });
    expect(validateWhen({ ...ok, when: "2026-02-30T02:00" })).toEqual({ field: "when", message: "That is not a valid date and time." });
    expect(validateWhen({ ...ok, when: "tomorrow" })).toEqual({ field: "when", message: "That is not a valid date and time." });
  });

  test("the time must be after now: the same second is too late, the next is not", () => {
    /* 12:00:00 UTC is 15:00 in Nairobi */
    expect(validateWhen({ ...ok, when: "2026-11-05T15:00" })).toEqual({ field: "when", message: "Choose a time in the future." });
    expect(validateWhen({ ...ok, when: "2026-11-05T15:00", nowMs: nowMs - 1000 })).toBeNull();
    expect(validateWhen({ ...ok, when: "2026-11-05T14:59" })).toMatchObject({ field: "when" });
  });

  test("the time is read on the clocks of the zone, so the same text is a different moment in each", () => {
    /* 14:00 on 5 November is 11:00 UTC in Nairobi (past) and 19:00 UTC in New York (to come) */
    const when = "2026-11-05T14:00";
    expect(validateWhen({ ...ok, when, zone: "Africa/Nairobi" })).toEqual({ field: "when", message: "Choose a time in the future." });
    expect(validateWhen({ ...ok, when, zone: "America/New_York" })).toBeNull();
    expect(validateWhen({ ...ok, when, zone: "UTC" })).toBeNull();
  });

  test("a time the clocks skip is refused, and the zone is named", () => {
    /* New York, 8 March 2026: 02:00 became 03:00 */
    const early = { ...ok, zone: "America/New_York", nowMs: Date.UTC(2026, 2, 1) };
    expect(validateWhen({ ...early, when: "2026-03-08T02:30" })).toEqual({
      field: "when", message: "That time does not exist in America/New_York: the clocks skip it.",
    });
    expect(validateWhen({ ...early, when: "2026-03-08T01:59" })).toBeNull();
    expect(validateWhen({ ...early, when: "2026-03-08T03:00" })).toBeNull();
  });

  test("a time the clocks read twice is fine: the first is used", () => {
    /* New York, 1 November 2026: 01:30 was 05:30 UTC (summer time) and again 06:30 UTC (winter time) */
    const when = "2026-11-01T01:30";
    const zone = "America/New_York";
    expect(validateWhen({ when, zone, nowMs: Date.UTC(2026, 10, 1, 5, 29, 59) })).toBeNull();
    expect(validateWhen({ when, zone, nowMs: Date.UTC(2026, 10, 1, 5, 30, 0) })).toEqual({ field: "when", message: "Choose a time in the future." });
  });

  test.each([
    ["none", undefined],
    ["null", null],
    ["empty", ""],
    ["a name nobody knows", "Mars/Olympus_Mons"],
    ["not a string", 5],
  ])("a time zone must be chosen, and be one: %s", (_what, zone) => {
    expect(validateWhen({ ...ok, zone })).toEqual({ field: "zone", message: "Choose a time zone." });
  });

  test("the zone is checked before the time, as the time cannot be read without it", () => {
    expect(validateWhen({ when: "", zone: "Mars/Olympus_Mons", nowMs })).toMatchObject({ field: "zone" });
  });
});

describe("validateTask", () => {
  const nowMs = Date.UTC(2026, 10, 5, 12, 0, 0);
  const ok = { downloadId: 7, when: "2026-11-06T02:00", zone: "Africa/Nairobi", nowMs };

  test("a download in the future is fine", () => {
    expect(validateTask(ok)).toBeNull();
  });

  test("a download must be chosen", () => {
    expect(validateTask({ ...ok, downloadId: NaN })).toMatchObject({ field: "download", message: "Choose a download." });
    expect(validateTask({ ...ok, downloadId: undefined })).toMatchObject({ field: "download" });
    expect(validateTask({ ...ok, downloadId: "7" })).toMatchObject({ field: "download" });
  });

  test("what is wrong with the time or the zone is told as validateWhen tells it", () => {
    expect(validateTask({ ...ok, when: "" })).toEqual(validateWhen({ ...ok, when: "" }));
    expect(validateTask({ ...ok, zone: "" })).toEqual(validateWhen({ ...ok, zone: "" }));
    expect(validateTask({ ...ok, when: "2026-11-05T14:00" })).toEqual({ field: "when", message: "Choose a time in the future." });
  });

  test("the download is checked first", () => {
    expect(validateTask({ downloadId: NaN, when: "", zone: "", nowMs })).toMatchObject({ field: "download" });
  });
});
