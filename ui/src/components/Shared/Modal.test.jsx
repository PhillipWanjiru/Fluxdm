/* These tests are about where the dialog sits in <body> and what the rest of <body> is told, so they have to look at
 * the page's structure, which the rule against node access is there to discourage. */
/* eslint-disable testing-library/no-node-access */
import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Modal from "./Modal";

function Dialog({ onClose = () => {}, children, ...props }) {
  return (
    <Modal labelledBy="title" onClose={onClose} {...props}>
      <h2 id="title">Title</h2>
      {children}
    </Modal>
  );
}

/* A page with a button that opens a dialog, which is closed by whatever calls onClose. */
function Opener({ dialog, onClose = () => {}, ...props }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <button onClick={() => setShown(true)}>open it</button>
      {shown && (
        <Dialog
          onClose={() => {
            onClose();
            setShown(false);
          }}
          {...props}
        >
          {dialog}
        </Dialog>
      )}
    </>
  );
}

/* hidden: it may be behind another dialog, and so hidden from screen readers, which is what some tests are about */
const hostOfDialog = () => screen.getByRole("dialog", { name: "Title", hidden: true }).parentElement.parentElement;
const inert = (el) => el.hasAttribute("inert") && el.getAttribute("aria-hidden") === "true";
const free = (el) => !el.hasAttribute("inert") && !el.hasAttribute("aria-hidden");

