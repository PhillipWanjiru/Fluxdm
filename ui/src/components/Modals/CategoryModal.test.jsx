import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import CategoryModal from "./CategoryModal";
import { categoriesLoaded, readStarted, selectCategories } from "../../store/categoriesSlice";
import { createCategory, getCategories, updateCategory } from "../../api/categories";
import { ApiError } from "../../api/errors";
import { categoryFromDaemon } from "../../model/categories";
import { daemonCategories } from "../../testing/fixtures";

jest.mock("../../api/categories");

const video = () => categoryFromDaemon(daemonCategories()[0]); /* Video, ~/Videos, .mp4 .mkv .webm */
const general = () => categoryFromDaemon(daemonCategories()[5]); /* General: no folder, no extensions */

/* A store that has read the six categories, and the dialog over it: for a new category, or the one it is given. */
function setup(category = null) {
  const store = makeStore();
  store.dispatch(readStarted());
  store.dispatch(categoriesLoaded({ items: daemonCategories().map(categoryFromDaemon), version: store.getState().categories.version }));
  const onClose = jest.fn();
  const user = userEvent.setup();
  render(
    <Provider store={store}>
      <CategoryModal category={category} onClose={onClose} />
    </Provider>
  );
  return { store, onClose, user };
}

const nameField = () => screen.getByLabelText("NAME");
const folderField = () => screen.getByLabelText("DEFAULT FOLDER");
const extensionsField = () => screen.getByLabelText("FILE EXTENSIONS");
const addButton = () => screen.getByRole("button", { name: "ADD CATEGORY" });
const saveButton = () => screen.getByRole("button", { name: "SAVE" });
const names = (store) => selectCategories(store.getState()).map((c) => c.name);

const fonts = { id: 7, name: "Fonts", folder: "~/Fonts", extensions: [".ttf", ".otf"] };

beforeEach(() => {
  [createCategory, updateCategory, getCategories].forEach((mock) => mock.mockReset());
  getCategories.mockResolvedValue(daemonCategories().map(categoryFromDaemon)); /* what a refusal reads again */
});
afterEach(() => {
  delete window.fluxdm; /* the desktop shell's dialog, where a test gives the page one */
});

