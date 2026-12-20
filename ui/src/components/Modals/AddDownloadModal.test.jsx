import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import { initialSettings } from "../../store/settingsSlice";
import { categoriesLoaded, readStarted } from "../../store/categoriesSlice";
import { selectAllDownloads } from "../../store/downloadsSlice";
import AddDownloadModal from "./AddDownloadModal";
import { start } from "../../api/downloads";
import { ApiError } from "../../api/errors";
import { categoryFromDaemon } from "../../model/categories";
import { fromDaemon } from "../../model/downloads";
import { SEGMENT_CHOICES } from "../../model/destination";
import { daemonCategories, daemonCategory, daemonDownload } from "../../testing/fixtures";

jest.mock("../../api/downloads");

/* The store has been told what the daemon answered to GET /api/categories. */
const load = (store, raw) => {
  store.dispatch(readStarted());
  store.dispatch(categoriesLoaded({ items: raw.map(categoryFromDaemon), version: store.getState().categories.version }));
};

/* categories: what the daemon has told the app (the default is that it has not been asked yet). */
function setup(settings = {}, { categories = null } = {}) {
  const store = makeStore({ settings: { ...initialSettings, ...settings } });
  if (categories) load(store, categories);
  const onClose = jest.fn();
  const user = userEvent.setup();
  render(
    <Provider store={store}>
      <AddDownloadModal onClose={onClose} />
    </Provider>
  );
  return { store, onClose, user };
}

const url = () => screen.getByLabelText("URL");
const dir = () => screen.getByLabelText("SAVE TO FOLDER");
const name = () => screen.getByLabelText("FILE NAME");
const whose = () => screen.queryByText(/^Folder of the category/);
const rename = async (user, file) => {
  await user.clear(name());
  await user.type(name(), file);
};
const startButton = () => screen.getByRole("button", { name: /start download/i });

beforeEach(() => {
  start.mockReset();
});
afterEach(() => {
  delete window.fluxdm; /* the desktop shell's dialog, where a test gives the page one */
});

