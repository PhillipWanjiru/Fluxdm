import React, { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ErrorBoundary, { messageOf } from "./ErrorBoundary";

/* React reports every error it hands to a boundary through console.error, and jsdom reports the uncaught one too. */
beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

let broken;
function Flaky() {
  if (broken) throw new Error("it broke");
  return <p>all well</p>;
}

function Fragile() {
  const [snapped, setSnapped] = useState(false);
  if (snapped) throw new Error("it snapped");
  return <button onClick={() => setSnapped(true)}>snap it</button>;
}

const alert = () => screen.getByRole("alert", { name: "Scheduler stopped working" });
const draw = (props) =>
  render(
    <ErrorBoundary title="Scheduler stopped working" {...props}>
      <Flaky />
    </ErrorBoundary>
  );

beforeEach(() => {
  broken = false;
});

describe("what it wraps", () => {
  test("is drawn as it is while nothing is wrong", () => {
    draw();
    expect(screen.getByText("all well")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("is replaced by an alert with the title when it throws while rendering", () => {
    broken = true;
    draw();
    expect(alert()).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Scheduler stopped working" })).toBeInTheDocument();
    expect(screen.queryByText("all well")).not.toBeInTheDocument();
  });

  test("shows the error's message as text that can be selected", () => {
    broken = true;
    draw();
    expect(screen.getByText("it broke")).toHaveStyle({ userSelect: "text" });
  });

  test("tells the person that the downloads are not affected", () => {
    broken = true;
    draw();
    expect(alert()).toHaveTextContent(/downloads are not affected: the daemon keeps running them/);
  });
});

describe("Try again", () => {
  test("draws the children again, and they are back once the cause is gone", async () => {
    broken = true;
    draw();
    broken = false;
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByText("all well")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("leaves the alert, and the focus on the button, when they break again", async () => {
    broken = true;
    draw();
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));
    expect(alert()).toBeInTheDocument();
    /* React has replaced the alert and its buttons by now; the new Try again is where the focus is. */
    expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
  });

  test("is not offered where it cannot help (retry is false)", () => {
    broken = true;
    draw({ retry: false });
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload window" })).toBeInTheDocument();
  });
});

describe("Reload window", () => {
  test("does what onReload says", async () => {
    broken = true;
    const onReload = jest.fn();
    draw({ onReload });
    await userEvent.setup().click(screen.getByRole("button", { name: "Reload window" }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  test("reloads the page when nothing else is asked for", async () => {
    broken = true;
    const location = window.location;
    delete window.location;
    window.location = { reload: jest.fn() };
    try {
      draw();
      await userEvent.setup().click(screen.getByRole("button", { name: "Reload window" }));
      expect(window.location.reload).toHaveBeenCalledTimes(1);
    } finally {
      window.location = location;
    }
  });
});

describe("the focus", () => {
  test("moves to Try again when the element that had it was in what broke", async () => {
    const user = userEvent.setup();
    render(
      <ErrorBoundary title="Scheduler stopped working">
        <Fragile />
      </ErrorBoundary>
    );
    await user.click(screen.getByRole("button", { name: "snap it" }));
    expect(alert()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
  });

  test("moves to Reload window when that is the only way out", async () => {
    const user = userEvent.setup();
    render(
      <ErrorBoundary title="Scheduler stopped working" retry={false}>
        <Fragile />
      </ErrorBoundary>
    );
    await user.click(screen.getByRole("button", { name: "snap it" }));
    expect(screen.getByRole("button", { name: "Reload window" })).toHaveFocus();
  });

  test("moves there as well when the first drawing already fails", () => {
    broken = true;
    draw();
    expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
  });

  test("stays where it is when it was outside what broke", async () => {
    function Page() {
      const [snapped, setSnapped] = useState(false);
      return (
        <>
          <button onClick={() => setSnapped(true)}>snap from outside</button>
          <ErrorBoundary title="Scheduler stopped working">{snapped ? <Flaky /> : <p>fine</p>}</ErrorBoundary>
        </>
      );
    }
    broken = true;
    render(<Page />);
    await userEvent.setup().click(screen.getByRole("button", { name: "snap from outside" }));
    expect(alert()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "snap from outside" })).toHaveFocus();
  });
});

describe("messageOf", () => {
  const unreadable = { toString: () => { throw new Error("no text for you"); } };

  test.each([
    ["an Error's message", new Error("it broke"), "it broke"],
    ["text that was thrown", "plain text", "plain text"],
    ["a number that was thrown", 42, "42"],
    ["null", null, "null"],
    ["undefined", undefined, "undefined"],
    ["an object that has a string form", { toString: () => "this one" }, "this one"],
    ["an object that refuses to become text", unreadable, "No message could be read from it."],
    ["an object with no prototype", Object.create(null), "No message could be read from it."],
    ["an empty message", new Error(""), "No message was given."],
    ["a message of white space", new Error(" \n\t "), "No message was given."],
    ["a message with space around it", new Error("  it broke \n"), "it broke"],
  ])("%s", (_what, thrown, expected) => {
    expect(messageOf(thrown)).toBe(expected);
  });

  test("a very long message is cut, and the cut is marked", () => {
    const cut = messageOf(new Error("x".repeat(5000)));
    expect(cut).toBe(`${"x".repeat(600)}…`);
  });

  test("a message of exactly the longest size is kept whole", () => {
    expect(messageOf(new Error("y".repeat(600)))).toBe("y".repeat(600));
  });
});
