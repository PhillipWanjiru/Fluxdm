import React, { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ScheduleFields, { SCHEDULER_LOOK } from "./ScheduleFields";
import { validateWhen } from "../../model/tasks";
import { browserZone, formatWhen, resolveLocal, wallClock, zoneChoices } from "../../model/zones";

/* 12:00 UTC on 5 November 2026: 15:00 in Nairobi, 07:00 in New York. */
const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);
const now = () => NOW;

/* A zone that is not the computer's, whichever computer this runs on. */
const away = browserZone() === "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo";

/* A time that is after NOW on the clocks of any zone, the computer's or another: no clock is more than 14 hours ahead
 * of UTC or 12 behind it, and this is noon on the 8th, three days on. */
const LATER = "2026-11-08T12:00";

/* Holds what the parent of the fields holds, and says what is wrong when `showProblems`. */
function Harness({ start = {}, onChange = () => {}, showProblems = false, ...rest }) {
  const [state, setState] = useState({ when: "", zone: browserZone(), repeat: "0", ...start });
  const change = (patch) => {
    onChange(patch);
    setState((before) => ({ ...before, ...patch }));
  };
  const problem = showProblems ? validateWhen({ when: state.when, zone: state.zone, nowMs: now() }) : null;
  return (
    <div>
      <ScheduleFields idPrefix="t" {...state} onChange={change} problem={problem} now={now} {...rest} />
    </div>
  );
}

const whenField = () => screen.getByLabelText("START AT");
const zoneField = () => screen.getByLabelText("TIME ZONE");
const repeatField = () => screen.getByLabelText("REPEAT");
const typeTime = (text) => fireEvent.change(whenField(), { target: { value: text } });
const WHOLE_DAYS = "A repeat of whole days keeps this clock time when the clocks change.";

describe("the three fields", () => {
  test("ask when, on the clocks of which time zone, and how often, each under its own label", () => {
    render(<Harness />);
    expect(whenField()).toHaveAttribute("type", "datetime-local");
    expect(zoneField().tagName).toBe("SELECT");
    expect(repeatField().tagName).toBe("SELECT");
    expect(within(repeatField()).getAllByRole("option").map((o) => o.textContent)).toEqual(["Once", "Every day", "Every week"]);
  });

  test("keep their ids apart from another set on the same page, by the prefix", () => {
    render(
      <div>
        <ScheduleFields idPrefix="first" when="" zone={browserZone()} repeat="0" onChange={() => {}} now={now} />
        <ScheduleFields idPrefix="second" when="" zone={browserZone()} repeat="0" onChange={() => {}} now={now} />
      </div>
    );
    expect(screen.getAllByLabelText("START AT").map((el) => el.id)).toEqual(["first-when", "second-when"]);
    expect(screen.getAllByLabelText("TIME ZONE").map((el) => el.id)).toEqual(["first-zone", "second-zone"]);
    expect(screen.getAllByLabelText("REPEAT").map((el) => el.id)).toEqual(["first-repeat", "second-repeat"]);
  });

  test("report what changed, and only that", async () => {
    const onChange = jest.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);

    typeTime("2026-11-06T02:00");
    await user.selectOptions(zoneField(), away);
    await user.selectOptions(repeatField(), "Every day");

    expect(onChange.mock.calls).toEqual([[{ when: "2026-11-06T02:00" }], [{ zone: away }], [{ repeat: "86400" }]]);
    expect(whenField()).toHaveValue("2026-11-06T02:00");
    expect(zoneField()).toHaveValue(away);
    expect(repeatField()).toHaveValue("86400");
  });

  test("a task that is being made cannot have its time, zone or repeat changed under it", () => {
    render(<Harness busy />);
    expect(whenField()).toBeDisabled();
    expect(zoneField()).toBeDisabled();
    expect(repeatField()).toBeDisabled();
  });

  test("and they can be changed when it is not", () => {
    render(<Harness />);
    expect(whenField()).toBeEnabled();
    expect(zoneField()).toBeEnabled();
    expect(repeatField()).toBeEnabled();
  });
});

describe("the time zone", () => {
  test("is the computer's to begin with, offered first and apart from the rest", () => {
    render(<Harness />);
    expect(zoneField()).toHaveValue(browserZone());

    const here = within(screen.getByRole("group", { name: "This computer" })).getAllByRole("option");
    expect(here.map((o) => o.textContent)).toEqual([browserZone()]);

    const all = within(screen.getByRole("group", { name: "All time zones" })).getAllByRole("option");
    expect(all.map((o) => o.textContent)).not.toContain(browserZone());
    expect(all.map((o) => o.textContent)).toEqual(zoneChoices(browserZone()).filter((name) => name !== browserZone()));
  });

  test("is a list with every zone once, in order, and UTC among them", () => {
    render(<Harness />);
    const names = within(zoneField()).getAllByRole("option").map((o) => o.textContent);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBeGreaterThan(300);
    expect(names).toContain("UTC");
    expect(names).toContain("Africa/Nairobi");
    expect(names).toContain("America/New_York");
    const rest = names.slice(1);
    expect(rest).toEqual([...rest].sort());
  });

  test("is the one the parent holds, and not the computer's, when the parent holds another", () => {
    render(<Harness start={{ zone: "Africa/Nairobi" }} />);
    expect(zoneField()).toHaveValue("Africa/Nairobi");
  });
});

