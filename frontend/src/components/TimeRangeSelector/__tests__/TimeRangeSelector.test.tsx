import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, afterEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import TimeRangeSelector from "../TimeRangeSelector";
import { TimeRangeProvider } from "../../../hooks/useTimeRange";

function renderSelector(chartId = "chart-1") {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <TimeRangeProvider>
        <TimeRangeSelector chartId={chartId} />
      </TimeRangeProvider>
    </MemoryRouter>
  );
}

describe("TimeRangeSelector", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("renders every preset as a toggle button", () => {
    renderSelector();
    ["1H", "24H", "7D", "30D", "1Y"].forEach((label) => {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    });
  });

  it("marks the active preset as pressed and updates the active label", () => {
    renderSelector();
    const sevenDay = screen.getByRole("button", { name: "7D" });
    fireEvent.click(sevenDay);

    expect(sevenDay).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Active: 7D/)).toBeInTheDocument();
  });

  it("toggles the custom range picker when Custom range is clicked", () => {
    renderSelector();
    const toggle = screen.getByRole("button", { name: "Custom range" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Hide custom" })).toBeInTheDocument();
  });

  it("clears the active selection when Clear selection is clicked", () => {
    renderSelector();
    fireEvent.click(screen.getByRole("button", { name: "24H" }));
    expect(screen.getByText(/Active: 24H/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.getByText(/Active: All time/)).toBeInTheDocument();
  });

  it("scopes selection per chart when apply-globally is unchecked", () => {
    renderSelector("chart-1");
    fireEvent.click(screen.getByLabelText("Apply to all charts"));
    fireEvent.click(screen.getByRole("button", { name: "1H" }));

    expect(screen.getByText("Chart scope: This chart only")).toBeInTheDocument();
  });
});
