import React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import { categoriesLoaded, readStarted } from "../../store/categoriesSlice";
import { categoryFromDaemon } from "../../model/categories";
import { daemonCategories } from "../../testing/fixtures";
import Sidebar from "./Sidebar";

const VIEWS = [
  { id: "downloads", label: "Downloads" },
  { id: "scheduler", label: "Scheduler" },
  { id: "settings", label: "Settings" },
];

function setup(active = "downloads", { categories = false } = {}) {
  const onNavigate = jest.fn();
  const onChooseCategory = jest.fn();
  const user = userEvent.setup();
  const store = makeStore();
  if (categories) {
    store.dispatch(readStarted());
    store.dispatch(categoriesLoaded({ items: daemonCategories().map(categoryFromDaemon), version: store.getState().categories.version }));
  }
  render(
    <Provider store={store}>
      <Sidebar views={VIEWS} active={active} onNavigate={onNavigate} onChooseCategory={onChooseCategory} />
    </Provider>
  );
  return { onNavigate, onChooseCategory, user };
}

describe("the sidebar", () => {
  test("lists the views, in order, as the main navigation", () => {
    setup();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual(["Downloads", "Scheduler", "Settings"]);
  });

  test("marks the view on show as the current page, and only that one", () => {
    setup("scheduler");
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("button", { name: "Scheduler" })).toHaveAttribute("aria-current", "page");
    for (const name of ["Downloads", "Settings"]) {
      expect(within(nav).getByRole("button", { name })).not.toHaveAttribute("aria-current");
    }
  });

  test("goes to the view that was clicked", async () => {
    const { onNavigate, user } = setup();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(onNavigate).toHaveBeenCalledWith("settings");
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  test("is reached with the keyboard", async () => {
    const { onNavigate, user } = setup();
    await user.tab();
    expect(screen.getByRole("button", { name: "Downloads" })).toHaveFocus();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onNavigate).toHaveBeenCalledWith("scheduler");
  });

  test("shows the bandwidth and the daemon indicators under the navigation", () => {
    setup();
    expect(screen.getByText("BANDWIDTH")).toBeInTheDocument();
    expect(screen.getByText("DAEMON")).toBeInTheDocument();
  });

  describe("the categories", () => {
    test("are not listed until they have been read", () => {
      setup();
      expect(screen.queryByRole("region", { name: "CATEGORIES" })).not.toBeInTheDocument();
    });

    test("are listed under the navigation once they have, and are not part of it", () => {
      setup("downloads", { categories: true });
      expect(screen.getByRole("region", { name: "CATEGORIES" })).toBeInTheDocument();
      const nav = screen.getByRole("navigation", { name: "Main" });
      expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual(["Downloads", "Scheduler", "Settings"]);
      expect(within(nav).queryByRole("button", { name: /Video/ })).not.toBeInTheDocument();
    });

    test("choosing one tells the app, so that the list it narrows can be brought on show, and goes to no view by itself", async () => {
      const { onNavigate, onChooseCategory, user } = setup("settings", { categories: true });
      await user.click(screen.getByRole("button", { name: /^Video\s*\d+$/ }));
      expect(onChooseCategory).toHaveBeenCalledTimes(1);
      expect(onNavigate).not.toHaveBeenCalled();
    });

    test("do not stand in the way of the indicators below", () => {
      setup("downloads", { categories: true });
      expect(screen.getByText("BANDWIDTH")).toBeInTheDocument();
      expect(screen.getByText("DAEMON")).toBeInTheDocument();
    });
  });
});
