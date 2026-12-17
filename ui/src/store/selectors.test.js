import { Link } from "../model/connection";
import { fromDaemon } from "../model/downloads";
import { daemonDownload } from "../testing/fixtures";
import { makeStore } from "./index";
import { coreChanged, linkChanged } from "./connectionSlice";
import { received, selectTotalSpeed } from "./downloadsSlice";
import { selectLiveSpeed } from "./selectors";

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
