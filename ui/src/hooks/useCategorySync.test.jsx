import React from "react";
import { act, render } from "@testing-library/react";
import { Provider } from "react-redux";
import { makeStore } from "../store";
import { linkChanged } from "../store/connectionSlice";
import { selectCategories } from "../store/categoriesSlice";
import { useCategorySync } from "./useCategorySync";
import { Link } from "../model/connection";
import { categoryFromDaemon } from "../model/categories";
import { getCategories } from "../api/categories";
import { daemonCategories } from "../testing/fixtures";

jest.mock("../api/categories");

function Probe() {
  useCategorySync();
  return null;
}

const mount = (store) =>
  render(
    <Provider store={store}>
      <Probe />
    </Provider>
  );
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const list = () => daemonCategories().map(categoryFromDaemon);
const names = (store) => (selectCategories(store.getState()) || []).map((c) => c.name);

beforeEach(() => {
  getCategories.mockReset();
  getCategories.mockResolvedValue(list());
});

describe("useCategorySync", () => {
  test("reads nothing while there is no link to the daemon", async () => {
    const store = makeStore();
    mount(store);
    await flush();
    expect(getCategories).not.toHaveBeenCalled();

    act(() => { store.dispatch(linkChanged(Link.OFFLINE)); });
    act(() => { store.dispatch(linkChanged(Link.UNAUTHORIZED)); });
    await flush();
    expect(getCategories).not.toHaveBeenCalled();
    expect(selectCategories(store.getState())).toBeNull();
  });

  test("reads the categories when the link goes live, and again after every reconnect", async () => {
    const store = makeStore();
    mount(store);

    act(() => { store.dispatch(linkChanged(Link.LIVE)); });
    await flush();
    expect(getCategories).toHaveBeenCalledTimes(1);
    expect(names(store)).toHaveLength(6);

    act(() => { store.dispatch(linkChanged(Link.OFFLINE)); });
    getCategories.mockResolvedValue(list().slice(0, 2));
    act(() => { store.dispatch(linkChanged(Link.LIVE)); });
    await flush();
    expect(getCategories).toHaveBeenCalledTimes(2);
    expect(names(store)).toEqual(["Video", "Audio"]);
  });

  test("reads them at once when it is mounted over a link that is already live", async () => {
    const store = makeStore();
    store.dispatch(linkChanged(Link.LIVE));
    mount(store);
    await flush();
    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  test("a change to anything else about the connection does not read them again", async () => {
    const store = makeStore();
    mount(store);
    act(() => { store.dispatch(linkChanged(Link.LIVE)); });
    await flush();
    act(() => { store.dispatch({ type: "connection/coreChanged", payload: { up: false, reason: "x" } }); });
    await flush();
    expect(getCategories).toHaveBeenCalledTimes(1);
  });

  test("a read that fails leaves the app working, and the next connection tries again", async () => {
    getCategories.mockRejectedValueOnce(new Error("Cannot reach the daemon."));
    const store = makeStore();
    mount(store);
    act(() => { store.dispatch(linkChanged(Link.LIVE)); });
    await flush();
    expect(selectCategories(store.getState())).toBeNull();
    expect(store.getState().categories.error).toBe("Cannot reach the daemon.");

    act(() => { store.dispatch(linkChanged(Link.OFFLINE)); });
    act(() => { store.dispatch(linkChanged(Link.LIVE)); });
    await flush();
    expect(names(store)).toHaveLength(6);
    expect(store.getState().categories.error).toBe("");
  });
});
