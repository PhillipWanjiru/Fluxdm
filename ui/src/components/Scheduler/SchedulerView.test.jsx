import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import { received } from "../../store/downloadsSlice";
import { scheduleChanged } from "../../store/scheduleSlice";
import SchedulerView, { REFRESH_MS } from "./SchedulerView";
import ScheduleForm from "./ScheduleForm";
import { createTask, deleteTask, getTasks } from "../../api/scheduler";
import { ApiError } from "../../api/errors";
import { fromDaemon } from "../../model/downloads";
import * as zones from "../../model/zones";
import { browserZone, formatWhen, resolveLocal, wallClock } from "../../model/zones";
import { daemonDownload } from "../../testing/fixtures";

jest.mock("../../api/scheduler");

const NOW = new Date(2026, 10, 5, 12, 0, 0); /* Thursday 5 November 2026, noon, local time */
const secs = (offset = 0) => Math.floor(NOW.getTime() / 1000) + offset;

const dl = (id, status, name, over = {}) =>
  fromDaemon(daemonDownload({ id, status, speedBps: 0, filePath: `/d/${name}`, url: `https://example.com/${name}`, ...over }));
const task = (over) => ({ id: 1, downloadId: 2, triggerAt: secs(3600), repeatSecs: 0, zone: null, enabled: true, ...over });

/* A zone that is not this computer's, whichever computer this runs on. */
const away = browserZone() === "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo";
/* What a time typed into the form is, on the clocks of a zone. */
const at = (text, zone = browserZone()) => resolveLocal(text, zone).secs;
/* A time that is in the future on the clocks of any zone, whichever this computer is set to: NOW is noon on 5 November
 * here, which is at latest midnight at the start of the 6th in UTC, and no clock is more than 14 hours ahead of it. */
const LATER = "2026-11-08T12:00";

/* one download in each state */
const downloads = () => [
  dl(1, 1, "running.iso"),
  dl(2, 2, "paused.iso"),
  dl(3, 0, "queued.iso"),
  dl(4, 3, "done.iso", { downloaded: 1000 }),
  dl(5, 4, "failed.iso", { errorMessage: "connection reset by peer" }),
];

/* The clock stands still at NOW, so what the cards say about "in 1m 00s" is exact. Timers are real, which is what
 * user-event is built for; the few tests about the ten-second refresh switch to fake ones (withFakeTimers). */
let clock;
beforeEach(() => {
  clock = jest.spyOn(Date, "now").mockReturnValue(NOW.getTime());
  getTasks.mockReset();
  createTask.mockReset();
  deleteTask.mockReset();
});
afterEach(() => {
  jest.useRealTimers();
  clock.mockRestore();
});

function withFakeTimers() {
  jest.useFakeTimers("modern");
  jest.setSystemTime(NOW);
}

/* Renders the view over a store holding `list`; the first read of the schedule answers `tasks`, or fails with `error`. */
async function setup({ list = downloads(), tasks = [], error = null } = {}) {
  if (error) getTasks.mockRejectedValue(error);
  else getTasks.mockResolvedValue(tasks);
  const store = makeStore();
  store.dispatch(received(list));
  const user = userEvent.setup();
  const view = render(
    <Provider store={store}>
      <SchedulerView />
    </Provider>
  );
  await flush();
  return { store, user, ...view };
}

/* Lets every promise that is waiting run. */
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const tick = (ms) => act(async () => { jest.advanceTimersByTime(ms); for (let i = 0; i < 20; i++) await Promise.resolve(); });

const cards = () => within(screen.getByRole("list", { name: "Scheduled tasks" })).getAllByRole("listitem");
const whenField = () => screen.getByLabelText("START AT");
const zoneField = () => screen.getByLabelText("TIME ZONE");
const pick = async (user, name) => user.selectOptions(screen.getByLabelText("DOWNLOAD"), name);
const submit = (user) => user.click(screen.getByRole("button", { name: "SCHEDULE" }));