describe("where it is drawn", () => {
  test("at the end of <body>, in a node of its own, with the role and the name it was given", () => {
    const { container } = render(<Dialog>text</Dialog>);
    const dialog = screen.getByRole("dialog", { name: "Title" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(document.body.lastElementChild).toBe(hostOfDialog());
    expect(container).not.toContainElement(dialog);
  });

  test("can be an alertdialog with a description", () => {
    render(
      <Modal role="alertdialog" labelledBy="t" describedBy="d">
        <h2 id="t">Sure?</h2>
        <p id="d">This cannot be undone.</p>
      </Modal>
    );
    expect(screen.getByRole("alertdialog", { name: "Sure?" })).toHaveAccessibleDescription("This cannot be undone.");
  });

  test("takes the size it is given", () => {
    render(<Dialog width={380} radius={10} padding={24} />);
    expect(screen.getByRole("dialog")).toHaveStyle({ width: "380px", borderRadius: "10px", padding: "24px" });
  });

  test("leaves nothing in <body> when it closes", () => {
    const { unmount, container } = render(<Dialog />);
    expect(document.body.children).toHaveLength(2);
    unmount();
    expect(Array.from(document.body.children)).toEqual([container]);
  });

  test("is drawn once, and cleaned up once, under React's strict mode", () => {
    const { unmount, container } = render(
      <React.StrictMode>
        <Dialog>
          <button>one</button>
        </Dialog>
      </React.StrictMode>
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(document.body.children).toHaveLength(2);
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();
    unmount();
    expect(Array.from(document.body.children)).toEqual([container]);
    expect(free(container)).toBe(true);
  });

  test("does nothing when a click lands outside the box", async () => {
    const onClose = jest.fn();
    render(<Dialog onClose={onClose} />);
    await userEvent.setup().click(screen.getByRole("dialog").parentElement);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});

/* jsdom does no layout, so these look at what makes a browser lay the dialog out as it should: a box taller than the window
 * has to be reachable, top and bottom. The result itself was looked at in Chromium, in a window 560 px high. */
describe("a dialog that does not fit the window", () => {
  const overlayOf = () => screen.getByRole("dialog").parentElement;

  test("is scrolled through, not cut off: the overlay scrolls", () => {
    render(<Dialog />);
    expect(overlayOf()).toHaveStyle({ position: "fixed", display: "flex", overflowY: "auto" });
  });

  test("is centred by its own margins, which give way when there is no room, and not by the overlay, which cuts the top off", () => {
    render(<Dialog />);
    expect(screen.getByRole("dialog")).toHaveStyle({ margin: "auto" });
    expect(overlayOf().style.alignItems).toBe("");
    expect(overlayOf().style.justifyContent).toBe("");
  });

  test("keeps a gap between its box and the edge of the window", () => {
    render(<Dialog />);
    expect(overlayOf()).toHaveStyle({ padding: "16px" });
  });

  test.each([
    [520, 28, "calc(100% - 58px)"],
    [380, 24, "calc(100% - 50px)"],
  ])("is no wider than the window leaves room for: width %i with padding %i shrinks to %s", (width, padding, limit) => {
    render(<Dialog width={width} padding={padding} />);
    expect(screen.getByRole("dialog").style.maxWidth).toBe(limit);
  });
});

describe("the rest of the page", () => {
  test("is inert and hidden from screen readers while the dialog is open, and free again when it closes", () => {
    const { container, unmount } = render(<Dialog />);
    expect(inert(container)).toBe(true);
    expect(free(hostOfDialog())).toBe(true);
    unmount();
    expect(free(container)).toBe(true);
  });

  test("gets back the aria-hidden it had, whatever that was", () => {
    const shown = document.body.appendChild(document.createElement("div"));
    const hidden = document.body.appendChild(document.createElement("div"));
    hidden.setAttribute("aria-hidden", "true");
    const maybe = document.body.appendChild(document.createElement("div"));
    maybe.setAttribute("aria-hidden", "false");
    const { unmount } = render(<Dialog />);
    expect([shown, hidden, maybe].map(inert)).toEqual([true, true, true]);

    unmount();
    expect(shown).not.toHaveAttribute("aria-hidden");
    expect(hidden).toHaveAttribute("aria-hidden", "true");
    expect(maybe).toHaveAttribute("aria-hidden", "false");
    expect([shown, hidden, maybe].some((el) => el.hasAttribute("inert"))).toBe(false);
    [shown, hidden, maybe].forEach((el) => el.remove());
  });

  test("does not mark scripts and styles, which draw nothing", () => {
    const style = document.body.appendChild(document.createElement("style"));
    const { unmount } = render(<Dialog />);
    expect(style).not.toHaveAttribute("inert");
    unmount();
    style.remove();
  });

  test("stays inert until the last of two dialogs is gone, whichever closes first", () => {
    function Two({ first, second }) {
      return (
        <>
          {first && <Dialog id="first" />}
          {second && (
            <Modal labelledBy="t2">
              <h2 id="t2">Second</h2>
            </Modal>
          )}
        </>
      );
    }
    const { container, rerender } = render(<Two first second />);
    const second = screen.getByRole("dialog", { name: "Second" }).parentElement.parentElement;
    expect(inert(container)).toBe(true);
    expect(inert(hostOfDialog())).toBe(true); /* the first is behind the second */
    expect(free(second)).toBe(true);

    rerender(<Two first second={false} />);
    expect(inert(container)).toBe(true);
    expect(free(hostOfDialog())).toBe(true);

    rerender(<Two first second />);
    rerender(<Two first={false} second />); /* the lower one goes first */
    expect(inert(container)).toBe(true);
    rerender(<Two first={false} second={false} />);
    expect(free(container)).toBe(true);
  });
});

describe("the focus", () => {
  test("goes to what asked for autoFocus", () => {
    render(
      <Dialog>
        <button>one</button>
        <input aria-label="two" autoFocus />
      </Dialog>
    );
    expect(screen.getByLabelText("two")).toHaveFocus();
  });

  test("goes to the first control when nothing asked", () => {
    render(
      <Dialog>
        <button>one</button>
        <button>two</button>
      </Dialog>
    );
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();
  });

  test("goes to the box itself when there is no control", async () => {
    render(<Dialog>just text</Dialog>);
    expect(screen.getByRole("dialog")).toHaveFocus();
    await userEvent.setup().tab();
    expect(screen.getByRole("dialog")).toHaveFocus();
    await userEvent.setup().tab({ shift: true });
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  test("passes over what is disabled, hidden, or not reachable with Tab", () => {
    render(
      <Dialog>
        <button disabled>disabled</button>
        <input type="hidden" />
        <button tabIndex={-1}>not by Tab</button>
        <div hidden>
          <button>hidden</button>
        </div>
        <a href="#x">a link</a>
      </Dialog>
    );
    expect(screen.getByRole("link", { name: "a link" })).toHaveFocus();
  });

  test("passes over what a disabled fieldset locks, which its own disabled does not say", () => {
    render(
      <Dialog>
        <fieldset disabled>
          <button>locked</button>
        </fieldset>
        <button>free</button>
      </Dialog>
    );
    expect(screen.getByRole("button", { name: "free" })).toHaveFocus();
  });

  test("but not what is in the first legend of that fieldset, which stays enabled", () => {
    render(
      <Dialog>
        <fieldset disabled>
          <legend>
            <button>in the legend</button>
          </legend>
          <button>locked</button>
        </fieldset>
      </Dialog>
    );
    expect(screen.getByRole("button", { name: "in the legend" })).toHaveFocus();
  });

  test("wraps round with Tab at the last control and with Shift+Tab at the first", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <button>one</button>
        <button>two</button>
        <button>three</button>
      </Dialog>
    );
    const [one, two, three] = ["one", "two", "three"].map((name) => screen.getByRole("button", { name }));
    expect(one).toHaveFocus();
    await user.tab();
    expect(two).toHaveFocus();
    await user.tab();
    expect(three).toHaveFocus();
    await user.tab();
    expect(one).toHaveFocus();
    await user.tab({ shift: true });
    expect(three).toHaveFocus();
  });

  test("wraps round at the last control that can take the focus, not past it into a locked one", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <button>one</button>
        <button>two</button>
        <fieldset disabled>
          <button>locked</button>
        </fieldset>
      </Dialog>
    );
    await user.tab();
    expect(screen.getByRole("button", { name: "two" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "two" })).toHaveFocus();
  });

  test("goes to the first control on Tab and to the last on Shift+Tab when it is on the box itself", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <button>one</button>
        <button>two</button>
      </Dialog>
    );
    act(() => screen.getByRole("dialog").focus());
    await user.tab();
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();

    act(() => screen.getByRole("dialog").focus());
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "two" })).toHaveFocus();
  });

  test("is sent back in when Tab is pressed with the focus on nothing, as after a control is locked while it has it", () => {
    render(
      <Dialog>
        <button>one</button>
        <button>two</button>
      </Dialog>
    );
    act(() => document.activeElement.blur());
    fireEvent.keyDown(document.body, { key: "Tab" }); /* a locked control gets no key events: they land on <body> */
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();

    act(() => document.activeElement.blur());
    fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "two" })).toHaveFocus();
  });

  test("is pulled back in when something outside takes it", () => {
    render(
      <>
        <button>outside</button>
        <Dialog>
          <button>one</button>
          <button>two</button>
        </Dialog>
      </>
    );
    act(() => screen.getByText("two").focus());
    act(() => screen.getByText("outside").focus());
    expect(screen.getByRole("button", { name: "two" })).toHaveFocus(); /* where it was last */
  });

  test("is pulled back to the first control when what it had has gone", () => {
    function Vanishing() {
      const [gone, setGone] = useState(false);
      return (
        <>
          <button>outside</button>
          <Dialog>
            <button>one</button>
            {!gone && <button onClick={() => setGone(true)}>two</button>}
          </Dialog>
        </>
      );
    }
    render(<Vanishing />);
    act(() => screen.getByText("two").focus());
    act(() => screen.getByText("two").click());
    act(() => screen.getByText("outside").focus());
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();
  });

  test("returns to what had it before the dialog opened, when it closes", async () => {
    const user = userEvent.setup();
    render(<Opener dialog={<button>one</button>} />);
    await user.click(screen.getByRole("button", { name: "open it" }));
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "open it" })).toHaveFocus();
  });

  test("returns there even when a control inside took the focus as it opened (autoFocus)", async () => {
    const user = userEvent.setup();
    render(<Opener dialog={<input aria-label="name" autoFocus />} />);
    await user.click(screen.getByRole("button", { name: "open it" }));
    expect(screen.getByLabelText("name")).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "open it" })).toHaveFocus();
  });

  test("lets go quietly when what had the focus is gone", () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    const { unmount } = render(<Dialog><button>one</button></Dialog>);
    expect(screen.getByRole("button", { name: "one" })).toHaveFocus();

    opener.remove();
    expect(() => unmount()).not.toThrow();
    expect(document.body).toHaveFocus();
  });

  test("returns to a plain element of the page that had it, one React knows nothing of", () => {
    const opener = document.body.appendChild(document.createElement("button"));
    opener.focus();
    const { unmount } = render(<Dialog><button>one</button></Dialog>);
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  test("goes back to a control of the dialog under it when the top one closes", async () => {
    const user = userEvent.setup();
    function Underneath() {
      const [asking, setAsking] = useState(false);
      return (
        <Dialog>
          <button onClick={() => setAsking(true)}>remove</button>
          {asking && (
            <Modal role="alertdialog" labelledBy="q" onClose={() => setAsking(false)}>
              <h2 id="q">Sure?</h2>
              <button autoFocus>cancel</button>
            </Modal>
          )}
        </Dialog>
      );
    }
    render(<Underneath />);
    await user.click(screen.getByRole("button", { name: "remove" }));
    expect(screen.getByRole("button", { name: "cancel" })).toHaveFocus(); /* the one on top took it, and kept it */

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "remove" })).toHaveFocus();
  });
});

