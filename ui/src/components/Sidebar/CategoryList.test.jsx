import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import CategoryList from "./CategoryList";
import { categoriesFailed, categoriesLoaded, categoryChosen, readStarted, selectChosenId } from "../../store/categoriesSlice";
import { received } from "../../store/downloadsSlice";
import { categoryFromDaemon } from "../../model/categories";
import { fromDaemon } from "../../model/downloads";
import { daemonCategories, daemonCategory, daemonDownload, daemonList } from "../../testing/fixtures";

const categories = (raw = daemonCategories()) => raw.map(categoryFromDaemon);

/* A store that has read the categories (unless it is told it has not), over the five downloads of daemonList. */
function renderList({ items = categories(), onChosen } = {}) {
  const store = makeStore();
  store.dispatch(received(daemonList().map(fromDaemon)));
  if (items) {
    store.dispatch(readStarted());
    store.dispatch(categoriesLoaded({ items, version: store.getState().categories.version }));
  }
  const utils = render(
    <Provider store={store}>
      <CategoryList onChosen={onChosen} />
    </Provider>
  );
  return { ...utils, store, dispatch: (action) => act(() => void store.dispatch(action)) };
}

const row = (name) => screen.getByRole("button", { name: new RegExp(`^${name}\\s*\\d+$`) });
const rows = () => within(screen.getByRole("region", { name: "CATEGORIES" })).getAllByRole("button");
const labels = () => rows().map((button) => button.textContent.replace(/\d+$/, ""));