describe("the new-category dialog", () => {
  test("is a modal dialog with a name, and starts with nothing in the fields and the focus in the name", () => {
    setup();
    expect(screen.getByRole("dialog", { name: "NEW CATEGORY" })).toHaveAttribute("aria-modal", "true");
    expect(nameField()).toHaveValue("");
    expect(folderField()).toHaveValue("");
    expect(extensionsField()).toHaveValue("");
    expect(nameField()).toHaveFocus();
  });

  test("explains the folder and the extensions beside their fields", () => {
    setup();
    expect(folderField()).toHaveAccessibleDescription(/offered this folder.*default folder from Settings/);
    expect(extensionsField()).toHaveAccessibleDescription(/longest one that fits wins.*fits no other/);
  });

  test("makes the category with what was typed, shows it at once in the list, and closes", async () => {
    createCategory.mockResolvedValue(fonts);
    const { store, onClose, user } = setup();
    await user.type(nameField(), "Fonts");
    await user.type(folderField(), "~/Fonts");
    await user.type(extensionsField(), "ttf, .OTF");
    await user.click(addButton());

    expect(createCategory).toHaveBeenCalledTimes(1);
    expect(createCategory).toHaveBeenCalledWith({ name: "Fonts", folder: "~/Fonts", extensions: "ttf, .OTF" });
    expect(names(store)).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General", "Fonts"]);
    expect(selectCategories(store.getState())[6]).toEqual(fonts); /* as the daemon keeps it, not as it was typed */
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Enter in the name makes it too", async () => {
    createCategory.mockResolvedValue(fonts);
    const { user } = setup();
    await user.type(nameField(), "Fonts{Enter}");
    expect(createCategory).toHaveBeenCalledWith({ name: "Fonts", folder: "", extensions: "" });
  });

  test("Enter in the extensions makes a new line in them, which separates them as a space does", async () => {
    createCategory.mockResolvedValue(fonts);
    const { user } = setup();
    await user.type(nameField(), "Fonts");
    await user.type(extensionsField(), ".ttf{Enter}.otf");
    expect(createCategory).not.toHaveBeenCalled();
    expect(extensionsField()).toHaveValue(".ttf\n.otf");
    await user.click(addButton());
    expect(createCategory).toHaveBeenCalledWith({ name: "Fonts", folder: "", extensions: ".ttf\n.otf" });
  });

  test("says nothing is wrong until it has been tried, and then asks for a name", async () => {
    const { user, onClose } = setup();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(nameField()).toHaveAttribute("aria-invalid", "false");

    await user.click(addButton());
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a name for the category.");
    expect(nameField()).toHaveAttribute("aria-invalid", "true");
    expect(folderField()).toHaveAttribute("aria-invalid", "false");
    expect(extensionsField()).toHaveAttribute("aria-invalid", "false");
    expect(createCategory).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("goes on saying what is wrong as it is typed, and stops when it is right", async () => {
    const { user } = setup();
    await user.click(addButton());
    await user.type(nameField(), "Fonts");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(nameField()).toHaveAttribute("aria-invalid", "false");

    await user.type(folderField(), "Fonts");
    expect(screen.getByRole("alert")).toHaveTextContent("The folder must be an absolute path: start with / or ~/.");
    expect(folderField()).toHaveAttribute("aria-invalid", "true");
    expect(nameField()).toHaveAttribute("aria-invalid", "false");

    await user.clear(folderField());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("points at the field that is wrong, for each of the three", async () => {
    const { user } = setup();
    await user.type(nameField(), "Fonts");
    await user.type(extensionsField(), ".ttf a$b");
    await user.click(addButton());
    expect(screen.getByRole("alert")).toHaveTextContent("The extension “a$b” is not valid: use letters, digits and - _ +, with single dots between them.");
    expect(extensionsField()).toHaveAttribute("aria-invalid", "true");
    expect(nameField()).toHaveAttribute("aria-invalid", "false");

    await user.type(folderField(), "/");
    expect(screen.getByRole("alert")).toHaveTextContent("The folder cannot be the root of the disk."); /* the folder is looked at first */
    expect(folderField()).toHaveAttribute("aria-invalid", "true");
    expect(extensionsField()).toHaveAttribute("aria-invalid", "false");
  });

  test("does not ask the daemon for what it would refuse, whatever way it is sent", async () => {
    const { user } = setup();
    await user.type(nameField(), "a\u00a0b");
    await user.click(addButton());
    await user.keyboard("{Enter}");
    expect(createCategory).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("The name cannot contain control or invisible characters");
  });

  test("keeps the dialog open and shows the daemon's own words when it refuses, and can be tried again", async () => {
    createCategory.mockRejectedValue(new ApiError('there is already a category named "Video"', { kind: "conflict", status: 409 }));
    const { store, user, onClose } = setup();
    await user.type(nameField(), "video");
    await user.click(addButton());

    expect(await screen.findByRole("alert")).toHaveTextContent('there is already a category named "Video"');
    expect(getCategories).toHaveBeenCalledTimes(1); /* the list is read again: it may not be what the daemon has */
    expect(onClose).not.toHaveBeenCalled();
    expect(addButton()).toBeEnabled();
    expect(nameField()).toHaveValue("video"); /* what was typed is still there */
    expect(names(store)).toHaveLength(6);

    createCategory.mockResolvedValue({ id: 7, name: "Clips", folder: null, extensions: [] });
    await user.type(nameField(), "s");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument(); /* the refusal was about what has been changed */
    await user.clear(nameField());
    await user.type(nameField(), "Clips");
    await user.click(addButton());
    expect(createCategory).toHaveBeenLastCalledWith({ name: "Clips", folder: "", extensions: "" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a refusal that has no words is still said", async () => {
    createCategory.mockRejectedValue(undefined);
    const { user } = setup();
    await user.type(nameField(), "Fonts");
    await user.click(addButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("The category was not saved.");
  });

  test("the refusal goes when what it was about is changed, in any of the fields", async () => {
    createCategory.mockRejectedValue(new ApiError("the extension .ttf is already in the category \"Documents\"", { kind: "conflict", status: 409 }));
    const { user } = setup();
    await user.type(nameField(), "Fonts");
    await user.type(extensionsField(), ".ttf");
    await user.click(addButton());
    await screen.findByRole("alert");

    await user.type(folderField(), "~");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("cannot be made twice while the daemon is answering, and neither Close, Cancel nor Escape ends it then", async () => {
    let finish;
    createCategory.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user, onClose } = setup();
    await user.type(nameField(), "Fonts");
    await user.click(addButton());

    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "CANCEL" })).toBeDisabled();
    await user.keyboard("{Enter}");
    await user.keyboard("{Escape}");
    expect(createCategory).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => finish(fonts));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("ignores a form that is sent again while the daemon is answering, by a way round the disabled button", async () => {
    let finish;
    createCategory.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user, onClose } = setup();
    await user.type(nameField(), "Fonts");
    await user.click(addButton());
    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();

    fireEvent.submit(nameField()); /* what a script, or a browser that does not honour a disabled button, would do */
    expect(createCategory).toHaveBeenCalledTimes(1);

    await act(async () => finish(fonts));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("takes the old refusal away while the same form is sent again", async () => {
    let finish;
    createCategory.mockRejectedValueOnce(new ApiError('there is already a category named "Video"', { kind: "conflict", status: 409 }));
    createCategory.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { user } = setup();
    await user.type(nameField(), "video");
    await user.click(addButton());
    expect(await screen.findByRole("alert")).toHaveTextContent('there is already a category named "Video"');

    await user.click(addButton()); /* the same again: nothing was changed, so the refusal was not taken away by that */
    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => finish(fonts));
  });

  test("does not let the browser send the form itself", () => {
    setup();
    expect(fireEvent.submit(nameField())).toBe(false); /* false: the event was cancelled, so the page is not left */
  });

  test("goes back to Close and Escape once the daemon has refused", async () => {
    createCategory.mockRejectedValue(new ApiError("name is required", { kind: "bad_request", status: 400 }));
    const { user, onClose } = setup();
    await user.type(nameField(), "Fonts");
    await user.click(addButton());
    await screen.findByRole("alert");
    expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Cancel and Close end it without asking the daemon anything", async () => {
    const { user, onClose } = setup();
    await user.type(nameField(), "Fonts");
    await user.click(screen.getByRole("button", { name: "CANCEL" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(createCategory).not.toHaveBeenCalled();
  });

  test("keeps the focus inside the dialog", async () => {
    const { user } = setup();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(addButton()).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });
});

describe("the edit-category dialog", () => {
  test("is named for what it does, and starts with what the category has", () => {
    setup(video());
    expect(screen.getByRole("dialog", { name: "EDIT CATEGORY" })).toBeInTheDocument();
    expect(nameField()).toHaveValue("Video");
    expect(folderField()).toHaveValue("~/Videos");
    expect(extensionsField()).toHaveValue(".mp4 .mkv .webm");
    expect(saveButton()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "ADD CATEGORY" })).not.toBeInTheDocument();
  });

  test("starts with nothing in the folder and the extensions of a category that has none", () => {
    setup(general());
    expect(nameField()).toHaveValue("General");
    expect(folderField()).toHaveValue("");
    expect(extensionsField()).toHaveValue("");
  });

  test("changes that category with what was typed, shows the change at once, and closes", async () => {
    const renamed = { id: 1, name: "Films", folder: "~/Films", extensions: [".mp4", ".mkv", ".webm"] };
    updateCategory.mockResolvedValue(renamed);
    const { store, user, onClose } = setup(video());
    await user.clear(nameField());
    await user.type(nameField(), "Films");
    await user.clear(folderField());
    await user.type(folderField(), "~/Films");
    await user.click(saveButton());

    expect(updateCategory).toHaveBeenCalledTimes(1);
    expect(updateCategory).toHaveBeenCalledWith(1, { name: "Films", folder: "~/Films", extensions: ".mp4 .mkv .webm" });
    expect(createCategory).not.toHaveBeenCalled();
    expect(names(store)).toEqual(["Films", "Audio", "Documents", "Compressed", "Software", "General"]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("sends a folder that was emptied as none, so that the category goes back to the default folder", async () => {
    updateCategory.mockResolvedValue({ id: 1, name: "Video", folder: null, extensions: [".mp4"] });
    const { user } = setup(video());
    await user.clear(folderField());
    await user.click(saveButton());
    expect(updateCategory).toHaveBeenCalledWith(1, expect.objectContaining({ folder: "" }));
  });

  test("shows the daemon's own words when it refuses, and leaves the category as it was", async () => {
    updateCategory.mockRejectedValue(new ApiError("no category with id 1", { kind: "not_found", status: 404 }));
    const { store, user, onClose } = setup(video());
    await user.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("no category with id 1");
    expect(getCategories).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(selectCategories(store.getState())[0].name).toBe("Video");
  });

  test("is checked as the new-category dialog is", async () => {
    const { user } = setup(video());
    await user.clear(nameField());
    await user.click(saveButton());
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a name for the category.");
    expect(updateCategory).not.toHaveBeenCalled();
  });
});

describe("choosing the default folder in the system's dialog", () => {
  const withDialog = (answer) => {
    const pick = jest.fn(() => Promise.resolve(answer));
    window.fluxdm = { pickFolder: pick };
    return pick;
  };
  const browse = () => screen.getByRole("button", { name: "Browse for the default folder" });

  test("is not offered in a plain browser", () => {
    setup();
    expect(screen.queryByRole("button", { name: /browse/i })).not.toBeInTheDocument();
  });

  test("puts the folder that was chosen in the field, and it is what the category is saved with", async () => {
    const pick = withDialog("/srv/fonts");
    createCategory.mockResolvedValue({ ...fonts, folder: "/srv/fonts" });
    const { user } = setup();
    await user.type(nameField(), "Fonts");
    await user.click(browse());
    expect(pick).toHaveBeenCalledWith(undefined); /* nothing typed yet: the dialog opens in the home folder */
    expect(folderField()).toHaveValue("/srv/fonts");

    await user.click(addButton());
    expect(createCategory).toHaveBeenCalledWith({ name: "Fonts", folder: "/srv/fonts", extensions: "" });
  });

  test("opens at the folder the category has, and leaves it when the dialog is given up", async () => {
    const pick = withDialog("");
    const { user } = setup(video());
    await user.click(browse());
    expect(pick).toHaveBeenCalledWith("~/Videos");
    expect(folderField()).toHaveValue("~/Videos");
  });

  test("keeps what was typed in the other fields, and takes the refusal of an earlier try away", async () => {
    withDialog("/srv/fonts");
    createCategory.mockRejectedValueOnce(new ApiError("there is already a category named “Fonts”", { kind: "conflict", status: 409 }));
    const { user } = setup();
    await user.type(nameField(), "Fonts");
    await user.type(extensionsField(), ".ttf");
    await user.click(addButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("there is already a category named");

    await user.click(browse());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(nameField()).toHaveValue("Fonts");
    expect(extensionsField()).toHaveValue(".ttf");
    expect(folderField()).toHaveValue("/srv/fonts");
  });

  test("cannot be opened while the category is being saved", async () => {
    const pick = withDialog("/x");
    createCategory.mockReturnValue(new Promise(() => {}));
    const { user } = setup();
    await user.type(nameField(), "Fonts");
    await user.click(addButton());
    expect(browse()).toBeDisabled();
    await user.click(browse());
    expect(pick).not.toHaveBeenCalled();
  });
});
