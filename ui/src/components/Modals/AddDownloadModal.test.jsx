import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import { initialSettings, update } from "../../store/settingsSlice";
import { categoriesLoaded, readStarted } from "../../store/categoriesSlice";
import { selectAllDownloads } from "../../store/downloadsSlice";
import AddDownloadModal from "./AddDownloadModal";
import ScheduleForm from "../Scheduler/ScheduleForm";
import { start } from "../../api/downloads";
import { createTask } from "../../api/scheduler";
import { ApiError } from "../../api/errors";
import { categoryFromDaemon } from "../../model/categories";
import { State, fromDaemon } from "../../model/downloads";
import { SEGMENT_CHOICES } from "../../model/destination";
import { browserZone, resolveLocal, wallClock } from "../../model/zones";
import { daemonCategories, daemonCategory, daemonDownload } from "../../testing/fixtures";

jest.mock("../../api/downloads");
jest.mock("../../api/scheduler");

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
  createTask.mockReset();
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

  test("says nothing is wrong until it has been tried: an empty form is not scolded for being empty", () => {
    setup();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(url()).toHaveAttribute("aria-invalid", "false");
    expect(dir()).toHaveAttribute("aria-invalid", "false");
    expect(name()).toHaveAttribute("aria-invalid", "false");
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

  test("what is wrong with the form now is said before what the daemon refused last", async () => {
    start.mockRejectedValueOnce(new ApiError("another download is already using /home/u/Downloads/a.zip", { kind: "conflict", status: 409 }));
    const { user } = setup();
    await user.type(url(), "https://example.com/a.zip");
    await user.click(startButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("another download is already using");

    await user.clear(name()); /* changing the name does not take the refusal away, so both are there to be said */
    expect(screen.getByRole("alert")).toHaveTextContent("Name the file.");
    expect(screen.getByRole("alert")).not.toHaveTextContent("another download is already using");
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

describe("when the download starts", () => {
  /* The clock stands at noon UTC on 5 November 2026. */
  const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);
  /* A time after NOW on the clocks of any zone, whichever this computer is set to: noon on the 8th is at latest at
   * midnight at the start of the 9th in UTC, and no clock is more than 14 hours ahead of it. */
  const LATER = "2026-11-08T12:00";
  /* A zone that is not this computer's, whichever computer this is. */
  const away = browserZone() === "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo";
  const at = (text, zone = browserZone()) => resolveLocal(text, zone).secs;
  const A = "https://example.com/a.zip";

  let clock;
  beforeEach(() => {
    clock = jest.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    clock.mockRestore();
  });

  /* What the daemon answers to a download added paused. */
  const added = (over) => fromDaemon(daemonDownload({ id: 12, status: 2, url: A, filePath: "~/Downloads/a.zip", speedBps: 0, ...over }));
  const way = (user, label) => user.click(screen.getByRole("button", { name: label }));
  const whenField = () => screen.getByLabelText("START AT");
  const zoneField = () => screen.getByLabelText("TIME ZONE");
  const repeatField = () => screen.getByLabelText("REPEAT");
  const typeWhen = (text) => fireEvent.change(whenField(), { target: { value: text } });
  const scheduleButton = () => screen.getByRole("button", { name: "ADD AND SCHEDULE" });
  const ways = () => screen.getByRole("group", { name: "When to start" });

  /* The dialog with the address typed and "At a set time" chosen, and the time if there is one. */
  async function later({ when = LATER, ...options } = {}) {
    const dialog = setup({}, options);
    await dialog.user.type(url(), A);
    await way(dialog.user, "At a set time");
    if (when) typeWhen(when);
    return dialog;
  }

  describe("now, paused, or at a set time", () => {
    test("is now unless it is asked otherwise, and there is nothing more to fill in for that", () => {
      setup();
      expect(within(ways()).getAllByRole("button").map((button) => button.textContent)).toEqual(["Now", "Paused", "At a set time"]);
      expect(screen.getByRole("button", { name: "Now" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("button", { name: "Paused" })).toHaveAttribute("aria-pressed", "false");
      expect(ways()).toHaveAccessibleDescription("");
      expect(screen.queryByLabelText("START AT")).not.toBeInTheDocument();
      expect(startButton()).toBeInTheDocument();
    });

    test("now is the same request it always was: no second argument, nothing scheduled", async () => {
      start.mockResolvedValue(added({ status: 1 }));
      const { store, user } = setup();
      await user.type(url(), A);
      await user.click(startButton());
      expect(start).toHaveBeenCalledWith({ url: A, filePath: "~/Downloads/a.zip", segments: 8 });
      expect(start.mock.calls[0]).toHaveLength(1);
      expect(createTask).not.toHaveBeenCalled();
      expect(store.getState().schedule.revision).toBe(0);
    });
  });

  describe("paused", () => {
    test("is added to the list without starting, and nothing is scheduled", async () => {
      start.mockResolvedValue(added());
      const { store, onClose, user } = setup();
      await user.type(url(), A);
      await way(user, "Paused");
      expect(screen.getByRole("button", { name: "Paused" })).toHaveAttribute("aria-pressed", "true");
      expect(ways()).toHaveAccessibleDescription("It is added to the list and waits there until you resume it.");
      expect(screen.queryByRole("button", { name: /start download/i })).not.toBeInTheDocument();
      expect(screen.queryByLabelText("START AT")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "ADD PAUSED" }));

      expect(start).toHaveBeenCalledWith({ url: A, filePath: "~/Downloads/a.zip", segments: 8 }, { paused: true });
      expect(createTask).not.toHaveBeenCalled();
      expect(selectAllDownloads(store.getState()).map((d) => [d.id, d.state])).toEqual([[12, State.PAUSED]]);
      expect(store.getState().schedule.revision).toBe(0);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("says what it is doing while the daemon answers, and is checked like any other", async () => {
      let finish;
      start.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const { onClose, user } = setup();
      await way(user, "Paused");
      await user.click(screen.getByRole("button", { name: "ADD PAUSED" }));
      expect(screen.getByRole("alert")).toHaveTextContent("Enter the address to download.");
      expect(start).not.toHaveBeenCalled();

      await user.type(url(), A);
      await user.click(screen.getByRole("button", { name: "ADD PAUSED" }));
      expect(screen.getByRole("button", { name: "ADDING…" })).toBeDisabled();
      await act(async () => finish(added()));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("when the daemon refuses, says why and can be tried again", async () => {
      start.mockRejectedValueOnce(new ApiError("another download is already using /home/u/Downloads/a.zip", { kind: "conflict", status: 409 }));
      const { onClose, user } = setup();
      await user.type(url(), A);
      await way(user, "Paused");
      await user.click(screen.getByRole("button", { name: "ADD PAUSED" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("another download is already using");
      expect(screen.getByRole("button", { name: "ADD PAUSED" })).toBeEnabled();
      expect(onClose).not.toHaveBeenCalled();
    });

    test("the refusal of the daemon goes when the way is changed", async () => {
      start.mockRejectedValueOnce(new ApiError("another download is already using /home/u/Downloads/a.zip", { kind: "conflict", status: 409 }));
      const { user } = setup();
      await user.type(url(), A);
      await way(user, "Paused");
      await user.click(screen.getByRole("button", { name: "ADD PAUSED" }));
      await screen.findByRole("alert");
      await way(user, "Now");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });

  describe("at a set time", () => {
    test("asks for the time, the zone and the repeat, in this computer's zone to begin with", async () => {
      const { user } = setup();
      await way(user, "At a set time");
      expect(ways()).toHaveAccessibleDescription("It is added paused, and a schedule starts it at the time below.");
      expect(whenField()).toHaveValue("");
      expect(whenField()).toHaveAttribute("min", wallClock(NOW, browserZone()));
      expect(zoneField()).toHaveValue(browserZone());
      expect(repeatField()).toHaveValue("0");
      expect(scheduleButton()).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /start download/i })).not.toBeInTheDocument();
    });

    test("starts on the zone this computer is set to, whichever that is", async () => {
      /* A computer set to UTC, as the one these tests run on may be, cannot tell UTC from its own zone, so it is made to
       * say it is in Nairobi. */
      const real = Intl.DateTimeFormat.prototype.resolvedOptions;
      const nairobi = jest.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function resolvedOptions() {
        return { ...real.call(this), timeZone: "Africa/Nairobi" };
      });
      try {
        const { user } = setup();
        await way(user, "At a set time");
        expect(zoneField()).toHaveValue("Africa/Nairobi");
      } finally {
        nairobi.mockRestore();
      }
    });

    test("says nothing about the time until it has been tried", async () => {
      const { user } = setup();
      await user.type(url(), A);
      await way(user, "At a set time"); /* no time yet, which a try would refuse */
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(whenField()).toHaveAttribute("aria-invalid", "false");
      expect(whenField()).toHaveAccessibleDescription("");

      typeWhen("2026-11-04T12:00"); /* a day ago, which a try would refuse too */
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(whenField()).toHaveAttribute("aria-invalid", "false");
    });

    test("its fields have ids of their own: the Scheduler's form can be on the page behind the dialog", async () => {
      render(
        <Provider store={makeStore({ settings: initialSettings })}>
          <ScheduleForm candidates={[{ id: 2, name: "paused.iso", state: "paused" }]} onCreate={jest.fn()} />
          <AddDownloadModal onClose={jest.fn()} />
        </Provider>
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "At a set time" }));
      for (const label of ["START AT", "TIME ZONE", "REPEAT"]) expect(screen.getAllByLabelText(label)).toHaveLength(2);
    });

    test("its fields go when another way is chosen, and are as they were when it is chosen again", async () => {
      const { user } = setup();
      await way(user, "At a set time");
      typeWhen(LATER);
      await user.selectOptions(zoneField(), away);
      await user.selectOptions(repeatField(), "Every day");

      await way(user, "Now");
      expect(screen.queryByLabelText("START AT")).not.toBeInTheDocument();
      await way(user, "At a set time");
      expect(whenField()).toHaveValue(LATER);
      expect(zoneField()).toHaveValue(away);
      expect(repeatField()).toHaveValue("86400");
    });

    test("adds it paused, makes the task for the download that was added, tells the Scheduler, and closes", async () => {
      start.mockResolvedValue(added());
      createTask.mockResolvedValue({ id: 3 });
      const { store, onClose, user } = await later();
      await user.click(scheduleButton());

      expect(start).toHaveBeenCalledWith({ url: A, filePath: "~/Downloads/a.zip", segments: 8 }, { paused: true });
      expect(createTask).toHaveBeenCalledWith({ downloadId: 12, triggerAt: at(LATER), repeatSecs: 0, zone: browserZone() });
      expect(start.mock.invocationCallOrder[0]).toBeLessThan(createTask.mock.invocationCallOrder[0]);
      expect(selectAllDownloads(store.getState()).map((d) => d.id)).toEqual([12]);
      expect(store.getState().schedule.revision).toBe(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("sends the zone and the repeat that were chosen, and the time as that zone's clocks read it", async () => {
      start.mockResolvedValue(added());
      createTask.mockResolvedValue({ id: 3 });
      const { user } = await later();
      await user.selectOptions(zoneField(), away);
      await user.selectOptions(repeatField(), "Every week");
      await user.click(scheduleButton());

      expect(createTask).toHaveBeenCalledWith({ downloadId: 12, triggerAt: at(LATER, away), repeatSecs: 604800, zone: away });
    });

    test("says what the time is here when it is read in another zone, as the scheduler does", async () => {
      await later();
      await userEvent.setup().selectOptions(zoneField(), away);
      expect(whenField()).toHaveAccessibleDescription(/^That is .* here\.$/);
    });

    test("says what is wrong with the time before it adds anything, and keeps saying it as the time changes", async () => {
      const { onClose, user } = await later({ when: "" });
      await user.click(scheduleButton());
      expect(screen.getByRole("alert")).toHaveTextContent("Choose when to start it.");
      expect(whenField()).toHaveAttribute("aria-invalid", "true");
      expect(whenField()).toHaveAccessibleDescription("Choose when to start it.");

      typeWhen("2026-11-04T12:00"); /* a day before, on every clock */
      expect(screen.getByRole("alert")).toHaveTextContent("Choose a time in the future.");

      await user.selectOptions(zoneField(), "America/New_York");
      typeWhen("2027-03-14T02:30"); /* the clocks there go from 02:00 to 03:00 */
      expect(screen.getByRole("alert")).toHaveTextContent("That time does not exist in America/New_York: the clocks skip it.");
      expect(whenField()).toHaveAccessibleDescription("That time does not exist in America/New_York: the clocks skip it.");

      typeWhen(LATER);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(whenField()).toHaveAttribute("aria-invalid", "false");

      expect(start).not.toHaveBeenCalled();
      expect(createTask).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    });

    test("takes the first of a time the clocks read twice, and says so", async () => {
      start.mockResolvedValue(added());
      createTask.mockResolvedValue({ id: 3 });
      const { user } = await later({ when: "" });
      await user.selectOptions(zoneField(), "America/New_York");
      typeWhen("2027-11-07T01:30"); /* 05:30 UTC, and again at 06:30 UTC */
      expect(whenField()).toHaveAccessibleDescription(/comes twice that day/);
      await user.click(scheduleButton());
      expect(createTask).toHaveBeenCalledWith({ downloadId: 12, triggerAt: Date.UTC(2027, 10, 7, 5, 30) / 1000, repeatSecs: 0, zone: "America/New_York" });
    });

    test("says what is wrong with the download before what is wrong with the time", async () => {
      const { user } = setup();
      await way(user, "At a set time");
      await user.click(scheduleButton());
      expect(screen.getByRole("alert")).toHaveTextContent("Enter the address to download.");
      expect(whenField()).toHaveAttribute("aria-invalid", "false");

      await user.type(url(), A);
      expect(screen.getByRole("alert")).toHaveTextContent("Choose when to start it.");
    });

    test("does not send a time that was ahead when it was typed and is not any more", async () => {
      const { user } = await later();
      clock.mockReturnValue(Date.UTC(2026, 10, 9, 12, 0, 0)); /* the dialog was left open for days */
      await user.click(scheduleButton());
      expect(screen.getByRole("alert")).toHaveTextContent("Choose a time in the future.");
      expect(start).not.toHaveBeenCalled();
    });

    test("when the daemon refuses the download, nothing is scheduled and it can be sent again", async () => {
      start.mockRejectedValueOnce(new ApiError("another download is already using /home/u/Downloads/a.zip", { kind: "conflict", status: 409 }));
      const { onClose, user } = await later();
      await user.click(scheduleButton());

      expect(await screen.findByRole("alert")).toHaveTextContent("another download is already using");
      expect(createTask).not.toHaveBeenCalled();
      expect(screen.queryByRole("status")).not.toBeInTheDocument(); /* nothing was added, so there is nothing to say of it */
      expect(url()).not.toHaveAttribute("readonly");
      expect(onClose).not.toHaveBeenCalled();

      start.mockResolvedValue(added());
      createTask.mockResolvedValue({ id: 3 });
      await rename(user, "b.zip");
      await user.click(scheduleButton());
      expect(start).toHaveBeenCalledTimes(2);
      expect(start).toHaveBeenLastCalledWith({ url: A, filePath: "~/Downloads/b.zip", segments: 8 }, { paused: true });
      expect(createTask).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("is one piece of work: neither Close nor Escape ends the dialog between adding and scheduling", async () => {
      let added12;
      let scheduled;
      start.mockReturnValue(new Promise((resolve) => (added12 = resolve)));
      createTask.mockReturnValue(new Promise((resolve) => (scheduled = resolve)));
      const { onClose, user } = await later();
      await user.click(scheduleButton());

      expect(screen.getByRole("button", { name: "SCHEDULING…" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
      for (const field of [whenField(), zoneField(), repeatField()]) expect(field).toBeDisabled(); /* what is sent is not changed under it */
      await user.keyboard("{Escape}");
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => added12(added())); /* it is in the list; its task is being made */
      expect(createTask).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "SCHEDULING…" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
      expect(screen.queryByRole("status")).not.toBeInTheDocument(); /* nothing has gone wrong yet */
      await user.keyboard("{Escape}");
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => scheduled({ id: 3 }));
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("a second send while it is being made does not add it twice, nor make two tasks", async () => {
      let finish;
      start.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      createTask.mockResolvedValue({ id: 3 });
      const { onClose, user } = await later();
      await user.click(scheduleButton());
      fireEvent.submit(url()); /* what a script, or a browser that does not honour a disabled button, would do */
      expect(start).toHaveBeenCalledTimes(1);

      await act(async () => finish(added()));
      fireEvent.submit(url());
      expect(start).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("keeps the focus inside the dialog, round the new fields too", async () => {
      const { user } = setup();
      await way(user, "At a set time");
      repeatField().focus();
      await user.tab();
      expect(screen.getByRole("button", { name: "CANCEL" })).toHaveFocus();
      await user.tab();
      expect(scheduleButton()).toHaveFocus();
      await user.tab();
      expect(screen.getByRole("button", { name: "Close" })).toHaveFocus(); /* round to the first */
    });
  });

  describe("at a set time, when the daemon refuses the schedule after the download was added", () => {
    const refusal = "zone is not a time zone this daemon knows: Mars/Olympus_Mons";

    /* The dialog at the refusal: the download is in the list, and the task was turned away. */
    async function refused() {
      start.mockResolvedValue(added());
      createTask.mockRejectedValueOnce(new ApiError(refusal, { kind: "bad_request", status: 400 }));
      const dialog = await later();
      await dialog.user.click(scheduleButton());
      await screen.findByRole("alert");
      return dialog;
    }

    test("the download is in the list, and the dialog says so, says why, and stays open", async () => {
      const { store, onClose } = await refused();
      expect(screen.getByRole("alert")).toHaveTextContent(refusal);
      expect(screen.getByRole("status")).toHaveTextContent("The download is in the list, paused, and has no schedule yet.");
      expect(ways()).toHaveAccessibleDescription(""); /* "It is added paused, and a schedule starts it…" is no longer true */
      expect(selectAllDownloads(store.getState()).map((d) => [d.id, d.state])).toEqual([[12, State.PAUSED]]);
      expect(store.getState().schedule.revision).toBe(0); /* nothing was made, so the Scheduler has nothing to read */
      expect(onClose).not.toHaveBeenCalled();
    });

    test("holds the download's own fields still, and offers no folder dialog", async () => {
      window.fluxdm = { pickFolder: jest.fn() };
      start.mockResolvedValue(added());
      createTask.mockRejectedValueOnce(new ApiError(refusal, { kind: "bad_request", status: 400 }));
      const { user } = setup();
      await user.type(url(), A);
      await way(user, "At a set time");
      typeWhen(LATER);
      expect(screen.getByRole("button", { name: "Browse for the folder to save to" })).toBeInTheDocument();
      await user.click(scheduleButton());
      await screen.findByRole("alert");

      expect(url()).toHaveAttribute("readonly");
      expect(dir()).toHaveAttribute("readonly");
      expect(name()).toHaveAttribute("readonly");
      expect(screen.queryByRole("button", { name: /browse/i })).not.toBeInTheDocument();
      for (const group of [screen.getByRole("group", { name: "Segments" }), ways()]) {
        for (const button of within(group).getAllByRole("button")) expect(button).toBeDisabled();
      }
      await user.type(url(), "x");
      expect(url()).toHaveValue(A);
    });

    test("leaves the schedule's own fields to be changed", async () => {
      const { user } = await refused();
      expect(whenField()).toBeEnabled();
      expect(zoneField()).toBeEnabled();
      expect(repeatField()).toBeEnabled();
      await user.selectOptions(zoneField(), away);
      expect(zoneField()).toHaveValue(away);
    });

    test("says SCHEDULE for the button that remains, and LEAVE PAUSED for the other", async () => {
      await refused();
      expect(screen.getByRole("button", { name: "SCHEDULE" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "LEAVE PAUSED" })).toBeEnabled();
      expect(screen.queryByRole("button", { name: "CANCEL" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "ADD AND SCHEDULE" })).not.toBeInTheDocument();
    });

    test("another try makes only the task: the download is not added again", async () => {
      const { store, onClose, user } = await refused();
      createTask.mockResolvedValue({ id: 5 });
      typeWhen("2026-11-09T12:00");
      await user.click(screen.getByRole("button", { name: "SCHEDULE" }));

      expect(start).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledTimes(2);
      expect(createTask).toHaveBeenLastCalledWith({ downloadId: 12, triggerAt: at("2026-11-09T12:00"), repeatSecs: 0, zone: browserZone() });
      expect(selectAllDownloads(store.getState()).map((d) => d.id)).toEqual([12]);
      expect(store.getState().schedule.revision).toBe(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("another try does not look at the download again: it is in the list, and what it was added with is not changed", async () => {
      const { store, onClose, user } = await refused();
      createTask.mockResolvedValue({ id: 5 });
      act(() => {
        store.dispatch(update({ downloadDir: "" })); /* the folder offered is now one that a new download would be refused for */
      });
      expect(dir()).toHaveValue("");
      await user.click(screen.getByRole("button", { name: "SCHEDULE" }));

      expect(createTask).toHaveBeenCalledTimes(2);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("another try with a time that is wrong is not sent", async () => {
      const { user } = await refused();
      typeWhen("");
      await user.click(screen.getByRole("button", { name: "SCHEDULE" }));
      expect(screen.getByRole("alert")).toHaveTextContent("Choose when to start it.");
      expect(createTask).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
    });

    test("the refusal goes as soon as the time is changed", async () => {
      await refused();
      typeWhen("2026-11-09T12:00");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByRole("status")).toBeInTheDocument(); /* the download is still in the list without a schedule */
    });

    test("can be refused again, and the download is still added once", async () => {
      const { user, onClose } = await refused();
      createTask.mockRejectedValueOnce(new ApiError("The daemon is not ready (is fluxdm-core running?).", { kind: "unavailable", status: 503 }));
      await user.click(screen.getByRole("button", { name: "SCHEDULE" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("The daemon is not ready");
      expect(start).toHaveBeenCalledTimes(1);
      expect(createTask).toHaveBeenCalledTimes(2);
      expect(onClose).not.toHaveBeenCalled();
    });

    test("leaving it paused closes the dialog and the download stays where it is", async () => {
      const { store, onClose, user } = await refused();
      await user.click(screen.getByRole("button", { name: "LEAVE PAUSED" }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(selectAllDownloads(store.getState()).map((d) => d.id)).toEqual([12]);
    });

    test("Close and Escape leave it paused too, once the daemon has answered", async () => {
      const { onClose, user } = await refused();
      expect(screen.getByRole("button", { name: "Close" })).toBeEnabled();
      await user.keyboard("{Escape}");
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