describe("Escape", () => {
  test("closes the dialog, once", async () => {
    const onClose = jest.fn();
    render(<Dialog onClose={onClose} />);
    await userEvent.setup().keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("does not, while the dialog is busy, and does again when it is not", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    const { rerender } = render(<Dialog onClose={onClose} busy />);
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();

    rerender(<Dialog onClose={onClose} busy={false} />);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("calls the latest onClose, not the one the dialog opened with", async () => {
    const first = jest.fn();
    const second = jest.fn();
    const { rerender } = render(<Dialog onClose={first} />);
    rerender(<Dialog onClose={second} />);
    await userEvent.setup().keyboard("{Escape}");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  test("is answered by the top dialog only, and then by the one under it", async () => {
    const user = userEvent.setup();
    const closed = [];
    function Two() {
      const [shown, setShown] = useState({ lower: true, upper: true });
      const close = (which) => () => {
        closed.push(which);
        setShown((s) => ({ ...s, [which]: false }));
      };
      return (
        <>
          {shown.lower && (
            <Modal labelledBy="a" onClose={close("lower")}>
              <h2 id="a">Lower</h2>
              <button>in lower</button>
            </Modal>
          )}
          {shown.upper && (
            <Modal labelledBy="b" onClose={close("upper")}>
              <h2 id="b">Upper</h2>
              <button>in upper</button>
            </Modal>
          )}
        </>
      );
    }
    render(<Two />);
    await user.keyboard("{Escape}");
    expect(closed).toEqual(["upper"]);
    expect(screen.queryByRole("dialog", { name: "Upper" })).not.toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(closed).toEqual(["upper", "lower"]);
  });

  test("is not answered when something inside has already used it", async () => {
    const onClose = jest.fn();
    render(
      <Dialog onClose={onClose}>
        <input aria-label="popup owner" onKeyDown={(e) => e.key === "Escape" && e.preventDefault()} />
      </Dialog>
    );
    await userEvent.setup().keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  test("is not answered while text is being composed", () => {
    const onClose = jest.fn();
    render(<Dialog onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
  });

  test("is not answered by a dialog without an onClose, and nothing breaks", async () => {
    render(<Modal labelledBy="t"><h2 id="t">Title</h2></Modal>);
    await userEvent.setup().keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  test("is listened for only while a dialog is open", () => {
    const add = jest.spyOn(document, "addEventListener");
    const remove = jest.spyOn(document, "removeEventListener");
    const keydowns = (spy) => spy.mock.calls.filter(([type]) => type === "keydown").length;
    const { unmount: closeFirst } = render(<Dialog />);
    const { unmount: closeSecond } = render(<Dialog />);
    expect(keydowns(add)).toBe(1); /* one listener serves both */
    closeFirst();
    expect(keydowns(remove)).toBe(0);
    closeSecond();
    expect(keydowns(remove)).toBe(1);
    jest.restoreAllMocks();
  });
});
