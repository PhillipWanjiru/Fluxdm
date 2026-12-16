import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import DownloadList from "./DownloadList";
import { categoriesLoaded, categoryChosen, readStarted } from "../../store/categoriesSlice";
import { coreChanged, linkChanged } from "../../store/connectionSlice";
import { received } from "../../store/downloadsSlice";
import { categoryFromDaemon } from "../../model/categories";
import { Link } from "../../model/connection";
import { fromDaemon } from "../../model/downloads";
import { daemonCategories, daemonCategory, daemonList } from "../../testing/fixtures";

/* The list shows what is in the store; filling it is the live sync's job (store/liveSync.js). The link is live
 * unless a test says otherwise, because what a stale list shows is not what is under test in most of them. */
function renderList(downloads = daemonList().map(fromDaemon), link = Link.LIVE) {
  const store = makeStore();
  store.dispatch(received(downloads));
  store.dispatch(linkChanged(link));
  const utils = render(
    <Provider store={store}>
      <DownloadList />
    </Provider>
  );
  return { ...utils, store, dispatch: (action) => act(() => void store.dispatch(action)) };
}

const tab = (name) => screen.getByRole("button", { name: new RegExp(`^${name}\\s*\\d+$`, "i") });

describe("the downloads list", () => {
  test("shows the daemon's downloads under the tab their state belongs to", async () => {
    renderList();

    // active: the running and the paused download, newest first
    expect(await screen.findByText("a.iso")).toBeInTheDocument();
    expect(screen.getByText("b.zip")).toBeInTheDocument();
    expect(screen.queryByText("c.mp4")).not.toBeInTheDocument();
    expect(screen.queryByText("d.pdf")).not.toBeInTheDocument();
    expect(screen.queryByText("e.bin")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(tab("queued"));
    expect(screen.getByText("c.mp4")).toBeInTheDocument();
    expect(screen.queryByText("a.iso")).not.toBeInTheDocument();

    await user.click(tab("complete"));
    expect(screen.getByText("d.pdf")).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();

    await user.click(tab("failed"));
    expect(screen.getByText("e.bin")).toBeInTheDocument();
    expect(screen.getByText("FAILED")).toBeInTheDocument();
    expect(screen.getByText("connection reset by peer")).toBeInTheDocument();
  });

  test("counts each tab", async () => {
    renderList();
    await screen.findByText("a.iso");

    expect(tab("active")).toHaveTextContent("2");
    expect(tab("queued")).toHaveTextContent("1");
    expect(tab("complete")).toHaveTextContent("1");
    expect(tab("failed")).toHaveTextContent("1");
  });

  test("offers its four views as a named group of toggle buttons, the one on saying so", async () => {
    renderList();
    const group = await screen.findByRole("group", { name: "Show downloads that are" });
    const names = within(group).getAllByRole("button").map((button) => button.textContent.replace(/\d+$/, ""));
    expect(names).toEqual(["active", "queued", "complete", "failed"]);

    const pressed = () => within(group).getAllByRole("button", { pressed: true }).map((button) => button.textContent.replace(/\d+$/, ""));
    expect(pressed()).toEqual(["active"]);

    await userEvent.setup().click(tab("failed"));
    expect(pressed()).toEqual(["failed"]);
    expect(tab("active")).toHaveAttribute("aria-pressed", "false");
  });

  test("its view buttons never submit a form they are placed in", async () => {
    renderList();
    const group = await screen.findByRole("group", { name: "Show downloads that are" });
    for (const button of within(group).getAllByRole("button")) expect(button).toHaveAttribute("type", "button");
  });

  test("says so when there is nothing to show", async () => {
    renderList([]);
    expect(await screen.findByText("NO DOWNLOADS IN THIS VIEW")).toBeInTheDocument();
    expect(tab("active")).toHaveTextContent("0");
  });

  test("a running download shows its speed and the time left; a paused one does not", async () => {
    renderList();
    const running = await screen.findByTestId("download-1");
    expect(within(running).getByText("100 B/s")).toBeInTheDocument();
    expect(within(running).getByText(/8s left/)).toBeInTheDocument();
    expect(within(running).getByText("RUNNING")).toBeInTheDocument();

    const paused = screen.getByTestId("download-2");
    expect(within(paused).getByText("PAUSED")).toBeInTheDocument();
    expect(within(paused).queryByText(/left/)).not.toBeInTheDocument();
  });

  test("a card opens to show where the file goes", async () => {
    renderList();
    const user = userEvent.setup();
    await user.click(await screen.findByText("a.iso"));
    expect(screen.getByText("/d/a.iso")).toBeInTheDocument();
    expect(screen.getByText("example.com")).toBeInTheDocument();
  });

  test("the cards count what is running, queued, done and all, and the speed is that of the running downloads", async () => {
    renderList();
    await screen.findByText("a.iso");

    const card = (label) => screen.getByRole("group", { name: label });
    expect(card("RUNNING")).toHaveTextContent("1");
    expect(card("QUEUED")).toHaveTextContent("1");
    expect(card("COMPLETED")).toHaveTextContent("1");
    expect(card("TOTAL")).toHaveTextContent("5");

    // download 1 runs at 100 B/s; the paused one (which the active tab also shows) does not count
    expect(screen.getByText("↓ 100 B/s")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Combined download speed over the last minute" })).toBeInTheDocument();
  });
});

describe("while what it shows may be out of date", () => {
  const row = (id) => screen.getByTestId(`download-${id}`);

  test.each([
    ["not connected", Link.OFFLINE],
    ["connecting", Link.CONNECTING],
    ["refused", Link.UNAUTHORIZED],
  ])("a running download says it has no live data, not its speed, when the feed is %s", async (_what, link) => {
    renderList(undefined, link);
    const running = await screen.findByTestId("download-1");
    expect(within(running).getByText("no live data")).toBeInTheDocument();
    expect(within(running).queryByText("100 B/s")).not.toBeInTheDocument();
    expect(within(running).queryByText(/left/)).not.toBeInTheDocument();
  });

  test("it keeps the progress it had and its buttons, which the daemon is left to refuse", async () => {
    renderList(undefined, Link.OFFLINE);
    const running = await screen.findByTestId("download-1");
    expect(within(running).getByText("25%")).toBeInTheDocument();
    expect(within(running).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
    expect(within(running).getByRole("button", { name: "Pause a.iso" })).toBeEnabled();
    expect(within(running).getByRole("button", { name: "Remove a.iso" })).toBeEnabled();
  });

  test("a queued one says so too, and a paused one is as it was", async () => {
    renderList(undefined, Link.OFFLINE);
    await screen.findByTestId("download-1");

    const paused = row(2);
    expect(within(paused).getByText("paused")).toBeInTheDocument();
    expect(paused).not.toHaveAttribute("data-stale");

    await userEvent.setup().click(tab("queued"));
    expect(within(row(3)).getByText("no live data")).toBeInTheDocument();
    expect(row(3)).toHaveAttribute("data-stale", "true");
  });

  test("finished and failed ones are as they were", async () => {
    renderList(undefined, Link.OFFLINE);
    const user = userEvent.setup();
    await screen.findByTestId("download-1");
    await user.click(tab("complete"));
    expect(within(row(4)).getByText("complete")).toBeInTheDocument();
    expect(row(4)).not.toHaveAttribute("data-stale");

    await user.click(tab("failed"));
    expect(within(row(5)).getByText("connection reset by peer")).toBeInTheDocument();
    expect(row(5)).not.toHaveAttribute("data-stale");
  });

  test("the speed above the graph is a dash", async () => {
    renderList(undefined, Link.OFFLINE);
    expect(await screen.findByText("↓ —")).toBeInTheDocument();
    expect(screen.queryByText("↓ 100 B/s")).not.toBeInTheDocument();
  });

  test("the daemon having lost its core does the same while the feed is live", async () => {
    const { dispatch } = renderList();
    expect(await screen.findByText("↓ 100 B/s")).toBeInTheDocument();

    dispatch(coreChanged({ up: false, reason: "ipc closed" }));
    expect(screen.getByText("↓ —")).toBeInTheDocument();
    expect(within(row(1)).getByText("no live data")).toBeInTheDocument();
  });

  test("everything returns with the link", async () => {
    const { dispatch } = renderList(undefined, Link.OFFLINE);
    await screen.findByText("↓ —");

    dispatch(linkChanged(Link.LIVE));
    expect(screen.getByText("↓ 100 B/s")).toBeInTheDocument();
    expect(within(row(1)).getByText("100 B/s")).toBeInTheDocument();
    expect(within(row(1)).getByText(/8s left/)).toBeInTheDocument();
    expect(within(row(1)).queryByText("no live data")).not.toBeInTheDocument();
    expect(row(1)).not.toHaveAttribute("data-stale");
  });
});

describe("narrowed to a category", () => {
  const SHOWING = /^Showing the downloads in/;

  /* The five downloads of daemonList: a.iso (running) and b.zip (paused) are active, c.mp4 queued, d.pdf complete and
   * e.bin failed; in the categories of daemonCategories they are Software's, Compressed's, Video's, Documents' and
   * General's, which takes what fits no other. */
  function renderNarrowed(chosen) {
    const utils = renderList();
    const load = (raw) => act(() => {
      utils.store.dispatch(readStarted());
      utils.store.dispatch(categoriesLoaded({ items: raw.map(categoryFromDaemon), version: utils.store.getState().categories.version }));
    });
    load(daemonCategories());
    if (chosen !== undefined) utils.dispatch(categoryChosen(chosen));
    return { ...utils, load };
  }

  test("says nothing while no category is chosen, and shows every download", async () => {
    renderNarrowed();
    expect(await screen.findByText("a.iso")).toBeInTheDocument();
    expect(screen.getByText("b.zip")).toBeInTheDocument();
    expect(screen.queryByText(SHOWING)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show all downloads" })).not.toBeInTheDocument();
  });

  test("shows only the downloads of the chosen category, and a line says which", async () => {
    renderNarrowed(4); /* Compressed */
    expect(await screen.findByText("b.zip")).toBeInTheDocument();
    expect(screen.queryByText("a.iso")).not.toBeInTheDocument();
    expect(screen.getByText(SHOWING)).toHaveTextContent("Showing the downloads in Compressed");
  });

  test("follows the choice across the tabs", async () => {
    renderNarrowed(1); /* Video: c.mp4, which is queued */
    const user = userEvent.setup();
    expect(await screen.findByText("NO DOWNLOADS IN THIS VIEW")).toBeInTheDocument();
    await user.click(tab("queued"));
    expect(screen.getByText("c.mp4")).toBeInTheDocument();
    await user.click(tab("complete"));
    expect(screen.queryByText("d.pdf")).not.toBeInTheDocument();
  });

  test("the tabs count only the downloads of the category", async () => {
    renderNarrowed(4);
    await screen.findByText("b.zip");
    expect(tab("active")).toHaveTextContent("1");
    expect(tab("queued")).toHaveTextContent("0");
    expect(tab("complete")).toHaveTextContent("0");
    expect(tab("failed")).toHaveTextContent("0");
  });

  test("the cards and the speed stay for all downloads", async () => {
    renderNarrowed(4);
    await screen.findByText("b.zip");
    const card = (label) => screen.getByRole("group", { name: label });
    expect(card("RUNNING")).toHaveTextContent("1");
    expect(card("QUEUED")).toHaveTextContent("1");
    expect(card("COMPLETED")).toHaveTextContent("1");
    expect(card("TOTAL")).toHaveTextContent("5");
    expect(screen.getByText("↓ 100 B/s")).toBeInTheDocument();
  });

  test("a category with nothing in it shows the empty list, and the tabs all say 0", async () => {
    renderNarrowed(2); /* Audio */
    expect(await screen.findByText("NO DOWNLOADS IN THIS VIEW")).toBeInTheDocument();
    for (const name of ["active", "queued", "complete", "failed"]) expect(tab(name)).toHaveTextContent("0");
  });

  test("the category that takes the rest has what fits no other, and its failed one is counted", async () => {
    renderNarrowed(6); /* General: e.bin, which failed */
    const user = userEvent.setup();
    expect(tab("failed")).toHaveTextContent("1");
    await user.click(tab("failed"));
    expect(screen.getByText("e.bin")).toBeInTheDocument();
  });

  test("the line lets go of the choice, and everything is shown again", async () => {
    const { store } = renderNarrowed(4);
    await screen.findByText("b.zip");
    expect(screen.queryByText("a.iso")).not.toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Show all downloads" }));
    expect(store.getState().categories.chosenId).toBeNull();
    expect(screen.getByText("a.iso")).toBeInTheDocument();
    expect(screen.getByText("b.zip")).toBeInTheDocument();
    expect(screen.queryByText(SHOWING)).not.toBeInTheDocument();
    expect(tab("active")).toHaveTextContent("2");
  });

  test("its button never submits a form it is placed in", async () => {
    renderNarrowed(4);
    expect(await screen.findByRole("button", { name: "Show all downloads" })).toHaveAttribute("type", "button");
  });

  test("a category that the daemon no longer has is let go of: the list is not left narrowed to nothing", async () => {
    const { load } = renderNarrowed(4);
    await screen.findByText("b.zip");
    load(daemonCategories().filter((c) => c.id !== 4));
    expect(screen.queryByText(SHOWING)).not.toBeInTheDocument();
    expect(screen.getByText("a.iso")).toBeInTheDocument();
  });

  test("changing what a category holds changes what is shown, though nothing was stored on the downloads", async () => {
    const { load } = renderNarrowed(1); /* Video */
    await screen.findByText("NO DOWNLOADS IN THIS VIEW");
    load(daemonCategories().map((c) => (c.id === 1 ? daemonCategory({ ...c, extensions: [...c.extensions, ".iso"] }) : c.id === 5 ? { ...c, extensions: [".deb"] } : c)));
    expect(screen.getByText("a.iso")).toBeInTheDocument();
    expect(tab("active")).toHaveTextContent("1");
  });

  test("shows the name of the category as the text it is, never as markup", async () => {
    const { load, dispatch } = renderNarrowed();
    load([daemonCategory({ id: 1, name: "<b>bold</b>", extensions: [".zip"] }), daemonCategory({ id: 2, name: "Rest", extensions: [] })]);
    dispatch(categoryChosen(1));
    expect(await screen.findByText("<b>bold</b>")).toBeInTheDocument();
    expect(screen.queryByText("bold", { exact: true })).not.toBeInTheDocument();
  });
});
