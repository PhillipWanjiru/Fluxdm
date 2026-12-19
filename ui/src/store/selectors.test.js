import { categoryFromDaemon } from "../model/categories";
import { Link } from "../model/connection";
import { fromDaemon } from "../model/downloads";
import { daemonCategories, daemonDownload, daemonList } from "../testing/fixtures";
import { makeStore } from "./index";
import { categoriesLoaded, categoryChosen, readStarted } from "./categoriesSlice";
import { coreChanged, linkChanged } from "./connectionSlice";
import { eventReceived, received, selectTotalSpeed } from "./downloadsSlice";
import { selectCategoryOverview, selectLiveSpeed, selectShownCounts, selectShownDownloads, selectShownTab } from "./selectors";

const download = (over) => fromDaemon(daemonDownload({ filePath: `/d/${over.id}.bin`, url: `https://example.com/${over.id}.bin`, ...over }));

function setup() {
  const store = makeStore();
  store.dispatch(received([download({ id: 1, status: 1, speedBps: 300 }), download({ id: 2, status: 1, speedBps: 100 }), download({ id: 3, status: 2, speedBps: 999 })]));
  store.dispatch(linkChanged(Link.LIVE));
  return store;
}

describe("selectLiveSpeed", () => {
  test("is the speed of the running downloads together while the feed is live", () => {
    expect(selectLiveSpeed(setup().getState())).toBe(400);
  });

  test("is zero while the feed is not live, and the downloads themselves are untouched", () => {
    const store = setup();
    store.dispatch(linkChanged(Link.OFFLINE));
    expect(selectLiveSpeed(store.getState())).toBe(0);
    expect(selectTotalSpeed(store.getState())).toBe(400);
    expect(store.getState().downloads.entities[1].speedBps).toBe(300);
  });

  test("is zero while the daemon's core is down", () => {
    const store = setup();
    store.dispatch(coreChanged({ up: false, reason: "ipc closed" }));
    expect(selectLiveSpeed(store.getState())).toBe(0);
  });

  test("is the speed again when the core is back up", () => {
    const store = setup();
    store.dispatch(coreChanged({ up: false }));
    store.dispatch(coreChanged({ up: true }));
    expect(selectLiveSpeed(store.getState())).toBe(400);
  });

  test("is the speed again when the link is back, even if the core was down when it went", () => {
    const store = setup();
    store.dispatch(coreChanged({ up: false }));
    store.dispatch(linkChanged(Link.OFFLINE));
    store.dispatch(linkChanged(Link.LIVE)); /* a lost link makes the core unknown again (connectionSlice) */
    expect(selectLiveSpeed(store.getState())).toBe(400);
  });
});

/* ── Categories ───────────────────────────────────────────────────────────────────────────────────────────── */