describe("the list of tasks", () => {
  test("says there is nothing when there is nothing", async () => {
    await setup({ tasks: [] });
    expect(screen.getByText("No scheduled tasks.")).toBeInTheDocument();
  });

  test("says it is loading until the daemon has answered", () => {
    getTasks.mockReturnValue(new Promise(() => {}));
    render(
      <Provider store={makeStore()}>
        <SchedulerView />
      </Provider>
    );
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("No scheduled tasks.")).not.toBeInTheDocument();
  });

  test("shows each task with its download, when and how often: the soonest first, the finished last", async () => {
    await setup({
      tasks: [
        task({ id: 1, downloadId: 2, triggerAt: secs(3600), repeatSecs: 86400 }),
        task({ id: 2, downloadId: 5, triggerAt: secs(60) }),
        task({ id: 3, downloadId: 2, triggerAt: secs(-100), enabled: false }),
        task({ id: 4, downloadId: 99, triggerAt: secs(7200) }),
      ],
    });

    expect(cards().map((c) => c.dataset.testid)).toEqual(["task-2", "task-1", "task-4", "task-3"]);

    const [soonest, daily, gone, finished] = cards();
    expect(soonest).toHaveTextContent("failed.iso");
    expect(soonest).toHaveTextContent("/d/failed.iso");
    expect(soonest).toHaveTextContent("WAITING");
    expect(soonest).toHaveTextContent(`Starts ${formatWhen(secs(60))} (in 1m 00s)`);
    expect(soonest).not.toHaveTextContent("Every");

    expect(daily).toHaveTextContent("paused.iso");
    expect(daily).toHaveTextContent("in 1h 00m");
    expect(daily).toHaveTextContent("Every day");

    expect(finished).toHaveTextContent("FINISHED");
    expect(finished).toHaveTextContent(`Ran ${formatWhen(secs(-100))}`);
    expect(within(finished).queryByText(/in \d/)).not.toBeInTheDocument();

    expect(gone).toHaveTextContent("Download #99");
    expect(gone).toHaveTextContent("No longer in the list of downloads");
  });

  test("a repeat that keeps the clock of a zone is shown on that clock, and names the zone when it is not this computer's", async () => {
    await setup({
      tasks: [
        task({ id: 1, downloadId: 2, triggerAt: secs(3600), repeatSecs: 86400, zone: away }),
        task({ id: 2, downloadId: 5, triggerAt: secs(7200), repeatSecs: 604800, zone: browserZone() }),
        task({ id: 3, downloadId: 5, triggerAt: secs(10800), repeatSecs: 0, zone: null }),
        task({ id: 4, downloadId: 5, triggerAt: secs(14400), repeatSecs: 0, zone: away }), /* the daemon keeps a zone only for whole days */
        task({ id: 5, downloadId: 5, triggerAt: secs(18000), repeatSecs: 3600, zone: null }), /* every hour has no clock to keep */
      ],
    });
    const [far, home, once, onceWithZone, hourly] = cards();

    expect(far).toHaveTextContent(`Starts ${formatWhen(secs(3600), away)} (in 1h 00m) · Every day · ${away}`);
    expect(home).toHaveTextContent(`Starts ${formatWhen(secs(7200), browserZone())} (in 2h 00m) · Every week`);
    expect(home).not.toHaveTextContent(browserZone());
    expect(once).not.toHaveTextContent("·");
    expect(onceWithZone).not.toHaveTextContent("·");
    expect(onceWithZone).not.toHaveTextContent(away);
    expect(hourly).toHaveTextContent("· Every hour");
    expect(hourly).not.toHaveTextContent("null");
    expect(hourly).not.toHaveTextContent("Every hour ·");
  });

  test("a time is read on the clocks of the task's zone, and on this computer's when the task has none", async () => {
    /* On a computer set to the zone of a task, or to UTC, the two clocks tell the same time, so what is asked for is read. */
    const shown = jest.spyOn(zones, "formatWhen").mockImplementation((epochSecs, zone) => `${epochSecs}@${zone ?? "this computer"}`);
    try {
      await setup({
        tasks: [
          task({ id: 1, downloadId: 2, triggerAt: secs(3600), repeatSecs: 86400, zone: away }),
          task({ id: 2, downloadId: 5, triggerAt: secs(7200) }),
        ],
      });
      const [zoned, plain] = cards();
      expect(zoned).toHaveTextContent(`Starts ${secs(3600)}@${away} (in 1h 00m)`);
      expect(plain).toHaveTextContent(`Starts ${secs(7200)}@this computer (in 2h 00m)`);
    } finally {
      shown.mockRestore();
    }
  });

  test("a task whose time has come is due until the daemon has run it", async () => {
    await setup({ tasks: [task({ triggerAt: secs(-5) })] });
    expect(cards()[0]).toHaveTextContent("DUE");
    expect(cards()[0]).toHaveTextContent("starting now");
  });

  test("is read again every ten seconds, which is how a task that has run shows as finished", async () => {
    withFakeTimers();
    await setup({ tasks: [task({ triggerAt: secs(5) })] });
    expect(cards()[0]).toHaveTextContent("WAITING");

    getTasks.mockResolvedValue([task({ triggerAt: secs(5), enabled: false })]);
    await tick(REFRESH_MS);

    expect(getTasks).toHaveBeenCalledTimes(2);
    expect(cards()[0]).toHaveTextContent("FINISHED");
  });

  test("is read again at once when something else changes the schedule, and the ten seconds start over", async () => {
    withFakeTimers();
    const { store } = await setup({ tasks: [] });
    expect(getTasks).toHaveBeenCalledTimes(1);

    await tick(REFRESH_MS - 1000); /* nearly a turn of the timer has gone by */
    getTasks.mockResolvedValue([task({ id: 7, downloadId: 2 })]);
    await act(async () => {
      store.dispatch(scheduleChanged()); /* the new-download dialog made a task */
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(getTasks).toHaveBeenCalledTimes(2);
    expect(cards().map((c) => c.dataset.testid)).toEqual(["task-7"]);

    await tick(2000); /* the turn that was due is not taken: the timer started again with the read */
    expect(getTasks).toHaveBeenCalledTimes(2);
    await tick(REFRESH_MS - 2000);
    expect(getTasks).toHaveBeenCalledTimes(3);
  });

  test("an answer that was on its way when the schedule changed does not replace the newer one", async () => {
    let late;
    getTasks.mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
    const store = makeStore();
    store.dispatch(received(downloads()));
    render(
      <Provider store={store}>
        <SchedulerView />
      </Provider>
    );
    getTasks.mockResolvedValue([task({ id: 8 })]);
    await act(async () => {
      store.dispatch(scheduleChanged());
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(cards().map((c) => c.dataset.testid)).toEqual(["task-8"]);

    await act(async () => late([])); /* the first read, which began before, answers last */
    expect(cards().map((c) => c.dataset.testid)).toEqual(["task-8"]);
  });

  test("says when the schedule cannot be read, and recovers when it can", async () => {
    withFakeTimers();
    await setup({ error: new ApiError("Cannot reach the FluxDM daemon at http://127.0.0.1:7171.", { kind: "unreachable" }) });
    expect(screen.getByRole("alert")).toHaveTextContent("Could not load the schedule: Cannot reach the FluxDM daemon");
    expect(screen.queryByText("No scheduled tasks.")).not.toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();

    getTasks.mockResolvedValue([task()]);
    await tick(REFRESH_MS);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(cards()).toHaveLength(1);
  });

  test("keeps what it showed when a later read fails, and says so", async () => {
    withFakeTimers();
    await setup({ tasks: [task()] });
    getTasks.mockRejectedValue(new ApiError("The daemon did not answer in time.", { kind: "timeout" }));
    await tick(REFRESH_MS);

    expect(screen.getByRole("alert")).toHaveTextContent("Could not refresh the schedule: The daemon did not answer in time.");
    expect(cards()).toHaveLength(1);
  });

  test("stops reading when it is closed", async () => {
    withFakeTimers();
    const { unmount } = await setup({ tasks: [] });
    unmount();
    await tick(REFRESH_MS * 3);
    expect(getTasks).toHaveBeenCalledTimes(1);
  });
});

describe("the form", () => {
  test("offers the downloads that can be resumed: the paused and the failed", async () => {
    await setup();
    const select = screen.getByLabelText("DOWNLOAD");
    const names = within(select).getAllByRole("option").map((o) => o.textContent);
    expect(names).toEqual(["Choose a download…", "failed.iso (failed)", "paused.iso (paused)"]); /* newest first, as the list */
  });

  test("says what to do when there is nothing to offer", async () => {
    await setup({ list: [dl(1, 1, "running.iso"), dl(4, 3, "done.iso")] });
    const select = screen.getByLabelText("DOWNLOAD");
    expect(select).toBeDisabled();
    expect(within(select).getByRole("option", { name: "Nothing to schedule" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "SCHEDULE" })).toBeDisabled();
    expect(screen.getByText(/Pause a download/)).toBeInTheDocument();
  });

  test("makes a task, shows it, and clears itself", async () => {
    const { user } = await setup();
    createTask.mockImplementation(async (t) => ({ ...t, id: 11, enabled: true }));

    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-06T02:00" } });
    await user.selectOptions(screen.getByLabelText("REPEAT"), "Every day");
    await submit(user);
    await flush();

    expect(createTask).toHaveBeenCalledTimes(1);
    expect(createTask).toHaveBeenCalledWith({ downloadId: 2, triggerAt: at("2026-11-06T02:00"), repeatSecs: 86400, zone: browserZone() });
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toHaveTextContent("paused.iso");
    expect(cards()[0]).toHaveTextContent("Every day");
    expect(screen.getByLabelText("DOWNLOAD")).toHaveValue("");
    expect(whenField()).toHaveValue("");
    expect(screen.getByLabelText("REPEAT")).toHaveValue("0");
    /* and the empty form is not scolded for being empty: nothing has been tried yet */
    expect(screen.getByLabelText("DOWNLOAD")).toHaveAttribute("aria-invalid", "false");
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText("Choose a download.")).not.toBeInTheDocument();
    expect(screen.queryByText("Choose when to start it.")).not.toBeInTheDocument();
  });

  test("starts on the zone this computer is set to, whichever that is", async () => {
    /* A computer set to UTC, as the one these tests run on may be, cannot tell UTC from its own zone, so it is made to say
     * it is in Nairobi. */
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    const nairobi = jest.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function resolvedOptions() {
      return { ...real.call(this), timeZone: "Africa/Nairobi" };
    });
    try {
      await setup();
      expect(zoneField()).toHaveValue("Africa/Nairobi");
      const here = within(screen.getByRole("group", { name: "This computer" })).getAllByRole("option");
      expect(here.map((o) => o.textContent)).toEqual(["Africa/Nairobi"]);
    } finally {
      nairobi.mockRestore();
    }
  });

  test("reads the time on the clocks of the zone chosen, sends that zone, and keeps it for the next task", async () => {
    const { user } = await setup();
    createTask.mockImplementation(async (t) => ({ ...t, id: 11, enabled: true }));
    expect(zoneField()).toHaveValue(browserZone());

    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: LATER } });
    await user.selectOptions(zoneField(), away);
    await user.selectOptions(screen.getByLabelText("REPEAT"), "Every day");
    await submit(user);
    await flush();

    expect(createTask).toHaveBeenCalledWith({ downloadId: 2, triggerAt: at(LATER, away), repeatSecs: 86400, zone: away });
    expect(cards()[0]).toHaveTextContent(`Every day · ${away}`);
    expect(zoneField()).toHaveValue(away); /* a person's time zone is not something that changes from one task to the next */
    expect(whenField()).toHaveValue("");
  });

  test("says that a repeat of whole days keeps its clock time, and what the time is here", async () => {
    const { user } = await setup();
    expect(zoneField()).toHaveAccessibleDescription("");

    await user.selectOptions(screen.getByLabelText("REPEAT"), "Every week");
    expect(zoneField()).toHaveAccessibleDescription("A repeat of whole days keeps this clock time when the clocks change.");

    await user.selectOptions(zoneField(), away);
    fireEvent.change(whenField(), { target: { value: LATER } });
    expect(whenField()).toHaveAccessibleDescription(`That is ${formatWhen(at(LATER, away))} here.`);
  });

  test("refuses a time the clocks skip, naming the zone, and asks the daemon nothing", async () => {
    const { user } = await setup();
    await pick(user, "paused.iso (paused)");
    await user.selectOptions(zoneField(), "America/New_York");
    fireEvent.change(whenField(), { target: { value: "2027-03-14T02:30" } }); /* the clocks there go from 02:00 to 03:00 */
    await submit(user);

    expect(whenField()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("That time does not exist in America/New_York: the clocks skip it.")).toBeInTheDocument();
    expect(createTask).not.toHaveBeenCalled();
  });

  test("takes the first of a time the clocks read twice", async () => {
    const { user } = await setup();
    createTask.mockImplementation(async (t) => ({ ...t, id: 11, enabled: true }));
    await pick(user, "paused.iso (paused)");
    await user.selectOptions(zoneField(), "America/New_York");
    fireEvent.change(whenField(), { target: { value: "2027-11-07T01:30" } }); /* 05:30 UTC, and again at 06:30 UTC */
    expect(screen.getByText(/comes twice that day/)).toBeInTheDocument();
    await submit(user);
    await flush();

    expect(createTask).toHaveBeenCalledWith({ downloadId: 2, triggerAt: Date.UTC(2027, 10, 7, 5, 30) / 1000, repeatSecs: 0, zone: "America/New_York" });
  });

  test("a task that runs once is made with no repeat", async () => {
    const { user } = await setup();
    createTask.mockImplementation(async (t) => ({ ...t, id: 11, enabled: true }));
    await pick(user, "failed.iso (failed)");
    fireEvent.change(whenField(), { target: { value: "2026-11-05T23:30" } });
    await submit(user);
    await flush();
    expect(createTask).toHaveBeenCalledWith({ downloadId: 5, triggerAt: at("2026-11-05T23:30"), repeatSecs: 0, zone: browserZone() });
  });

  test("the picker does not offer a time that has passed", async () => {
    await setup();
    expect(whenField()).toHaveAttribute("min", "2026-11-05T12:00");
  });

  test("says what is wrong beside the field, and asks the daemon nothing", async () => {
    const { user } = await setup();

    await submit(user);
    expect(screen.getByLabelText("DOWNLOAD")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Choose a download.")).toBeInTheDocument();

    await pick(user, "paused.iso (paused)");
    expect(screen.getByLabelText("DOWNLOAD")).toHaveAttribute("aria-invalid", "false");
    expect(screen.getByText("Choose when to start it.")).toBeInTheDocument();
    expect(whenField()).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(whenField(), { target: { value: "2026-11-05T11:00" } });
    expect(screen.getByText("Choose a time in the future.")).toBeInTheDocument();

    fireEvent.change(whenField(), { target: { value: "2026-11-05T13:00" } });
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
    expect(createTask).not.toHaveBeenCalled();
  });

  test("says nothing about the time until the form has been tried", async () => {
    const { user } = await setup();
    await pick(user, "paused.iso (paused)"); /* no time yet, which a try would refuse */
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
    expect(whenField()).toHaveAccessibleDescription("");
    expect(screen.queryByText("Choose when to start it.")).not.toBeInTheDocument();

    fireEvent.change(whenField(), { target: { value: "2026-11-05T11:00" } }); /* an hour ago */
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText("Choose a time in the future.")).not.toBeInTheDocument();
  });

  test("measures the future by the clock it is given, and offers nothing before it", () => {
    const later = Date.UTC(2030, 0, 1, 12, 0, 0);
    render(<ScheduleForm candidates={[{ id: 2, name: "paused.iso", state: "paused" }]} onCreate={jest.fn()} now={() => later} />);
    expect(whenField()).toHaveAttribute("min", wallClock(later, browserZone()));
    expect(whenField()).not.toHaveAttribute("min", wallClock(NOW.getTime(), browserZone()));
  });

  test("a time that was in the future when typed but is not any more is not sent", async () => {
    const { user } = await setup();
    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-05T12:30" } });
    clock.mockReturnValue(new Date(2026, 10, 5, 12, 31, 0).getTime()); /* the user took their time */
    await submit(user);
    expect(createTask).not.toHaveBeenCalled();
    expect(screen.getByText("Choose a time in the future.")).toBeInTheDocument();
  });

  test("shows what the daemon refuses, and keeps what was typed", async () => {
    const { user } = await setup();
    createTask.mockRejectedValue(new ApiError("The daemon is not ready (is fluxdm-core running?).", { kind: "unavailable", status: 503 }));
    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-06T02:00" } });
    await submit(user);
    await flush();

    expect(screen.getByRole("alert")).toHaveTextContent("The daemon is not ready");
    expect(screen.getByLabelText("DOWNLOAD")).toHaveValue("2");
    expect(whenField()).toHaveValue("2026-11-06T02:00");
    expect(screen.getByRole("button", { name: "SCHEDULE" })).toBeEnabled();
    expect(screen.queryByRole("list", { name: "Scheduled tasks" })).not.toBeInTheDocument();
  });

  test.each([
    ["the time", async () => fireEvent.change(whenField(), { target: { value: "2026-11-06T03:00" } })],
    ["the zone", (user) => user.selectOptions(zoneField(), away)],
    ["the repeat", (user) => user.selectOptions(screen.getByLabelText("REPEAT"), "Every day")],
    ["the download", (user) => pick(user, "failed.iso (failed)")],
  ])("what the daemon refused is not said any more once %s is changed", async (_what, change) => {
    const { user } = await setup();
    createTask.mockRejectedValue(new ApiError("The daemon is not ready (is fluxdm-core running?).", { kind: "unavailable", status: 503 }));
    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-06T02:00" } });
    await submit(user);
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("The daemon is not ready");

    await change(user);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("what the daemon refused is gone when the next try is sent, and stays gone when that works", async () => {
    const { user } = await setup();
    createTask.mockRejectedValueOnce(new ApiError("The daemon is not ready (is fluxdm-core running?).", { kind: "unavailable", status: 503 }));
    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-06T02:00" } });
    await submit(user);
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("The daemon is not ready");

    let finish;
    createTask.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await submit(user);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(); /* while it is being sent */

    await act(async () => finish({ id: 11, downloadId: 2, triggerAt: at("2026-11-06T02:00"), repeatSecs: 0, zone: null, enabled: true }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(cards()).toHaveLength(1);
  });

  test("keeps the button clear of the hints above it, with one gap and not two", async () => {
    const { user } = await setup();
    /* jsdom lays nothing out, so the styles are read. The button asks for the space above it, which it had none
     * of: it sat on the hint under the fields. */
    const button = screen.getByRole("button", { name: "SCHEDULE" });
    expect(button.style.marginTop).toBe("12px");

    /* What the daemon refuses is drawn between the two, and used to carry a margin below it for the same purpose. */
    createTask.mockRejectedValue(new ApiError("The daemon is not ready (is fluxdm-core running?).", { kind: "unavailable", status: 503 }));
    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-06T02:00" } });
    await submit(user);
    await flush();
    expect(screen.getByRole("alert").style.marginBottom).toBe("0px");
    expect(screen.getByRole("button", { name: "SCHEDULE" }).style.marginTop).toBe("12px");
  });

  test("a second click while it is being made does not make it twice", async () => {
    const { user } = await setup();
    let finish;
    createTask.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-06T02:00" } });
    await submit(user);
    expect(screen.getByRole("button", { name: "SCHEDULING…" })).toBeDisabled();
    expect(whenField()).toBeDisabled(); /* what is being sent is not changed under it */
    expect(zoneField()).toBeDisabled();
    expect(screen.getByLabelText("REPEAT")).toBeDisabled();
    fireEvent.submit(screen.getByRole("form", { name: "NEW SCHEDULE" }));
    expect(createTask).toHaveBeenCalledTimes(1);

    await act(async () => finish({ id: 1, downloadId: 2, triggerAt: secs(3600), repeatSecs: 0, enabled: true }));
    expect(cards()).toHaveLength(1);
    expect(whenField()).toBeEnabled();
    expect(zoneField()).toBeEnabled();
    expect(screen.getByLabelText("REPEAT")).toBeEnabled();
  });

  test("a read that was under way does not make the new task disappear", async () => {
    let answer;
    getTasks.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const store = makeStore();
    store.dispatch(received(downloads()));
    const user = userEvent.setup();
    render(
      <Provider store={store}>
        <SchedulerView />
      </Provider>
    );
    createTask.mockImplementation(async (t) => ({ ...t, id: 11, enabled: true }));

    await pick(user, "paused.iso (paused)");
    fireEvent.change(whenField(), { target: { value: "2026-11-06T02:00" } });
    await submit(user);
    await flush();
    expect(cards()).toHaveLength(1);

    await act(async () => answer([])); /* the first read, which began before the task existed, answers late */
    expect(cards()).toHaveLength(1);
  });
});

describe("deleting a task", () => {
  test("asks first, and does nothing if the answer is no", async () => {
    const { user } = await setup({ tasks: [task({ id: 1, downloadId: 2 })] });
    await user.click(screen.getByRole("button", { name: "Delete schedule for paused.iso" }));

    const dialog = screen.getByRole("alertdialog", { name: "Delete this schedule?" });
    expect(dialog).toHaveTextContent("paused.iso will no longer be started by it. The download itself is not touched.");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(deleteTask).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(1);
  });

  test("deletes it when confirmed, and the card goes", async () => {
    const { user } = await setup({ tasks: [task({ id: 1, downloadId: 2 }), task({ id: 2, downloadId: 5, triggerAt: secs(7200) })] });
    deleteTask.mockResolvedValue(undefined);
    await user.click(screen.getByRole("button", { name: "Delete schedule for paused.iso" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await flush();

    expect(deleteTask).toHaveBeenCalledWith(1);
    expect(cards().map((c) => c.dataset.testid)).toEqual(["task-2"]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("says why it could not, and keeps the card", async () => {
    const { user } = await setup({ tasks: [task()] });
    deleteTask.mockRejectedValue(new ApiError("The daemon did not answer in time.", { kind: "timeout" }));
    await user.click(screen.getByRole("button", { name: "Delete schedule for paused.iso" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await flush();

    expect(screen.getByRole("alert")).toHaveTextContent("The daemon did not answer in time.");
    expect(cards()).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Delete schedule for paused.iso" })).toBeEnabled();
  });

  test("a task that is already gone is simply gone", async () => {
    const { user } = await setup({ tasks: [task()] });
    deleteTask.mockRejectedValue(new ApiError("The daemon does not know that.", { kind: "not_found", status: 404 }));
    await user.click(screen.getByRole("button", { name: "Delete schedule for paused.iso" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await flush();

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("No scheduled tasks.")).toBeInTheDocument();
  });

  test("a task of a download that was removed is named by its number in the question", async () => {
    const { user } = await setup({ tasks: [task({ downloadId: 99 })] });
    await user.click(screen.getByRole("button", { name: "Delete schedule for Download #99" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Download #99 will no longer be started by it.");
  });
});
