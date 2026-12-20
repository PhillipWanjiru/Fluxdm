import React, { useState } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FolderField from "./FolderField";

/* The shell's side of the dialog: window.fluxdm.pickFolder, answering what the test says. */
const withDialog = (answer) => {
  const pick = jest.fn(typeof answer === "function" ? answer : () => Promise.resolve(answer));
  window.fluxdm = { pickFolder: pick };
  return pick;
};
afterEach(() => {
  delete window.fluxdm;
});

/* A form that owns the text, as the dialogs and the settings do. */
function Harness({ start = "~/Downloads", onChange = () => {}, ...props }) {
  const [text, setText] = useState(start);
  return (
    <FolderField
      id="dir"
      value={text}
      onChange={(next) => {
        setText(next);
        onChange(next);
      }}
      what="the folder to save to"
      {...props}
    />
  );
}

const field = () => screen.getByRole("textbox");
const browse = () => screen.getByRole("button", { name: "Browse for the folder to save to" });

describe("a folder field in a plain browser", () => {
  test("is a text field, with nothing to browse", () => {
    render(<Harness />);
    expect(field()).toHaveValue("~/Downloads");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  test("passes what is typed on as text", async () => {
    const onChange = jest.fn();
    render(<Harness start="" onChange={onChange} />);
    await userEvent.setup().type(field(), "/data");
    expect(field()).toHaveValue("/data");
    expect(onChange).toHaveBeenLastCalledWith("/data");
  });

  test("passes it on as it is typed, spaces and all: a folder may have one in its name", async () => {
    const onChange = jest.fn();
    render(<Harness start="" onChange={onChange} />);
    await userEvent.setup().type(field(), "/data/My Movies ");
    expect(field()).toHaveValue("/data/My Movies ");
    expect(onChange).toHaveBeenLastCalledWith("/data/My Movies ");
  });

  test("takes the look of the field and of the box around it from the form it is in, over its own", () => {
    render(<Harness start="" style={{ marginBottom: 14, alignItems: "center" }} inputStyle={{ fontFamily: "monospace", padding: "9px 12px" }} />);
    expect(field()).toHaveStyle({ fontFamily: "monospace", padding: "9px 12px" });
    /* the box has no role or name to ask for */
    // eslint-disable-next-line testing-library/no-node-access
    expect(field().parentElement).toHaveStyle({ display: "flex", marginBottom: "14px", alignItems: "center" });
  });

  test("keeps its own look when the form gives it none", () => {
    render(<Harness start="" />);
    expect(field()).toHaveStyle({ fontFamily: "inherit", fontSize: "12px", padding: "10px 12px" });
    // eslint-disable-next-line testing-library/no-node-access
    expect(field().parentElement).toHaveStyle({ display: "flex", alignItems: "stretch" });
  });

  test("carries the name, hint, placeholder and refusal of the form it is in", () => {
    render(<Harness start="" id="x" placeholder="~/Videos" invalid describedBy="why" />);
    expect(field()).toHaveAttribute("placeholder", "~/Videos");
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(field()).toHaveAttribute("aria-describedby", "why");
    expect(field()).toHaveAttribute("spellcheck", "false");
  });

  test("has no hint attribute when it is given none", () => {
    render(<Harness />);
    expect(field()).not.toHaveAttribute("aria-describedby");
    expect(field()).toHaveAttribute("aria-invalid", "false");
  });
});

describe("a folder field in the desktop app", () => {
  test("has a Browse button, named for what it is for, after the field", () => {
    withDialog("");
    render(<Harness />);
    expect(browse()).toHaveTextContent("BROWSE");
    expect(field().compareDocumentPosition(browse()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(browse()).toHaveAttribute("type", "button"); /* it must not send the form it is in */
  });

  test("opens the dialog where the field says, and puts what was chosen in the field", async () => {
    const pick = withDialog("/home/u/Videos");
    const onChange = jest.fn();
    render(<Harness start="~/Downloads" onChange={onChange} />);
    await userEvent.setup().click(browse());

    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith("~/Downloads");
    expect(field()).toHaveValue("/home/u/Videos");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("/home/u/Videos");
  });

  test.each([["/data/Movies "], [" /data/dl"], ["/data/a  b"]])(
    "puts what was chosen in the field exactly as the dialog gave it, %j: a name may start or end with a space",
    async (chosen) => {
      withDialog(chosen);
      const onChange = jest.fn();
      render(<Harness start="" onChange={onChange} />);
      await userEvent.setup().click(browse());
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(chosen);
      expect(field()).toHaveValue(chosen);
    }
  );

  test("opens it at the folder as it is when it is clicked, not as it was drawn", async () => {
    const pick = withDialog("");
    render(<Harness start="" />);
    const user = userEvent.setup();
    await user.type(field(), "/srv/media");
    await user.click(browse());
    expect(pick).toHaveBeenCalledWith("/srv/media");
  });

  test("leaves the field as it was when the dialog was given up", async () => {
    withDialog("");
    const onChange = jest.fn();
    render(<Harness start="~/Music" onChange={onChange} />);
    await userEvent.setup().click(browse());
    expect(field()).toHaveValue("~/Music");
    expect(onChange).not.toHaveBeenCalled();
  });

  test("leaves it as it was when the shell fails, and can be tried again", async () => {
    const pick = withDialog(() => Promise.reject(new Error("no dialog")));
    render(<Harness start="~/Music" />);
    const user = userEvent.setup();
    await user.click(browse());
    expect(field()).toHaveValue("~/Music");
    await user.click(browse());
    expect(pick).toHaveBeenCalledTimes(2);
  });

  test("opens one dialog at a time: a click while one is open is ignored", async () => {
    let answer;
    const pick = withDialog(() => new Promise((resolve) => (answer = resolve)));
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(browse());
    expect(browse()).toHaveAttribute("aria-busy", "true");
    await user.click(browse());
    await user.click(browse());
    expect(pick).toHaveBeenCalledTimes(1);

    await act(async () => answer("/data/dl"));
    expect(field()).toHaveValue("/data/dl");
    expect(browse()).not.toHaveAttribute("aria-busy");
    await user.click(browse());
    expect(pick).toHaveBeenCalledTimes(2); /* and again once it is closed */
  });

  test("can be used from the keyboard", async () => {
    const pick = withDialog("/mnt/big");
    render(<Harness />);
    const user = userEvent.setup();
    await user.tab(); /* the field */
    await user.tab(); /* the button */
    expect(browse()).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(pick).toHaveBeenCalledTimes(1);
    expect(field()).toHaveValue("/mnt/big");
    expect(browse()).toHaveFocus(); /* the focus stays where the user left it */
    await user.keyboard(" ");
    expect(pick).toHaveBeenCalledTimes(2);
  });

  test("says nothing and changes nothing when the form was closed while the dialog was open", async () => {
    let answer;
    withDialog(() => new Promise((resolve) => (answer = resolve)));
    const onChange = jest.fn();
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = render(<Harness onChange={onChange} />);
    await userEvent.setup().click(browse());
    unmount();
    await act(async () => answer("/late"));
    expect(onChange).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  test("is not offered while the form is sending", async () => {
    const pick = withDialog("/x");
    render(<Harness busy />);
    expect(browse()).toBeDisabled();
    await userEvent.setup().click(browse());
    expect(pick).not.toHaveBeenCalled();
  });

  test("can be shown and not changed, with no Browse, for a download that is in the list", async () => {
    const pick = withDialog("/x");
    const onChange = jest.fn();
    render(<Harness readOnly onChange={onChange} />);
    expect(field()).toHaveAttribute("readonly");
    expect(field()).toHaveValue("~/Downloads");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    await userEvent.setup().type(field(), "more");
    expect(field()).toHaveValue("~/Downloads");
    expect(onChange).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
  });

  test("is not read-only unless it is told to be", () => {
    render(<Harness />);
    expect(field()).not.toHaveAttribute("readonly");
  });

  test("still works after the shell was there at first and then went away", async () => {
    withDialog("/a");
    const { rerender } = render(<Harness />);
    expect(browse()).toBeInTheDocument();
    delete window.fluxdm;
    rerender(<Harness />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
