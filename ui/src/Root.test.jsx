import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSelector } from "react-redux";
import Root from "./Root";
import { makeStore } from "./store";

/* The app stands in for itself: it can read the store, and it can break. (The names start with "mock" so that the
 * factory may use them.) */
let mockBroken = false;
function MockApp() {
  const slices = useSelector((state) => Object.keys(state).length);
  if (mockBroken) throw new Error("the app broke");
  return <p>the app, reading {slices} slices</p>;
}
jest.mock("./App", () => ({ __esModule: true, default: (props) => MockApp(props) }));

beforeEach(() => {
  mockBroken = false;
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("Root", () => {
  test("draws the app with the store it was given", () => {
    render(<Root store={makeStore()} />);
    expect(screen.getByText(/^the app, reading \d+ slices$/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("shows the last-resort alert when the app itself breaks, with the reload as the only way out", () => {
    mockBroken = true;
    render(<Root store={makeStore()} />);
    expect(screen.getByRole("alert", { name: "FluxDM stopped working" })).toHaveTextContent("the app broke");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload window" })).toHaveFocus();
  });

  test("reloads the window from that alert", async () => {
    mockBroken = true;
    const location = window.location;
    delete window.location;
    window.location = { reload: jest.fn() };
    try {
      render(<Root store={makeStore()} />);
      await userEvent.setup().click(screen.getByRole("button", { name: "Reload window" }));
      expect(window.location.reload).toHaveBeenCalledTimes(1);
    } finally {
      window.location = location;
    }
  });
});
