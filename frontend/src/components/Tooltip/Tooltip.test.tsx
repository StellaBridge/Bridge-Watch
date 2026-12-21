import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Tooltip from "./Tooltip";
import ChartTooltip from "./ChartTooltip";

describe("Tooltip", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the tooltip content after hovering the trigger", async () => {
    render(
      <Tooltip content="Helpful info" aria-label="Helpful info">
        <span>Trigger</span>
      </Tooltip>
    );

    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    fireEvent.mouseEnter(screen.getByText("Trigger"));
    await vi.advanceTimersByTimeAsync(300);

    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    expect(screen.getByText("Helpful info")).toBeInTheDocument();
  });

  it("shows on keyboard focus and sets aria-describedby on the trigger", async () => {
    render(
      <Tooltip content="Focus info">
        <button>Focusable trigger</button>
      </Tooltip>
    );

    const trigger = screen.getByText("Focusable trigger").closest("span")!;
    fireEvent.focus(screen.getByText("Focusable trigger"));
    await vi.advanceTimersByTimeAsync(300);

    const tooltip = screen.getByRole("tooltip");
    expect(trigger).toHaveAttribute("aria-describedby", tooltip.id);
  });

  it("closes when Escape is pressed", async () => {
    render(
      <Tooltip content="Escapable">
        <span>Trigger</span>
      </Tooltip>
    );

    fireEvent.mouseEnter(screen.getByText("Trigger"));
    await vi.advanceTimersByTimeAsync(300);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByText("Trigger"), { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("never shows when disabled", async () => {
    render(
      <Tooltip content="Disabled tip" disabled>
        <span>Trigger</span>
      </Tooltip>
    );
    fireEvent.mouseEnter(screen.getByText("Trigger"));
    await vi.advanceTimersByTimeAsync(500);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});

describe("ChartTooltip", () => {
  it("renders nothing when inactive or payload is empty", () => {
    const { container, rerender } = render(<ChartTooltip active={false} payload={[]} />);
    expect(container.firstChild).toBeNull();

    rerender(<ChartTooltip active payload={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("formats numeric values with the default formatter", () => {
    render(
      <ChartTooltip
        active
        label="2024-01-01"
        payload={[{ name: "Volume", value: 1234567.891 }]}
      />
    );
    expect(screen.getByText("Volume")).toBeInTheDocument();
    expect(screen.getByText("1,234,567.891")).toBeInTheDocument();
  });

  it("applies a custom formatter and labelFormatter when provided", () => {
    render(
      <ChartTooltip
        active
        label="raw-label"
        payload={[{ name: "Fee", value: 42 }]}
        formatter={(value) => `$${value}`}
        labelFormatter={(label) => `Date: ${label}`}
      />
    );
    expect(screen.getByText("Date: raw-label")).toBeInTheDocument();
    expect(screen.getByText("$42")).toBeInTheDocument();
  });

  it("is exposed via role=tooltip", () => {
    render(<ChartTooltip active payload={[{ name: "X", value: 1 }]} />);
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
  });
});
