import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Provider } from "react-redux";
import { makeStore } from "../../store";
import DownloadList from "./DownloadList";
import { coreChanged, linkChanged } from "../../store/connectionSlice";
import { received } from "../../store/downloadsSlice";
import { Link } from "../../model/connection";
import { fromDaemon } from "../../model/downloads";
import { daemonList } from "../../testing/fixtures";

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
