import React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import { initialSettings } from "../../store/settingsSlice";
import { loadSettings, persistSettings } from "../../store/persist";
import SettingsView from "./SettingsView";
import { getBandwidthLimit } from "../../api/stats";
import { getCategories } from "../../api/categories";
import { categoryFromDaemon } from "../../model/categories";
import { daemonCategories } from "../../testing/fixtures";
import { startThemeSync } from "../../store/themeSync";

jest.mock("../../api/stats"); /* the limit on all downloads together is the daemon's; GlobalLimit.test.jsx covers it */
jest.mock("../../api/categories"); /* so are the categories; CategorySettings.test.jsx covers them */

beforeEach(() => {
  getBandwidthLimit.mockReset();
  getBandwidthLimit.mockResolvedValue(0);
  getCategories.mockReset();
  getCategories.mockResolvedValue(daemonCategories().map(categoryFromDaemon));
});
afterEach(() => {
  window.localStorage.clear();
  delete window.fluxdm; /* the desktop shell's dialog, where a test gives the page one */
});

function setup() {
  const store = makeStore({ settings: { ...initialSettings } });
  persistSettings(store);
  const user = userEvent.setup();
  render(
    <Provider store={store}>
      <SettingsView />
    </Provider>
  );
  return { store, user };
}

describe("the tabs", () => {
  test("are Network, Storage, Categories and Appearance, in that order, and Network is open to begin with", async () => {
    setup();
    await screen.findByText("Currently no limit."); /* what the Network tab reads from the daemon has come */
    const names = ["Network", "Storage", "Categories", "Appearance"];
    const tabs = screen.getAllByRole("button").filter((button) => names.includes(button.textContent));
    expect(tabs.map((tab) => tab.textContent)).toEqual(names);
    expect(tabs.map((tab) => tab.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false"]);
  });

  test("Categories shows the categories, and nothing is read from the daemon until it is opened", async () => {
    const { user } = setup();
    expect(getCategories).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Categories" }));
    expect(screen.getByRole("button", { name: "Categories" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("list", { name: "Categories" })).toBeInTheDocument();
    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  test("Categories reads them again each time it is opened", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Categories" }));
    await screen.findByRole("list", { name: "Categories" });
    await user.click(screen.getByRole("button", { name: "Storage" }));
    expect(screen.queryByRole("list", { name: "Categories" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Categories" }));
    expect(await screen.findByRole("list", { name: "Categories" })).toBeInTheDocument();
    expect(getCategories).toHaveBeenCalledTimes(2);
  });
});

describe("storage settings", () => {
  test("the default folder can be changed, and is kept for the next start", async () => {
    const { store, user } = setup();
    await user.click(screen.getByRole("button", { name: "Storage" }));
    const input = screen.getByLabelText("DEFAULT DOWNLOAD FOLDER");
    expect(input).toHaveValue("~/Downloads");

    await user.clear(input);
    await user.type(input, "/mnt/big/dl");

    expect(store.getState().settings.downloadDir).toBe("/mnt/big/dl");
    expect(loadSettings().downloadDir).toBe("/mnt/big/dl");
    expect(input).toHaveAttribute("aria-invalid", "false");
  });

  test("says so when what is typed would not be kept", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Storage" }));
    const input = screen.getByLabelText("DEFAULT DOWNLOAD FOLDER");

    await user.clear(input);
    await user.type(input, "Downloads");

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/Not saved/)).toBeInTheDocument();
    expect(loadSettings().downloadDir).toBeUndefined(); // nothing unusable is stored: the next start uses the default
  });
});

describe("choosing the default folder in the system's dialog", () => {
  const browse = () => screen.getByRole("button", { name: "Browse for the default download folder" });

  test("is not offered in a plain browser", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Storage" }));
    expect(screen.queryByRole("button", { name: /browse/i })).not.toBeInTheDocument();
  });

  test("opens at the folder that is set, and what is chosen becomes the default, and is kept for the next start", async () => {
    const pick = jest.fn(() => Promise.resolve("/mnt/big/dl"));
    window.fluxdm = { pickFolder: pick };
    const { store, user } = setup();
    await user.click(screen.getByRole("button", { name: "Storage" }));
    await user.click(browse());

    expect(pick).toHaveBeenCalledWith("~/Downloads");
    expect(screen.getByLabelText("DEFAULT DOWNLOAD FOLDER")).toHaveValue("/mnt/big/dl");
    expect(store.getState().settings.downloadDir).toBe("/mnt/big/dl");
    expect(loadSettings().downloadDir).toBe("/mnt/big/dl");
  });

  test("changes nothing when the dialog is given up", async () => {
    window.fluxdm = { pickFolder: jest.fn(() => Promise.resolve("")) };
    const { store, user } = setup();
    await user.click(screen.getByRole("button", { name: "Storage" }));
    await user.click(browse());
    expect(store.getState().settings.downloadDir).toBe("~/Downloads");
    expect(loadSettings().downloadDir).toBeUndefined();
  });
});

describe("network settings", () => {
  test("the default segment count is chosen from the same list the dialog offers, and kept", async () => {
    const { store, user } = setup();
    const group = screen.getByRole("group", { name: "Default segments" });
    expect(within(group).getAllByRole("button")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "8×" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "16×" }));

    expect(screen.getByRole("button", { name: "16×" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "8×" })).toHaveAttribute("aria-pressed", "false");
    expect(store.getState().settings.defaultSegments).toBe(16);
    expect(loadSettings().defaultSegments).toBe(16);
  });
});

describe("appearance settings", () => {
  const open = async (user) => user.click(screen.getByRole("button", { name: "Appearance" }));
  const chosen = () => within(screen.getByRole("group", { name: "Theme" })).getAllByRole("button", { pressed: true }).map((b) => b.textContent);

  test("offer dark, light and match system, with dark on to begin with, and no talk of a later phase", async () => {
    const { user } = setup();
    await open(user);
    const group = screen.getByRole("group", { name: "Theme" });
    expect(within(group).getAllByRole("button").map((b) => b.textContent)).toEqual(["Dark", "Light", "Match system"]);
    expect(chosen()).toEqual(["Dark"]);
    expect(screen.queryByText(/Phase 5|coming/i)).toBeNull();
  });

  test("a choice is made in the store and kept for the next start", async () => {
    const { store, user } = setup();
    await open(user);

    await user.click(screen.getByRole("button", { name: "Light" }));
    expect(chosen()).toEqual(["Light"]);
    expect(store.getState().settings.theme).toBe("light");
    expect(loadSettings().theme).toBe("light");

    await user.click(screen.getByRole("button", { name: "Match system" }));
    expect(chosen()).toEqual(["Match system"]);
    expect(store.getState().settings.theme).toBe("system");
    expect(loadSettings().theme).toBe("system");
  });

  test("shows the choice that was kept, when the settings are opened on the next start", async () => {
    window.localStorage.setItem("fluxdm.settings.v1", JSON.stringify({ theme: "system" }));
    const store = makeStore({ settings: { ...initialSettings, ...loadSettings() } });
    const user = userEvent.setup();
    render(
      <Provider store={store}>
        <SettingsView />
      </Provider>
    );
    await open(user);
    expect(chosen()).toEqual(["Match system"]);
  });

  test("a click reaches the page: <html> takes the look, and match system follows the computer", async () => {
    const { store, user } = setup();
    const listeners = new Set();
    const query = { matches: false, addEventListener: (_t, fn) => listeners.add(fn), removeEventListener: (_t, fn) => listeners.delete(fn) };
    const stop = startThemeSync(store, { query });
    try {
      expect(document.documentElement).toHaveAttribute("data-theme", "dark");
      await open(user);

      await user.click(screen.getByRole("button", { name: "Light" }));
      expect(document.documentElement).toHaveAttribute("data-theme", "light");

      await user.click(screen.getByRole("button", { name: "Match system" }));
      expect(document.documentElement).toHaveAttribute("data-theme", "dark");
      query.matches = true;
      listeners.forEach((fn) => fn());
      expect(document.documentElement).toHaveAttribute("data-theme", "light");

      await user.click(screen.getByRole("button", { name: "Dark" }));
      expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    } finally {
      stop();
      document.documentElement.removeAttribute("data-theme");
    }
  });
});
