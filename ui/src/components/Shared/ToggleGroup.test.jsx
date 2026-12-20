import React, { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ToggleGroup from "./ToggleGroup";

const THEMES = [
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
  { value: "system", label: "Match system" },
];

const pressed = (group) => within(group).getAllByRole("button", { pressed: true }).map((button) => button.textContent);

describe("ToggleGroup", () => {
  test("is a group with the name it was given, and a button for each choice", () => {
    render(<ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={() => {}} />);
    const group = screen.getByRole("group", { name: "Theme" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual(["Dark", "Light", "Match system"]);
  });

  test("says which button is on, and that the others are not", () => {
    render(<ToggleGroup label="Theme" choices={THEMES} value="light" onChange={() => {}} />);
    const group = screen.getByRole("group", { name: "Theme" });
    expect(pressed(group)).toEqual(["Light"]);
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Match system" })).toHaveAttribute("aria-pressed", "false");
  });

  test("shows plain values as format(value), the value itself by default", () => {
    const { unmount } = render(<ToggleGroup label="Segments" choices={[4, 8]} value={8} onChange={() => {}} format={(n) => `${n}×`} />);
    expect(screen.getByRole("button", { name: "8×" })).toHaveAttribute("aria-pressed", "true");
    unmount();
    render(<ToggleGroup label="Segments" choices={[4, 8]} value={8} onChange={() => {}} />);
    expect(screen.getByRole("button", { name: "4" })).toHaveAttribute("aria-pressed", "false");
  });

  test("hands back the value that was chosen, as the type it has, not as text", async () => {
    const onChange = jest.fn();
    render(<ToggleGroup label="Segments" choices={[4, 8, 16]} value={8} onChange={onChange} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "16" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(16);
  });

  test("hands back the value of a choice that has a label of its own", async () => {
    const onChange = jest.fn();
    render(<ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={onChange} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Match system" }));
    expect(onChange).toHaveBeenCalledWith("system");
  });

  test("calls back for the button that is on already: a click cannot switch it off", async () => {
    const onChange = jest.fn();
    render(<ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={onChange} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Dark" }));
    expect(onChange).toHaveBeenCalledWith("dark");
    expect(pressed(screen.getByRole("group"))).toEqual(["Dark"]);
  });

  test("works with the keyboard as any buttons do: Tab to one, Space or Enter to choose it", async () => {
    const onChange = jest.fn();
    const user = userEvent.setup();
    render(<ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={onChange} />);
    await user.tab();
    expect(screen.getByRole("button", { name: "Dark" })).toHaveFocus();
    await user.tab();
    await user.keyboard(" ");
    expect(onChange).toHaveBeenLastCalledWith("light");
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith("system");
  });

  test("follows what it is given: the button that is on moves when the value does", async () => {
    function Harness() {
      const [value, setValue] = useState("dark");
      return <ToggleGroup label="Theme" choices={THEMES} value={value} onChange={setValue} />;
    }
    render(<Harness />);
    const group = screen.getByRole("group", { name: "Theme" });
    await userEvent.setup().click(screen.getByRole("button", { name: "Light" }));
    expect(pressed(group)).toEqual(["Light"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "Dark" }));
    expect(pressed(group)).toEqual(["Dark"]);
  });

  test("a choice may be null, which is how a group offers none", async () => {
    const onChange = jest.fn();
    const user = userEvent.setup();
    render(<ToggleGroup label="Limit" choices={[null, 2, 4]} value={null} onChange={onChange} format={(n) => (n === null ? "None" : `${n}`)} />);
    expect(pressed(screen.getByRole("group", { name: "Limit" }))).toEqual(["None"]);
    await user.click(screen.getByRole("button", { name: "4" }));
    expect(onChange).toHaveBeenLastCalledWith(4);
    await user.click(screen.getByRole("button", { name: "None" }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  test("none is on when the value is none of the choices", () => {
    render(<ToggleGroup label="Theme" choices={THEMES} value="pink" onChange={() => {}} />);
    expect(within(screen.getByRole("group")).queryAllByRole("button", { pressed: true })).toEqual([]);
  });

  test("when disabled, no button can be used and nothing is called", async () => {
    const onChange = jest.fn();
    render(<ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={onChange} disabled />);
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Light" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  test("its buttons never submit the form they are placed in", async () => {
    const submit = jest.fn((event) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={() => {}} />
      </form>
    );
    for (const button of screen.getAllByRole("button")) expect(button).toHaveAttribute("type", "button");
    await userEvent.setup().click(screen.getByRole("button", { name: "Light" }));
    expect(submit).not.toHaveBeenCalled();
  });

  test("is described by the text it is told of, which a screen reader reads with the name", () => {
    render(
      <div>
        <ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={() => {}} describedBy="why" />
        <p id="why">Dark rests the eyes at night.</p>
      </div>
    );
    expect(screen.getByRole("group", { name: "Theme" })).toHaveAccessibleDescription("Dark rests the eyes at night.");
  });

  test("has no description unless it is told of one", () => {
    render(<ToggleGroup label="Theme" choices={THEMES} value="dark" onChange={() => {}} />);
    expect(screen.getByRole("group", { name: "Theme" })).not.toHaveAttribute("aria-describedby");
  });

  test("takes a style for the group, such as the space under it", () => {
    render(<ToggleGroup label="Segments" choices={[4]} value={4} onChange={() => {}} style={{ marginBottom: 20 }} />);
    expect(screen.getByRole("group", { name: "Segments" })).toHaveStyle({ marginBottom: "20px", display: "flex" });
  });
});