describe("the earliest time offered", () => {
  test("is now on the clocks of the zone, so the picker rules out what the form would refuse", () => {
    const { rerender } = render(<Harness start={{ zone: "Africa/Nairobi" }} />);
    expect(whenField()).toHaveAttribute("min", "2026-11-05T15:00");

    rerender(<Harness key="ny" start={{ zone: "America/New_York" }} />);
    expect(whenField()).toHaveAttribute("min", "2026-11-05T07:00");
  });

  test("moves when another zone is chosen", async () => {
    const user = userEvent.setup();
    render(<Harness start={{ zone: "Africa/Nairobi" }} />);
    await user.selectOptions(zoneField(), "Asia/Tokyo");
    expect(whenField()).toHaveAttribute("min", "2026-11-05T21:00");
  });

  test("is now on the computer's clocks when the zone is not one the browser knows", () => {
    render(<Harness start={{ zone: "Mars/Olympus_Mons" }} />);
    expect(whenField()).toHaveAttribute("min", wallClock(NOW, browserZone()));
  });
});

describe("what is said under the time", () => {
  test("nothing, when the time is in the computer's own zone and is fine", () => {
    render(<Harness start={{ when: LATER }} showProblems />);
    expect(whenField()).toHaveAccessibleDescription("");
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
  });

  test("what the time is here, when it is read on the clocks of another zone", () => {
    render(<Harness start={{ when: LATER, zone: away }} showProblems />);
    const here = formatWhen(resolveLocal(LATER, away).secs);
    expect(whenField()).toHaveAccessibleDescription(`That is ${here} here.`);
  });

  test("follows the zone as it is changed", async () => {
    const user = userEvent.setup();
    render(<Harness start={{ when: LATER }} showProblems />);
    expect(whenField()).toHaveAccessibleDescription("");

    await user.selectOptions(zoneField(), away);
    expect(whenField()).toHaveAccessibleDescription(`That is ${formatWhen(resolveLocal(LATER, away).secs)} here.`);

    await user.selectOptions(zoneField(), browserZone());
    expect(whenField()).toHaveAccessibleDescription("");
  });

  test.each([
    ["no time has been typed yet", "", away],
    ["the clocks of the zone skip the time", "2027-03-14T02:30", "America/New_York"],
  ])("nothing about what it is here when %s, though the zone is not this computer's and no fault is shown", (_why, when, zone) => {
    render(<Harness start={{ when, zone }} />);
    expect(whenField()).toHaveAccessibleDescription("");
  });

  test("which of two it is, when the clocks go back and the time comes twice", () => {
    render(<Harness start={{ when: "2027-11-07T01:30", zone: "America/New_York" }} showProblems />);
    expect(whenField()).toHaveAccessibleDescription(/comes twice that day, when the clocks go back: the first is used\./);
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
  });

  test("what is wrong with it, and the field says so", () => {
    render(<Harness start={{ when: "2026-11-05T14:00", zone: "Africa/Nairobi" }} showProblems />);
    expect(whenField()).toHaveAttribute("aria-invalid", "true");
    expect(whenField()).toHaveAccessibleDescription("Choose a time in the future.");
    expect(zoneField()).toHaveAttribute("aria-invalid", "false");
  });

  test("that the clocks skip it, when they do", () => {
    render(<Harness start={{ when: "2027-03-14T02:30", zone: "America/New_York" }} showProblems />);
    expect(whenField()).toHaveAccessibleDescription("That time does not exist in America/New_York: the clocks skip it.");
  });

  test("nothing about the problem when the parent has not said there is one", () => {
    render(<Harness start={{ when: "2026-11-05T14:00", zone: "Africa/Nairobi" }} />);
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText("Choose a time in the future.")).not.toBeInTheDocument();
  });
});

