import React from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import CategorySettings from "./CategorySettings";
import { categoriesLoaded, readStarted, selectCategories } from "../../store/categoriesSlice";
import { createCategory, deleteCategory, getCategories, updateCategory } from "../../api/categories";
import { ApiError } from "../../api/errors";
import { categoryFromDaemon } from "../../model/categories";
import { MAX_CATEGORIES } from "../../model/categoryEdit";
import { daemonCategories } from "../../testing/fixtures";

jest.mock("../../api/categories");

const six = () => daemonCategories().map(categoryFromDaemon);
const withoutGeneral = () => six().filter((c) => c.name !== "General");
const many = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `Category ${i + 1}`, folder: null, extensions: i === 0 ? [] : [`.e${i}`] }));

/* The tab, over a store; the daemon has `items` (what the tab reads when it opens), and `known` is what the store had before. */
function setup({ items = six(), known = null } = {}) {
  getCategories.mockResolvedValue(items);
  const store = makeStore();
  if (known) {
    store.dispatch(readStarted());
    store.dispatch(categoriesLoaded({ items: known, version: store.getState().categories.version }));
  }
  const user = userEvent.setup();
  const utils = render(
    <Provider store={store}>
      <CategorySettings />
    </Provider>
  );
  return { store, user, ...utils };
}

const list = () => screen.getByRole("list", { name: "Categories" });
const rows = () => within(list()).getAllByRole("listitem");
const rowNames = () => rows().map((row) => within(row).getAllByText(/./)[0].textContent);
const addButton = () => screen.getByRole("button", { name: "ADD CATEGORY" });
const loaded = () => screen.findByRole("list", { name: "Categories" });
const deleteButton = (name) => screen.getByRole("button", { name: `Delete ${name}` });
const editButton = (name) => screen.getByRole("button", { name: `Edit ${name}` });

beforeEach(() => {
  [createCategory, updateCategory, deleteCategory, getCategories].forEach((mock) => mock.mockReset());
});

