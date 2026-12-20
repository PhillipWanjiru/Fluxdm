import { canPickFolder, pickFolder } from "./shell";

/* What electron/preload.js puts on the page, or nothing at all, as in a plain browser. */
const withShell = (shell) => {
  window.fluxdm = shell;
};
afterEach(() => {
  delete window.fluxdm;
});

describe("api/shell", () => {
  test("has no folder dialog to offer in a plain browser, and answers nothing", async () => {
    expect(canPickFolder()).toBe(false);
    await expect(pickFolder("~/Videos")).resolves.toBe("");
  });

  test("has none when the shell offers only the token", async () => {
    withShell({ apiToken: jest.fn() });
    expect(canPickFolder()).toBe(false);
    await expect(pickFolder("~")).resolves.toBe("");
  });

  test("has none when what the shell calls pickFolder is not a function", () => {
    withShell({ pickFolder: "yes" });
    expect(canPickFolder()).toBe(false);
  });

  test("offers the dialog when the shell has one", () => {
    withShell({ pickFolder: jest.fn() });
    expect(canPickFolder()).toBe(true);
  });

  test("opens the dialog where it was told to, and answers the folder that was chosen", async () => {
    const pick = jest.fn().mockResolvedValue("/home/u/Videos");
    withShell({ pickFolder: pick });
    await expect(pickFolder("~/Videos")).resolves.toBe("/home/u/Videos");
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("~/Videos");
  });

  test("takes the spaces off the place to open, which the shell would not read as a folder", async () => {
    const pick = jest.fn().mockResolvedValue("/data");
    withShell({ pickFolder: pick });
    await pickFolder("  /data/dl \n");
    expect(pick).toHaveBeenCalledWith("/data/dl");
  });

  test.each([[""], ["   "], [undefined], [null], [42], [{}]])("lets the shell choose where to open when it is given %p", async (start) => {
    const pick = jest.fn().mockResolvedValue("");
    withShell({ pickFolder: pick });
    await pickFolder(start);
    expect(pick).toHaveBeenCalledWith(undefined);
  });

  test.each([["/data/Movies "], [" /data"], ["/data\n"], ["/data/a\tb"]])(
    "answers the folder exactly as the dialog gave it, %j: a name may start or end with a space or a line break",
    async (chosen) => {
      withShell({ pickFolder: jest.fn().mockResolvedValue(chosen) });
      await expect(pickFolder("~")).resolves.toBe(chosen);
    }
  );

  test("answers nothing when the user gave up", async () => {
    withShell({ pickFolder: jest.fn().mockResolvedValue("") });
    await expect(pickFolder("~")).resolves.toBe("");
  });

  test("answers nothing for an answer that is not a path, rather than pass it on", async () => {
    for (const odd of [undefined, null, 7, {}, ["/x"], true]) {
      withShell({ pickFolder: jest.fn().mockResolvedValue(odd) });
      await expect(pickFolder("~")).resolves.toBe("");
    }
  });

  test("answers nothing when the shell fails, and does not reject", async () => {
    withShell({ pickFolder: jest.fn().mockRejectedValue(new Error("An object could not be cloned.")) });
    await expect(pickFolder("~")).resolves.toBe("");
    withShell({ pickFolder: () => { throw new Error("no such channel"); } });
    await expect(pickFolder("~")).resolves.toBe("");
  });
});
