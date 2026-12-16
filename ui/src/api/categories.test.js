import { client } from "./client";
import { getCategories } from "./categories";
import { installFakeDaemon } from "../testing/fakeDaemon";
import { daemonCategories, daemonCategory } from "../testing/fixtures";

describe("api/categories", () => {
  test("getCategories reads the list as models, in the order the daemon sent it", async () => {
    const daemon = installFakeDaemon(client, { "GET /categories": () => ({ data: daemonCategories() }) });
    const list = await getCategories();
    expect(list.map((c) => c.name)).toEqual(["Video", "Audio", "Documents", "Compressed", "Software", "General"]);
    expect(list[0]).toEqual({ id: 1, name: "Video", folder: "~/Videos", extensions: [".mp4", ".mkv", ".webm"] });
    expect(list[5]).toEqual({ id: 6, name: "General", folder: null, extensions: [] });
    expect(daemon.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /categories"]);
  });

  test("leaves out entries that are not categories: no id, an id that is not a whole number, or no name", async () => {
    installFakeDaemon(client, {
      "GET /categories": () => ({
        data: [daemonCategory({ id: 3, name: "Kept" }), { name: "no id" }, null, "text", daemonCategory({ id: "4" }), daemonCategory({ id: 1.5 }), daemonCategory({ id: 5, name: null })],
      }),
    });
    expect((await getCategories()).map((c) => c.id)).toEqual([3]);
  });

  test("refuses an answer that is not a list", async () => {
    installFakeDaemon(client, { "GET /categories": () => ({ data: { error: "not a list" } }) });
    await expect(getCategories()).rejects.toMatchObject({ name: "ApiError", kind: "protocol" });
  });

  test("shows the daemon's own words when it refuses", async () => {
    installFakeDaemon(client, { "GET /categories": () => ({ status: 503, data: { error: "the database is busy" } }) });
    await expect(getCategories()).rejects.toMatchObject({ kind: "unavailable", status: 503, message: "the database is busy" });
  });
});