describe("what is said under the zone", () => {
  test("that a repeat of whole days keeps its clock time, only when the repeat is one", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(zoneField()).toHaveAccessibleDescription("");

    await user.selectOptions(repeatField(), "Every day");
    expect(zoneField()).toHaveAccessibleDescription(WHOLE_DAYS);

    await user.selectOptions(repeatField(), "Every week");
    expect(zoneField()).toHaveAccessibleDescription(WHOLE_DAYS);

    await user.selectOptions(repeatField(), "Once");
    expect(zoneField()).toHaveAccessibleDescription("");
  });

  test.each([
    ["0", "nothing", ""],
    ["3600", "nothing", ""],
    ["90000", "nothing", ""],
    ["86400", "that the clock time is kept", WHOLE_DAYS],
    ["172800", "that the clock time is kept", WHOLE_DAYS],
    ["604800", "that the clock time is kept", WHOLE_DAYS],
  ])("a repeat of %s seconds says %s under the zone: only whole days keep a clock", (repeat, _says, said) => {
    /* The form offers once, every day and every week; a task made by hand can repeat every hour, and has no clock to keep. */
    render(<Harness start={{ repeat }} />);
    expect(zoneField()).toHaveAccessibleDescription(said);
  });

  test("what is wrong with the zone instead, when the parent says so", () => {
    render(<Harness start={{ zone: "Mars/Olympus_Mons", repeat: "86400" }} showProblems />);
    expect(zoneField()).toHaveAttribute("aria-invalid", "true");
    expect(zoneField()).toHaveAccessibleDescription("Choose a time zone.");
    expect(whenField()).toHaveAttribute("aria-invalid", "false");
  });
});

describe("where the look of a fault goes", () => {
  /* jsdom keeps no colour that is a variable, so a test cannot read the red of a style (DownloadItem.test.jsx reads an
   * edge for the same reason). The look is put in the place of one that says only whether it was asked for a fault, in a
   * style that jsdom keeps: a dashed edge. */
  beforeEach(() => {
    const dashedForAFault = (bad) => ({ borderStyle: bad ? "dashed" : "solid" });
    jest.spyOn(SCHEDULER_LOOK, "field").mockImplementation(dashedForAFault);
    jest.spyOn(SCHEDULER_LOOK, "hint").mockImplementation(dashedForAFault);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("it goes on what is said under the time when the time is wrong, and on neither of the others", () => {
    render(<Harness start={{ when: "2026-11-05T14:00", zone: "Africa/Nairobi", repeat: "86400" }} showProblems />);
    expect(screen.getByText("Choose a time in the future.")).toHaveStyle({ borderStyle: "dashed" });
    expect(screen.getByText(WHOLE_DAYS)).toHaveStyle({ borderStyle: "solid" });
    expect(zoneField()).toHaveStyle({ borderStyle: "solid" });
    expect(repeatField()).toHaveStyle({ borderStyle: "solid" });
  });

  test("it goes on the zone and what is said under it when the zone is wrong, and on neither of the others", () => {
    render(<Harness start={{ zone: "Mars/Olympus_Mons", repeat: "86400" }} showProblems />);
    expect(zoneField()).toHaveStyle({ borderStyle: "dashed" });
    expect(screen.getByText("Choose a time zone.")).toHaveStyle({ borderStyle: "dashed" });
    expect(repeatField()).toHaveStyle({ borderStyle: "solid" });
  });

  test("it goes on nothing when nothing is wrong", () => {
    render(<Harness start={{ when: LATER, repeat: "86400" }} showProblems />);
    expect(zoneField()).toHaveStyle({ borderStyle: "solid" });
    expect(screen.getByText(WHOLE_DAYS)).toHaveStyle({ borderStyle: "solid" });
    expect(repeatField()).toHaveStyle({ borderStyle: "solid" });
  });
});

describe("the look", () => {
  test("is the scheduler's own unless the parent passes another", () => {
    render(<Harness />);
    expect(screen.getByText("START AT")).toHaveStyle({ fontSize: "10px", letterSpacing: "1px" });
    expect(zoneField()).toHaveStyle({ fontFamily: "monospace", fontSize: "12px" });
  });

  test("is the parent's when it passes one, for labels, selects and hints alike", () => {
    const look = {
      label: { fontSize: 13, display: "block" },
      field: (bad) => ({ width: "100%", fontSize: 14, border: bad ? "2px solid red" : "1px solid grey" }),
      hint: (bad) => ({ fontSize: 8, color: bad ? "red" : "grey" }),
    };
    render(<Harness look={look} start={{ when: "2026-11-05T14:00", zone: "Africa/Nairobi" }} showProblems />);
    expect(screen.getByText("START AT")).toHaveStyle({ fontSize: "13px" });
    expect(screen.getByText("TIME ZONE")).toHaveStyle({ fontSize: "13px" });
    expect(zoneField()).toHaveStyle({ fontSize: "14px" });
    expect(screen.getByText("Choose a time in the future.")).toHaveStyle({ fontSize: "8px", color: "red" });
  });

  test("the scheduler's own marks a field that is wrong with an edge that shows without colour", () => {
    expect(SCHEDULER_LOOK.field(true).border).not.toBe(SCHEDULER_LOOK.field(false).border);
  });

  test("says what is wrong in the colour of a fault, and anything else in the dim one", () => {
    expect(SCHEDULER_LOOK.hint(true).color).toBe("var(--red)");
    expect(SCHEDULER_LOOK.hint(false).color).toBe("var(--text-dim)");
  });
});