describe("the new-download dialog", () => {
  test("offers the default folder and segment count from the settings", () => {
    setup({ downloadDir: "/data/dl", defaultSegments: 16 });
    expect(dir()).toHaveValue("/data/dl");
    expect(screen.getByRole("button", { name: "16×" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "8×" })).toHaveAttribute("aria-pressed", "false");
  });

  test("offers every segment count in a group that a screen reader names", () => {
    setup();
    const group = screen.getByRole("group", { name: "Segments" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual(SEGMENT_CHOICES.map((n) => `${n}×`));
  });

  test("suggests a file name from the address until the user names the file", async () => {
    const { user } = setup();
    await user.type(url(), "https://example.com/pub/ubuntu-24.04.iso");
    expect(name()).toHaveValue("ubuntu-24.04.iso");
    expect(screen.getByText("→ ~/Downloads/ubuntu-24.04.iso")).toBeInTheDocument();

    await user.clear(name());
    await user.type(name(), "mine.iso");
    await user.type(url(), "?mirror=2");
    expect(name()).toHaveValue("mine.iso"); // the address no longer overwrites it
  });

  test("starts the download at the chosen path, shows it at once, and closes", async () => {
    start.mockResolvedValue(fromDaemon(daemonDownload({ id: 12, status: 0, filePath: "/home/u/Downloads/ubuntu-24.04.iso" })));
    const { store, onClose, user } = setup();
    await user.type(url(), "https://example.com/ubuntu-24.04.iso");
    await user.click(screen.getByRole("button", { name: "4×" }));
    await user.click(startButton());

    expect(start).toHaveBeenCalledWith({ url: "https://example.com/ubuntu-24.04.iso", filePath: "~/Downloads/ubuntu-24.04.iso", segments: 4 });
    expect(selectAllDownloads(store.getState()).map((d) => d.id)).toEqual([12]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Enter in a field starts it too, and surrounding spaces do not matter", async () => {
    start.mockResolvedValue(fromDaemon(daemonDownload({ id: 1 })));
    const { user } = setup();
    await user.type(url(), "  https://example.com/a.zip  {Enter}");
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com/a.zip", filePath: "~/Downloads/a.zip" }));
  });

  test("says what is wrong instead of sending a request the daemon would refuse", async () => {
    const { user, onClose } = setup();
    await user.click(startButton());
    expect(screen.getByRole("alert")).toHaveTextContent("Enter the address to download.");

    await user.type(url(), "ftp://example.com/a.zip");
    expect(screen.getByRole("alert")).toHaveTextContent("http:// or https://");
    expect(url()).toHaveAttribute("aria-invalid", "true");

    await user.clear(url());
    await user.type(url(), "https://example.com/");
    expect(screen.getByRole("alert")).toHaveTextContent("Name the file.");
    expect(name()).toHaveAttribute("aria-invalid", "true");

    expect(start).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("keeps the dialog open and shows the daemon's refusal", async () => {
    start.mockRejectedValue(new ApiError("another download is already using /home/u/Downloads/a.zip", { kind: "conflict", status: 409 }));
    const { user, onClose } = setup();
    await user.type(url(), "https://example.com/a.zip");
    await user.click(startButton());

    expect(await screen.findByRole("alert")).toHaveTextContent("another download is already using /home/u/Downloads/a.zip");
    expect(onClose).not.toHaveBeenCalled();
    expect(startButton()).toBeEnabled(); // it can be tried again with another name

    start.mockResolvedValue(fromDaemon(daemonDownload({ id: 2 })));
    await user.clear(name());
    await user.type(name(), "b.zip");
    await user.click(startButton());
    expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ filePath: "~/Downloads/b.zip" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("cannot be started twice while the daemon is answering", async () => {
    let finish;
    start.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user } = setup();
    await user.type(url(), "https://example.com/a.zip");
    await user.click(startButton());
    expect(screen.getByRole("button", { name: /starting/i })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(start).toHaveBeenCalledTimes(1);
    finish(fromDaemon(daemonDownload({ id: 3 })));
  });

  test("ignores a form that is sent again while the daemon is answering, by a way round the disabled button", async () => {
    let finish;
    start.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user, onClose } = setup();
    await user.type(url(), "https://example.com/a.zip");
    await user.click(startButton());
    expect(screen.getByRole("button", { name: /starting/i })).toBeDisabled();

    fireEvent.submit(url()); /* what a script, or a browser that does not honour a disabled button, would do */
    expect(start).toHaveBeenCalledTimes(1);

    await act(async () => finish(fromDaemon(daemonDownload({ id: 4 }))));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("takes the old refusal away while the same form is sent again", async () => {
    let finish;
    start.mockRejectedValueOnce(new ApiError("another download is already using /home/u/Downloads/a.zip", { kind: "conflict", status: 409 }));
    start.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const { user } = setup();
    await user.type(url(), "https://example.com/a.zip");
    await user.click(startButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("another download is already using /home/u/Downloads/a.zip");

    await user.click(startButton()); /* nothing was changed, so nothing but the new request takes the refusal away */
    expect(screen.getByRole("button", { name: /starting/i })).toBeDisabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    await act(async () => finish(fromDaemon(daemonDownload({ id: 5 }))));
  });

  test("does not let the browser send the form itself", () => {
    setup();
    expect(fireEvent.submit(url())).toBe(false); /* false: the event was cancelled, so the page is not left */
  });

  test("Escape and Cancel close it", async () => {
    const first = setup();
    await first.user.keyboard("{Escape}");
    expect(first.onClose).toHaveBeenCalledTimes(1);
    await first.user.click(screen.getByRole("button", { name: "CANCEL" }));
    expect(first.onClose).toHaveBeenCalledTimes(2);
  });

  test("starts with the focus in the address field, and keeps it inside the dialog", async () => {
    const { user } = setup();
    expect(url()).toHaveFocus();

    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(startButton()).toHaveFocus(); /* round to the last control */
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus(); /* and round to the first */
  });

  test("is a modal dialog with a name", () => {
    setup();
    expect(screen.getByRole("dialog", { name: "NEW DOWNLOAD" })).toHaveAttribute("aria-modal", "true");
  });

  test("neither Close nor Escape ends it while the daemon is answering, and the answer is seen", async () => {
    let finish;
    start.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { user, onClose } = setup();
    await user.type(url(), "https://example.com/a.zip");
    await user.click(startButton());

    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "CANCEL" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => finish(fromDaemon(daemonDownload({ id: 3 }))));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("goes back to Close and Escape once the daemon has refused", async () => {
    start.mockRejectedValue(new ApiError("another download is already using /home/u/Downloads/a.zip", { kind: "conflict", status: 409 }));
    const { user, onClose } = setup();
    await user.type(url(), "https://example.com/a.zip");
    await user.click(startButton());
    await screen.findByRole("alert");

    expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("the folder it offers", () => {
  const FILM = "https://example.com/pub/film.mp4";

  test("is the folder of the category the file name is in, and says whose it is", async () => {
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    expect(dir()).toHaveValue("~/Videos");
    expect(whose()).toHaveTextContent("Folder of the category “Video”");
    expect(whose()).toHaveAttribute("title", "Folder of the category “Video”"); /* in full, for when the line is cut short */
    expect(dir()).toHaveAccessibleDescription("Folder of the category “Video”");
    expect(screen.getByText("→ ~/Videos/film.mp4")).toBeInTheDocument();
  });

  test("follows the file name as it changes", async () => {
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    expect(dir()).toHaveValue("~/Videos");

    await rename(user, "song.MP3");
    expect(dir()).toHaveValue("~/Music");
    expect(whose()).toHaveTextContent("Folder of the category “Audio”");

    await rename(user, "paper.pdf");
    expect(dir()).toHaveValue("~/Documents");
    expect(screen.getByText("→ ~/Documents/paper.pdf")).toBeInTheDocument();
  });

  test("looks at the name without the spaces round it", async () => {
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), "https://example.com/pub/");
    await user.type(name(), "  film.mp4  ");
    expect(dir()).toHaveValue("~/Videos");
  });

  test("is the default folder from the settings when the category has no folder, and says nothing", async () => {
    const { user } = setup({ downloadDir: "/data/dl" }, { categories: daemonCategories() });
    await user.type(url(), "https://example.com/backup.zip");
    expect(dir()).toHaveValue("/data/dl");
    expect(whose()).not.toBeInTheDocument();
    expect(dir()).not.toHaveAttribute("aria-describedby");
  });

  test("goes back to the default folder when the name moves to a category that has none", async () => {
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    expect(dir()).toHaveValue("~/Videos");
    await rename(user, "film.zip");
    expect(dir()).toHaveValue("~/Downloads");
    expect(whose()).not.toBeInTheDocument();
  });

  test("is the default folder for a file that no category takes", async () => {
    const onlyVideo = [daemonCategory({ id: 1, name: "Video", savePath: "~/Videos", extensions: [".mp4"] })];
    const { user } = setup({}, { categories: onlyVideo });
    await user.type(url(), "https://example.com/readme.txt");
    expect(dir()).toHaveValue("~/Downloads");
    expect(whose()).not.toBeInTheDocument();
  });

  test("is the folder of the category that takes the rest for a file that fits no extension, once it has a name", async () => {
    const rest = [
      daemonCategory({ id: 1, name: "Video", savePath: "~/Videos", extensions: [".mp4"] }),
      daemonCategory({ id: 2, name: "Misc", savePath: "~/Misc", extensions: [] }),
    ];
    const { user } = setup({}, { categories: rest });
    expect(dir()).toHaveValue("~/Downloads"); /* nothing is named yet, so nothing is in Misc */
    await user.type(url(), "https://example.com/readme");
    expect(dir()).toHaveValue("~/Misc");
    expect(whose()).toHaveTextContent("Folder of the category “Misc”");
    await user.clear(name());
    expect(dir()).toHaveValue("~/Downloads");
    expect(whose()).not.toBeInTheDocument();
  });

  test("is the default folder until the daemon has been asked, and the categories are used when they arrive", async () => {
    const { store, user } = setup();
    await user.type(url(), FILM);
    expect(dir()).toHaveValue("~/Downloads");
    expect(whose()).not.toBeInTheDocument();

    act(() => load(store, daemonCategories()));
    expect(dir()).toHaveValue("~/Videos");
    expect(whose()).toHaveTextContent("Folder of the category “Video”");
  });

  test("uses a category the user changed while the dialog is open", async () => {
    const { store, user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    expect(dir()).toHaveValue("~/Videos");
    act(() => load(store, daemonCategories().map((c) => (c.name === "Video" ? { ...c, savePath: "~/Films" } : c))));
    expect(dir()).toHaveValue("~/Films");
  });

  test("is the user's own from the first key they press in the field", async () => {
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    await user.clear(dir());
    await user.type(dir(), "/data/mine");
    expect(whose()).not.toBeInTheDocument();
    expect(dir()).not.toHaveAttribute("aria-describedby");

    await rename(user, "song.mp3");
    expect(dir()).toHaveValue("/data/mine");
    expect(screen.getByText("→ /data/mine/song.mp3")).toBeInTheDocument();
  });

  test("is the user's own even when it is the one offered", async () => {
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    await user.type(dir(), "s"); /* ~/Videoss */
    await user.type(dir(), "{Backspace}");
    expect(dir()).toHaveValue("~/Videos");
    await rename(user, "song.mp3");
    expect(dir()).toHaveValue("~/Videos");
  });

  test("stays empty once the user has emptied it, and the dialog says a folder is needed", async () => {
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    await user.clear(dir());
    expect(dir()).toHaveValue("");

    await rename(user, "song.mp3");
    expect(dir()).toHaveValue("");
    await user.click(startButton());
    expect(screen.getByRole("alert")).toHaveTextContent("Choose a folder to save to.");
    expect(dir()).toHaveAttribute("aria-invalid", "true");
    expect(start).not.toHaveBeenCalled();
  });

  test("is where the download goes", async () => {
    start.mockResolvedValue(fromDaemon(daemonDownload({ id: 7 })));
    const { user, onClose } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    await user.click(screen.getByRole("button", { name: "4×" }));
    await user.click(startButton());

    expect(start).toHaveBeenCalledWith({ url: FILM, filePath: "~/Videos/film.mp4", segments: 4 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("is where the download goes when it was the user's choice, too", async () => {
    start.mockResolvedValue(fromDaemon(daemonDownload({ id: 8 })));
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    await user.clear(dir());
    await user.type(dir(), "/data/mine/");
    await user.click(startButton());
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ filePath: "/data/mine/film.mp4" }));
  });

  test("a folder that ends in a slash is joined as the default is", async () => {
    const slash = [daemonCategory({ id: 1, name: "Video", savePath: "~/Videos/", extensions: [".mp4"] })];
    const { user } = setup({}, { categories: slash });
    await user.type(url(), FILM);
    expect(dir()).toHaveValue("~/Videos/");
    expect(screen.getByText("→ ~/Videos/film.mp4")).toBeInTheDocument();
  });

  test("the daemon's refusal is shown beside the offered folder, and the folder is kept for another try", async () => {
    start.mockRejectedValue(new ApiError("another download is already using /home/u/Videos/film.mp4", { kind: "conflict", status: 409 }));
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    await user.click(startButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("another download is already using /home/u/Videos/film.mp4");
    expect(dir()).toHaveValue("~/Videos");
    expect(whose()).toBeInTheDocument();
  });
});

describe("choosing the folder in the system's dialog", () => {
  const FILM = "https://example.com/pub/film.mp4";
  const withDialog = (answer) => {
    const pick = jest.fn(() => Promise.resolve(answer));
    window.fluxdm = { pickFolder: pick };
    return pick;
  };
  const browse = () => screen.getByRole("button", { name: "Browse for the folder to save to" });

  test("is not offered in a plain browser, where the folder is typed", () => {
    setup();
    expect(screen.queryByRole("button", { name: /browse/i })).not.toBeInTheDocument();
  });

  test("opens at the folder that is offered, and the folder that was chosen is the one the download goes to", async () => {
    const pick = withDialog("/home/u/Movies");
    start.mockResolvedValue(fromDaemon(daemonDownload({ id: 20 })));
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    expect(dir()).toHaveValue("~/Videos");

    await user.click(browse());
    expect(pick).toHaveBeenCalledWith("~/Videos");
    expect(dir()).toHaveValue("/home/u/Movies");
    expect(screen.getByText("→ /home/u/Movies/film.mp4")).toBeInTheDocument();

    await user.click(startButton());
    expect(start).toHaveBeenCalledWith({ url: FILM, filePath: "/home/u/Movies/film.mp4", segments: 8 });
  });

  test("makes the folder the user's own, as typing in it does: the file name no longer changes it", async () => {
    withDialog("/home/u/Movies");
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    expect(whose()).toBeInTheDocument();
    await user.click(browse());
    expect(whose()).not.toBeInTheDocument();
    expect(dir()).not.toHaveAttribute("aria-describedby");

    await rename(user, "song.mp3");
    expect(dir()).toHaveValue("/home/u/Movies"); /* not ~/Music */
  });

  test("leaves the offered folder, and whose it is, when the dialog is given up", async () => {
    withDialog("");
    const { user } = setup({}, { categories: daemonCategories() });
    await user.type(url(), FILM);
    await user.click(browse());
    expect(dir()).toHaveValue("~/Videos");
    expect(whose()).toHaveTextContent("Folder of the category “Video”");
    await rename(user, "song.mp3");
    expect(dir()).toHaveValue("~/Music"); /* still following the name: nothing was chosen */
  });

  test("opens at the folder the user typed, spaces and all, and takes the home folder's place when it is empty", async () => {
    const pick = withDialog("");
    const { user } = setup();
    await user.clear(dir());
    await user.type(dir(), " /srv/data ");
    await user.click(browse());
    expect(pick).toHaveBeenLastCalledWith("/srv/data");

    await user.clear(dir());
    await user.click(browse());
    expect(pick).toHaveBeenLastCalledWith(undefined);
  });

  test("a folder that is chosen is checked like one that is typed", async () => {
    withDialog("/home/u/New\nline");
    const { user } = setup();
    await user.type(url(), FILM);
    await user.click(browse());
    await user.click(startButton());
    expect(screen.getByRole("alert")).toHaveTextContent("The folder cannot contain control characters.");
    expect(dir()).toHaveAttribute("aria-invalid", "true");
    expect(start).not.toHaveBeenCalled();
  });

  test("cannot be opened while the daemon is answering", async () => {
    const pick = withDialog("/x");
    start.mockReturnValue(new Promise(() => {}));
    const { user } = setup();
    await user.type(url(), FILM);
    await user.click(startButton());
    expect(browse()).toBeDisabled();
    await user.click(browse());
    expect(pick).not.toHaveBeenCalled();
  });

  test("keeps the focus trapped in the dialog, with the button between the folder and the file name", async () => {
    withDialog("");
    const { user } = setup();
    dir().focus();
    await user.tab();
    expect(browse()).toHaveFocus();
    await user.tab();
    expect(name()).toHaveFocus();
  });
});