describe("the categories tab: reading", () => {
  test("reads the categories when it opens, and says so until they are there", async () => {
    let answer;
    getCategories.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const store = makeStore();
    render(<Provider store={store}><CategorySettings /></Provider>);

    expect(screen.getByRole("status")).toHaveTextContent("Reading the categories…");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(); /* nothing has failed yet */
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ADD CATEGORY" })).not.toBeInTheDocument();
    expect(getCategories).toHaveBeenCalledTimes(1);

    await act(async () => answer(six()));
    expect(rows()).toHaveLength(6);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  test("reads them again each time it is opened, so that it shows what the daemon has", async () => {
    const first = setup();
    await loaded();
    first.unmount();
    getCategories.mockResolvedValue(six().slice(0, 2));
    render(<Provider store={first.store}><CategorySettings /></Provider>);
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(getCategories).toHaveBeenCalledTimes(2);
  });

  test("shows what is known at once while it reads again", async () => {
    getCategories.mockReturnValue(new Promise(() => {})); /* never answers */
    const store = makeStore();
    store.dispatch(readStarted());
    store.dispatch(categoriesLoaded({ items: six(), version: store.getState().categories.version }));
    render(<Provider store={store}><CategorySettings /></Provider>);
    expect(rows()).toHaveLength(6);
    expect(screen.queryByText("Reading the categories…")).not.toBeInTheDocument();
  });

  test("says why they could not be read, offers to try again, and shows them when that works", async () => {
    getCategories.mockRejectedValueOnce(new ApiError("Cannot reach the FluxDM daemon.", { kind: "unreachable" }));
    getCategories.mockResolvedValueOnce(six());
    const store = makeStore();
    const user = userEvent.setup();
    render(<Provider store={store}><CategorySettings /></Provider>);

    expect(await screen.findByRole("alert")).toHaveTextContent("The categories could not be read: Cannot reach the FluxDM daemon.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ADD CATEGORY" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await loaded()).toBeInTheDocument();
    expect(getCategories).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("keeps what it knew, and says that it may be out of date, when a later read fails", async () => {
    getCategories.mockRejectedValue(new ApiError("The daemon did not answer in time.", { kind: "timeout" }));
    const store = makeStore();
    store.dispatch(readStarted());
    store.dispatch(categoriesLoaded({ items: six(), version: store.getState().categories.version }));
    render(<Provider store={store}><CategorySettings /></Provider>);

    expect(await screen.findByRole("status")).toHaveTextContent("These may be out of date: the daemon could not be asked (The daemon did not answer in time.).");
    expect(rows()).toHaveLength(6);
    expect(addButton()).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("the categories tab: what it shows", () => {
  test("says how a download comes to be in a category", async () => {
    setup();
    await loaded();
    expect(screen.getByText(/A download is in the category its file name fits: the longest extension that ends the name counts\./)).toBeInTheDocument();
  });

  test("lists the categories in the order the daemon gave them, each with its name", async () => {
    setup();
    await loaded();
    expect(rowNames()).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General"]);
  });

  test("shows the folder and the extensions of each", async () => {
    setup();
    await loaded();
    const video = screen.getByTestId("category-1");
    expect(video).toHaveTextContent("Folder: ~/Videos");
    expect(video).toHaveTextContent(".mp4 .mkv .webm");
  });

  test("says that a category with no folder is offered the default one, and that one with no extensions takes the rest", async () => {
    setup();
    await loaded();
    const general = screen.getByTestId("category-6");
    expect(general).toHaveTextContent("Folder: the default folder (see Storage)");
    expect(general).toHaveTextContent("Takes the files that fit no other category.");
    expect(screen.getByTestId("category-1")).not.toHaveTextContent("Takes the files that fit no other category.");
  });

  test("names the buttons of each row after its category", async () => {
    setup();
    await loaded();
    for (const name of ["Video", "Audio", "Documents", "Compressed", "Software", "General"]) {
      expect(editButton(name)).toBeInTheDocument();
      expect(deleteButton(name)).toBeInTheDocument();
    }
  });

  test("follows the list in the store: a change made elsewhere is seen", async () => {
    const { store } = setup();
    await loaded();
    await act(async () => {
      store.dispatch(readStarted());
      store.dispatch(categoriesLoaded({ items: six().slice(0, 3), version: store.getState().categories.version }));
    });
    expect(rowNames()).toEqual(["Video", "Audio", "Documents"]);
  });

  test("says there are none when there are none, and still lets one be made", async () => {
    setup({ items: [] });
    expect(await screen.findByText("There are no categories.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.queryByText(/at least one category/)).not.toBeInTheDocument();
    expect(addButton()).toBeEnabled();
  });
});

describe("the categories tab: making one", () => {
  test("opens the dialog, and the category that is made is in the list at once", async () => {
    createCategory.mockResolvedValue({ id: 7, name: "Fonts", folder: null, extensions: [".ttf"] });
    const { user, store } = setup();
    await loaded();
    await user.click(addButton());
    expect(screen.getByRole("dialog", { name: "NEW CATEGORY" })).toBeInTheDocument();

    await user.type(screen.getByLabelText("NAME"), "Fonts");
    await user.type(screen.getByLabelText("FILE EXTENSIONS"), ".ttf");
    await user.click(screen.getByRole("button", { name: "ADD CATEGORY" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General", "Fonts"]);
    expect(selectCategories(store.getState())).toHaveLength(7);
    expect(createCategory).toHaveBeenCalledWith({ name: "Fonts", folder: "", extensions: ".ttf" });
  });

  test("leaves the list as it was when the dialog is cancelled", async () => {
    const { user } = setup();
    await loaded();
    await user.click(addButton());
    await user.click(screen.getByRole("button", { name: "CANCEL" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(rows()).toHaveLength(6);
    expect(createCategory).not.toHaveBeenCalled();
  });

  test("is not offered when there are as many as there can be, and says why", async () => {
    setup({ items: many(MAX_CATEGORIES) });
    await loaded();
    expect(addButton()).toBeDisabled();
    expect(screen.getByText("There are already 64 categories; delete one to add another.")).toBeInTheDocument();
  });

  test("is offered when there is room for one more", async () => {
    setup({ items: many(MAX_CATEGORIES - 1) });
    await loaded();
    expect(addButton()).toBeEnabled();
    expect(screen.queryByText(/There are already/)).not.toBeInTheDocument();
  });
});

describe("the categories tab: changing one", () => {
  test("opens the dialog with what the category has, and the change is in the list at once", async () => {
    updateCategory.mockResolvedValue({ id: 2, name: "Music", folder: "~/Music", extensions: [".mp3"] });
    const { user } = setup();
    await loaded();
    await user.click(editButton("Audio"));
    expect(screen.getByRole("dialog", { name: "EDIT CATEGORY" })).toBeInTheDocument();
    expect(screen.getByLabelText("NAME")).toHaveValue("Audio");
    expect(screen.getByLabelText("DEFAULT FOLDER")).toHaveValue("~/Music");

    await user.clear(screen.getByLabelText("NAME"));
    await user.type(screen.getByLabelText("NAME"), "Music");
    await user.click(screen.getByRole("button", { name: "SAVE" }));

    expect(updateCategory).toHaveBeenCalledWith(2, expect.objectContaining({ name: "Music" }));
    expect(rowNames()).toEqual(["Video", "Music", "Documents", "Compressed", "Software", "General"]);
    expect(screen.getByTestId("category-2")).toHaveTextContent(".mp3");
  });

  test("changes the category that was asked for, and no other", async () => {
    updateCategory.mockResolvedValue({ id: 5, name: "Programs", folder: null, extensions: [".deb"] });
    const { user } = setup();
    await loaded();
    await user.click(editButton("Software"));
    await user.click(screen.getByRole("button", { name: "SAVE" }));
    expect(updateCategory).toHaveBeenCalledTimes(1);
    expect(updateCategory.mock.calls[0][0]).toBe(5);
  });
});

describe("the categories tab: deleting one", () => {
  test("asks first, and says where the downloads of the category will be listed afterwards", async () => {
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));

    const ask = screen.getByRole("alertdialog", { name: "Delete this category?" });
    expect(ask).toHaveTextContent("Audio will be deleted. No download and no file is touched.");
    expect(ask).toHaveTextContent("The downloads that are in it are listed under “General” from then on.");
    expect(screen.queryByLabelText("NAME")).not.toBeInTheDocument(); /* the editor is not open as well */
    expect(deleteCategory).not.toHaveBeenCalled();
  });

  test("leaves everything as it is when the answer is Cancel, or Escape", async () => {
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await user.click(deleteButton("Audio"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(deleteCategory).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(6);
  });

  test("deletes it when the answer is Delete, and the list loses it at once", async () => {
    deleteCategory.mockResolvedValue(undefined);
    const { user, store } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(deleteCategory).toHaveBeenCalledTimes(1);
    expect(deleteCategory).toHaveBeenCalledWith(2);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(rowNames()).toEqual(["Video", "Documents", "Compressed", "Software", "General"]);
    expect(selectCategories(store.getState())).toHaveLength(5);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("says the downloads will be in no category when no category is left to take the rest", async () => {
    const { user } = setup({ items: withoutGeneral() });
    await loaded();
    await user.click(deleteButton("Audio"));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("The downloads that are in it are then in no category; All downloads still lists them.");
  });

  test("says so too for the category that takes the rest, which has no other to hand them to", async () => {
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("General"));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("General will be deleted.");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("then in no category");
  });

  test("shows the daemon's own words when it refuses, and the category stays", async () => {
    deleteCategory.mockRejectedValue(new ApiError("the database is busy", { kind: "unavailable", status: 503 }));
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("the database is busy");
    expect(rows()).toHaveLength(6);
    expect(getCategories).toHaveBeenCalledTimes(2); /* read again, since what the daemon has is not known */
  });

  test("a refusal that has no words is still said", async () => {
    deleteCategory.mockRejectedValue(undefined);
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The category was not deleted.");
  });

  test("the refusal goes when something else is begun", async () => {
    deleteCategory.mockRejectedValue(new ApiError("the database is busy", { kind: "unavailable", status: 503 }));
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("alert");

    await user.click(editButton("Audio"));
    await user.click(screen.getByRole("button", { name: "CANCEL" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("the refusal goes when the next delete is asked for", async () => {
    deleteCategory.mockRejectedValueOnce(new ApiError("the database is busy", { kind: "unavailable", status: 503 }));
    deleteCategory.mockResolvedValueOnce(undefined);
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("alert");

    await user.click(deleteButton("Audio"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(rowNames()).not.toContain("Audio");
  });

  test("a category that the daemon no longer has is gone, as asked, and that is not a failure", async () => {
    deleteCategory.mockRejectedValue(new ApiError("no category with id 2", { kind: "not_found", status: 404 }));
    const { user } = setup();
    await loaded();
    await user.click(deleteButton("Audio"));
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(rowNames()).not.toContain("Audio"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("is not offered for the last category, which cannot be deleted, and says why; it can still be changed", async () => {
    setup({ items: [six()[5]] });
    await loaded();
    expect(deleteButton("General")).toBeDisabled();
    expect(editButton("General")).toBeEnabled();
    expect(screen.getByText("There has to be at least one category, so this one cannot be deleted.")).toBeInTheDocument();
  });

  test("is offered for each of two", async () => {
    setup({ items: six().slice(0, 2) });
    await loaded();
    expect(deleteButton("Video")).toBeEnabled();
    expect(deleteButton("Audio")).toBeEnabled();
    expect(screen.queryByText(/at least one category/)).not.toBeInTheDocument();
  });
});