describe("the categories and the downloads together", () => {
  /* the five downloads of daemonList: a.iso (running), b.zip (paused), c.mp4 (queued), d.pdf (done), e.bin (failed) */
  function filled(choose) {
    const store = makeStore();
    store.dispatch(received(daemonList().map(fromDaemon)));
    store.dispatch(readStarted());
    store.dispatch(categoriesLoaded({ items: daemonCategories().map(categoryFromDaemon), version: store.getState().categories.version }));
    if (choose !== undefined) store.dispatch(categoryChosen(choose));
    return store;
  }
  const namesOf = (downloads) => downloads.map((d) => d.name);

  describe("selectCategoryOverview", () => {
    test("is null until the categories are known", () => {
      const store = makeStore();
      store.dispatch(received(daemonList().map(fromDaemon)));
      expect(selectCategoryOverview(store.getState())).toBeNull();
    });

    test("is the number of downloads, and the number in each category, in the order of the categories", () => {
      const overview = selectCategoryOverview(filled().getState());
      expect(overview.total).toBe(5);
      expect(overview.rows.map((r) => [r.category.name, r.count])).toEqual([
        ["Video", 1], ["Audio", 0], ["Documents", 1], ["Compressed", 1], ["Software", 1], ["General", 1],
      ]);
    });

    test("follows the downloads: one that is added is counted", () => {
      const store = filled();
      store.dispatch(received([...daemonList().map(fromDaemon), fromDaemon(daemonDownload({ id: 6, filePath: "/d/f.mkv", url: "https://example.com/f.mkv" }))]));
      const overview = selectCategoryOverview(store.getState());
      expect(overview.total).toBe(6);
      expect(overview.rows[0]).toMatchObject({ count: 2 });
    });

    test("stays the same object while no number has changed, though the downloads report progress all the time", () => {
      const store = filled();
      const before = selectCategoryOverview(store.getState());
      store.dispatch(eventReceived({ type: "progress", id: 1, totalBytes: 1000, downloadedBytes: 600, speedBps: 40, etaSeconds: 10, activeSegments: 8 }));
      store.dispatch(eventReceived({ type: "progress", id: 1, totalBytes: 1000, downloadedBytes: 700, speedBps: 41, etaSeconds: 9, activeSegments: 8 }));
      expect(selectCategoryOverview(store.getState())).toBe(before);
    });

    test("is a new object when a number changes", () => {
      const store = filled();
      const before = selectCategoryOverview(store.getState());
      store.dispatch(received(daemonList().map(fromDaemon).slice(1)));
      const after = selectCategoryOverview(store.getState());
      expect(after).not.toBe(before);
      expect(after.total).toBe(4);
    });

    test("is a new object when only the total changes: a download that is in no category, where none takes the rest", () => {
      const store = makeStore();
      store.dispatch(received(daemonList().map(fromDaemon)));
      store.dispatch(readStarted());
      store.dispatch(categoriesLoaded({ items: daemonCategories().map(categoryFromDaemon).filter((c) => c.name !== "General"), version: store.getState().categories.version }));
      const before = selectCategoryOverview(store.getState());

      store.dispatch(received([...daemonList().map(fromDaemon), fromDaemon(daemonDownload({ id: 6, filePath: "/d/f.xyz", url: "https://example.com/f.xyz" }))]));
      const after = selectCategoryOverview(store.getState());
      expect(after).not.toBe(before);
      expect(after.total).toBe(6);
      expect(after.rows.map((r) => r.count)).toEqual(before.rows.map((r) => r.count));
    });

    test("is a new object when the counts change and the total does not: one download is replaced by another in another category", () => {
      const store = filled();
      const before = selectCategoryOverview(store.getState());
      /* c.mp4 (Video) is gone, and f.mp3 (Audio) is there in its place */
      const others = daemonList().map(fromDaemon).filter((d) => d.name !== "c.mp4");
      store.dispatch(received([...others, fromDaemon(daemonDownload({ id: 6, filePath: "/d/f.mp3", url: "https://example.com/f.mp3" }))]));
      const after = selectCategoryOverview(store.getState());
      expect(after.total).toBe(before.total);
      expect(after).not.toBe(before);
      expect(after.rows.map((r) => r.count)).toEqual([0, 1, 1, 1, 1, 1]);
    });

    test("is a new object when a category is added or taken away, though the ones that were there have the same counts", () => {
      const store = filled();
      const before = selectCategoryOverview(store.getState());
      const more = [...daemonCategories(), { id: 7, name: "Fonts", savePath: null, extensions: [".ttf"] }].map(categoryFromDaemon);
      store.dispatch(readStarted());
      store.dispatch(categoriesLoaded({ items: more, version: store.getState().categories.version }));
      const added = selectCategoryOverview(store.getState());
      expect(added).not.toBe(before);
      expect(added.rows.map((r) => r.category.name)).toContain("Fonts");

      store.dispatch(readStarted());
      store.dispatch(categoriesLoaded({ items: more.slice(0, 3), version: store.getState().categories.version }));
      expect(selectCategoryOverview(store.getState()).rows).toHaveLength(3);
    });

    test("is a new object when a category changes, even if no number does", () => {
      const store = filled();
      const before = selectCategoryOverview(store.getState());
      const renamed = daemonCategories().map(categoryFromDaemon).map((c) => (c.id === 2 ? { ...c, name: "Music" } : c));
      store.dispatch(readStarted());
      store.dispatch(categoriesLoaded({ items: renamed, version: store.getState().categories.version }));
      const after = selectCategoryOverview(store.getState());
      expect(after).not.toBe(before);
      expect(after.rows[1].category.name).toBe("Music");
    });
  });

  describe("the downloads the list is about", () => {
    test("are all of them while no category is chosen", () => {
      const state = filled().getState();
      expect(namesOf(selectShownDownloads(state))).toEqual(["e.bin", "d.pdf", "c.mp4", "b.zip", "a.iso"]);
      expect(selectShownCounts(state)).toMatchObject({ total: 5, active: 2, queued: 1, complete: 1, failed: 1 });
    });

    test("are those of the chosen category, with the tabs counting those only", () => {
      const state = filled(4).getState(); /* Compressed: b.zip */
      expect(namesOf(selectShownDownloads(state))).toEqual(["b.zip"]);
      expect(selectShownCounts(state)).toMatchObject({ total: 1, downloading: 0, active: 1, queued: 0, complete: 0, failed: 0 });
      expect(namesOf(selectShownTab(state, "active"))).toEqual(["b.zip"]);
      expect(selectShownTab(state, "queued")).toEqual([]);
    });

    test("include, for the category that takes the rest, what fits no other", () => {
      const state = filled(6).getState();
      expect(namesOf(selectShownDownloads(state))).toEqual(["e.bin"]);
      expect(namesOf(selectShownTab(state, "failed"))).toEqual(["e.bin"]);
    });

    test("are none for a category that has none", () => {
      const state = filled(2).getState(); /* Audio */
      expect(selectShownDownloads(state)).toEqual([]);
      expect(selectShownCounts(state).total).toBe(0);
    });

    test("are all of them again when the choice is let go of", () => {
      const store = filled(4);
      store.dispatch(categoryChosen(null));
      expect(selectShownDownloads(store.getState())).toHaveLength(5);
    });

    test("do not narrow the counts of the daemon's own list: the downloads in the store are all still there", () => {
      const state = filled(4).getState();
      expect(state.downloads.ids).toHaveLength(5);
    });
  });
});
