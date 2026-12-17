import React from "react";
import { render, screen } from "@testing-library/react";
import { State } from "../../model/downloads";
import StatusBadge from "./StatusBadge";

describe("StatusBadge", () => {
  test.each([
    [State.DOWNLOADING, "RUNNING"],
    [State.COMPLETE, "DONE"],
    [State.QUEUED, "QUEUE"],
    [State.PAUSED, "PAUSED"],
    [State.FAILED, "FAILED"],
  ])("says what state %s is", (state, label) => {
    render(<StatusBadge state={state} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  test("says QUEUE for a state it does not know, and when given none", () => {
    const { unmount } = render(<StatusBadge state={42} />);
    expect(screen.getByText("QUEUE")).toBeInTheDocument();
    unmount();
    render(<StatusBadge />);
    expect(screen.getByText("QUEUE")).toBeInTheDocument();
  });

  test("keeps the word when it is muted, and says that it is, which is what a test or a style can read", () => {
    render(<StatusBadge state={State.DOWNLOADING} muted />);
    expect(screen.getByText("RUNNING")).toHaveAttribute("data-muted", "true");
  });

  test("says nothing of the kind when it is not muted", () => {
    render(<StatusBadge state={State.DOWNLOADING} />);
    expect(screen.getByText("RUNNING")).not.toHaveAttribute("data-muted");
  });
});
