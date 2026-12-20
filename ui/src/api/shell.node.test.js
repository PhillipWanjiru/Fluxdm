/**
 * @jest-environment node
 */
import { canPickFolder, pickFolder } from "./shell";

/* Code that reads the page's window is run without one by anything that is not a browser (a test of the page's logic in
 * Node, a render on a server), and must find there is nothing to ask for, not fail for want of a `window`. */
describe("api/shell where there is no window at all", () => {
  test("there is no window here, to begin with", () => {
    expect(typeof window).toBe("undefined");
  });

  test("offers no dialog, and does not fail for the lack of a window", () => {
    expect(canPickFolder()).toBe(false);
  });

  test("answers nothing when asked for a folder", async () => {
    await expect(pickFolder("~/Videos")).resolves.toBe("");
  });
});