describe("the category list", () => {
  test("draws nothing until the categories have been read", () => {
    const { container } = renderList({ items: null });
    expect(container).toBeEmptyDOMElement();
  });

  test("lists all downloads first and then each category, in the order the daemon gave", () => {
    renderList();
    expect(labels()).toEqual(["All downloads", "Video", "Audio", "Documents", "Compressed", "Software", "General"]);
  });

  test("is a named region", () => {
    renderList();
    expect(screen.getByRole("region", { name: "CATEGORIES" })).toBeInTheDocument();
  });

  test("shows how many downloads there are, and how many are in each category", () => {
    renderList();
    expect(row("All downloads")).toHaveTextContent("5");
    expect(row("Video")).toHaveTextContent("1");
    expect(row("Audio")).toHaveTextContent("0");
    expect(row("Documents")).toHaveTextContent("1");
    expect(row("Compressed")).toHaveTextContent("1");
    expect(row("Software")).toHaveTextContent("1");
    expect(row("General")).toHaveTextContent("1");
  });

  test("the counts follow the downloads", () => {
    const { dispatch } = renderList();
    dispatch(received([
      ...daemonList().map(fromDaemon),
      fromDaemon(daemonDownload({ id: 6, filePath: "/d/f.mkv", url: "https://example.com/f.mkv" })),
      fromDaemon(daemonDownload({ id: 7, filePath: "/d/g.mp3", url: "https://example.com/g.mp3" })),
    ]));
    expect(row("All downloads")).toHaveTextContent("7");
    expect(row("Video")).toHaveTextContent("2");
    expect(row("Audio")).toHaveTextContent("1");
  });

  test("says which one is chosen: all downloads at first", () => {
    renderList();
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("All downloads");
    expect(screen.getAllByRole("button", { pressed: false })).toHaveLength(6);
  });

  test("choosing a category chooses it, and only it", async () => {
    const { store } = renderList();
    await userEvent.setup().click(row("Compressed"));
    expect(selectChosenId(store.getState())).toBe(4);
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("Compressed");
    expect(row("All downloads")).toHaveAttribute("aria-pressed", "false");
  });

  test("All downloads lets go of the choice", async () => {
    const { store } = renderList();
    const user = userEvent.setup();
    await user.click(row("Software"));
    await user.click(row("All downloads"));
    expect(selectChosenId(store.getState())).toBeNull();
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("All downloads");
  });

  test("shows a choice that was made somewhere else", () => {
    const { dispatch } = renderList();
    dispatch(categoryChosen(3));
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("Documents");
  });

  test("tells the app when the user chooses, whether a category or all downloads, and not before", async () => {
    const onChosen = jest.fn();
    renderList({ onChosen });
    expect(onChosen).not.toHaveBeenCalled();
    const user = userEvent.setup();
    await user.click(row("Video"));
    expect(onChosen).toHaveBeenCalledTimes(1);
    await user.click(row("All downloads"));
    expect(onChosen).toHaveBeenCalledTimes(2);
  });

  test("works without being told what to do after a choice", async () => {
    const { store } = renderList();
    await userEvent.setup().click(row("Audio"));
    expect(selectChosenId(store.getState())).toBe(2);
  });

  test("is reached with the keyboard", async () => {
    const { store } = renderList();
    const user = userEvent.setup();
    await user.tab();
    expect(row("All downloads")).toHaveFocus();
    await user.tab();
    expect(row("Video")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(selectChosenId(store.getState())).toBe(1);
    await user.tab();
    await user.keyboard(" ");
    expect(selectChosenId(store.getState())).toBe(2);
  });

  test("its buttons never submit a form they are placed in", () => {
    renderList();
    for (const button of rows()) expect(button).toHaveAttribute("type", "button");
  });

  test("a name too long for the sidebar is cut short by the style, and is whole in the title", () => {
    const long = "A name of forty characters, which is the most";
    renderList({ items: categories([daemonCategory({ id: 1, name: long, extensions: [".mp4"] })]) });
    const button = screen.getByRole("button", { name: new RegExp(`^${long}\\s*\\d+$`) });
    expect(button).toHaveAttribute("title", long);
  });

  test("shows a name as the text it is, never as markup", () => {
    const name = "<img src=x onerror=alert(1)>";
    renderList({ items: categories([daemonCategory({ id: 1, name, extensions: [".mp4"] })]) });
    expect(screen.getByRole("button", { name: new RegExp(`^${name.replace(/[()]/g, "\\$&")}\\s*\\d+$`) })).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  describe("when the categories could not be read", () => {
    test("and none was ever read, says so and has nothing to choose", () => {
      const { store } = renderList({ items: null });
      act(() => {
        store.dispatch(readStarted());
        store.dispatch(categoriesFailed({ message: "Cannot reach the daemon.", version: store.getState().categories.version }));
      });
      expect(screen.getByText("The categories could not be read.")).toBeInTheDocument();
      expect(screen.queryAllByRole("button")).toHaveLength(0);
    });

    test("with some that were read before, keeps them and says that they may be out of date", () => {
      const { store } = renderList();
      act(() => {
        store.dispatch(readStarted());
        store.dispatch(categoriesFailed({ message: "Cannot reach the daemon.", version: store.getState().categories.version }));
      });
      expect(labels()).toHaveLength(7);
      expect(screen.getByText(/may be out of date/)).toBeInTheDocument();
    });

    test("says nothing when all is well", () => {
      renderList();
      expect(screen.queryByText(/out of date/)).not.toBeInTheDocument();
      expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument();
    });

    test("the note goes when a read works again", () => {
      const { store } = renderList();
      act(() => {
        store.dispatch(readStarted());
        store.dispatch(categoriesFailed({ message: "x", version: store.getState().categories.version }));
      });
      expect(screen.getByText(/may be out of date/)).toBeInTheDocument();
      act(() => {
        store.dispatch(readStarted());
        store.dispatch(categoriesLoaded({ items: categories(), version: store.getState().categories.version }));
      });
      expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument();
    });
  });

  test("a chosen category that the next list no longer has is let go of, and all downloads is chosen again", () => {
    const { store } = renderList();
    act(() => void store.dispatch(categoryChosen(2)));
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("Audio");
    act(() => {
      store.dispatch(readStarted());
      store.dispatch(categoriesLoaded({ items: categories().filter((c) => c.id !== 2), version: store.getState().categories.version }));
    });
    expect(screen.queryByRole("button", { name: /^Audio/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent("All downloads");
  });
});
