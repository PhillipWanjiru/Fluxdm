import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import App from "./App";
import { makeStore } from "./store";
import { getTasks } from "./api/scheduler";
import { getBandwidthLimit } from "./api/stats";

jest.mock("./hooks/useLiveSync");
jest.mock("./api/scheduler");
jest.mock("./api/stats");

/* The three views, each standing in for itself and each able to break. The names start with "mock" so that the
 * factories below may use them. */
const mockBroken = new Set();
const mockView = (id, heading) => () => {
  if (mockBroken.has(id)) throw new Error(`the ${id} view broke`);
  return <h2>{heading}</h2>;
};
jest.mock("./components/Downloads/DownloadList", () => ({ __esModule: true, default: (p) => mockView("downloads", "THE LIST")(p) }));
jest.mock("./components/Scheduler/SchedulerView", () => ({ __esModule: true, default: (p) => mockView("scheduler", "THE SCHEDULE")(p) }));
jest.mock("./components/Settings/SettingsView", () => ({ __esModule: true, default: (p) => mockView("settings", "THE SETTINGS")(p) }));

beforeEach(() => {
  mockBroken.clear();
  jest.spyOn(console, "error").mockImplementation(() => {});
  getTasks.mockResolvedValue([]);
  getBandwidthLimit.mockResolvedValue(0);
});
afterEach(() => jest.restoreAllMocks());

const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
async function setup() {
  const user = userEvent.setup();
  render(
    <Provider store={makeStore()}>
      <App />
    </Provider>
  );
  await flush();
  return user;
}
const go = (user, name) => user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name }));

describe("a view that breaks", () => {
  test.each([
    ["Downloads", "downloads", "THE LIST"],
    ["Scheduler", "scheduler", "THE SCHEDULE"],
    ["Settings", "settings", "THE SETTINGS"],
  ])("%s is replaced by an alert that names it", async (label, id, heading) => {
    mockBroken.add(id);
    const user = await setup();
    if (id !== "downloads") await go(user, label);

    const alert = screen.getByRole("alert", { name: `${label} stopped working` });
    expect(alert).toBeVisible();
    expect(alert).toHaveTextContent(`the ${id} view broke`);
    expect(screen.queryByRole("heading", { name: heading })).not.toBeInTheDocument();
  });

  test("leaves the sidebar and the other views usable", async () => {
    mockBroken.add("scheduler");
    const user = await setup();
    await go(user, "Scheduler");
    expect(screen.getByRole("alert", { name: "Scheduler stopped working" })).toBeVisible();

    await go(user, "Settings");
    expect(screen.getByRole("heading", { name: "THE SETTINGS" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await go(user, "Downloads");
    expect(screen.getByRole("heading", { name: "THE LIST" })).toBeVisible();
  });

  test("is Try again when the cause is gone", async () => {
    mockBroken.add("settings");
    const user = await setup();
    await go(user, "Settings");
    mockBroken.clear();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("heading", { name: "THE SETTINGS" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("does not break the other mounted view: the list keeps its own alert out of the others", async () => {
    mockBroken.add("downloads");
    const user = await setup();
    await go(user, "Settings");
    expect(screen.getByRole("heading", { name: "THE SETTINGS" })).toBeVisible();
    expect(screen.getByRole("alert", { hidden: true, name: "Downloads stopped working" })).not.toBeVisible();
  });
});
