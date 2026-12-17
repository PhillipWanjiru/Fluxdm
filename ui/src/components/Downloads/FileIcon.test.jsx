import React from "react";
import { render, screen } from "@testing-library/react";
import FileIcon from "./FileIcon";

describe("FileIcon", () => {
  test.each([
    ["iso", "ISO"],
    ["archive", "ZIP"],
    ["video", "VID"],
    ["audio", "AUD"],
    ["pdf", "PDF"],
    ["default", "FILE"],
  ])("a %s file is shown as %s", (type, label) => {
    render(<FileIcon type={type} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  test.each([undefined, "", "exe", "constructor", "__proto__", null])("a kind of %j, which no icon is made for, is shown as FILE", (type) => {
    render(<FileIcon type={type} />);
    expect(screen.getByText("FILE")).toBeInTheDocument();
  });
});
