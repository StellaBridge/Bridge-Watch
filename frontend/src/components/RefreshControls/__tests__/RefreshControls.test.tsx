import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import AutoRefreshToggle from "../AutoRefreshToggle";
import RefreshButton from "../RefreshButton";
import RefreshSettingsPanel from "../RefreshSettingsPanel";
import type { RefreshTarget } from "../../../hooks/useRefreshControls";

describe("AutoRefreshToggle", () => {
  it("reflects the checked prop", () => {
    render(<AutoRefreshToggle checked onChange={vi.fn()} />);
    expect(screen.getByRole("checkbox")).toBeChecked();
  });

  it("calls onChange with the new value when toggled", () => {
    const onChange = vi.fn();
    render(<AutoRefreshToggle checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("RefreshButton", () => {
  it("calls onRefresh when clicked", () => {
    const onRefresh = vi.fn();
    render(<RefreshButton onRefresh={onRefresh} isRefreshing={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Refresh data" }));
    expect(onRefresh).toHaveBeenCalled();
  });

  it("disables itself and shows a refreshing label while isRefreshing is true", () => {
    render(<RefreshButton onRefresh={vi.fn()} isRefreshing />);
    const button = screen.getByRole("button", { name: "Refresh data" });
    expect(button).toBeDisabled();
    expect(screen.getByText("Refreshing...")).toBeInTheDocument();
  });

  it("disables itself when disabled is passed explicitly", () => {
    render(<RefreshButton onRefresh={vi.fn()} isRefreshing={false} disabled />);
    expect(screen.getByRole("button", { name: "Refresh data" })).toBeDisabled();
  });
});

describe("RefreshSettingsPanel", () => {
  const targets: RefreshTarget[] = [
    { id: "a", label: "Bridges" },
    { id: "b", label: "Chains" },
  ];

  it("calls onRefreshIntervalChange with the numeric interval when changed", () => {
    const onRefreshIntervalChange = vi.fn();
    render(
      <RefreshSettingsPanel
        refreshIntervalMs={30_000}
        onRefreshIntervalChange={onRefreshIntervalChange}
        refreshOnFocus
        onRefreshOnFocusChange={vi.fn()}
        targets={targets}
        selectedTargetIds={["a", "b"]}
        onSelectedTargetIdsChange={vi.fn()}
      />
    );

    fireEvent.change(screen.getByDisplayValue("30s"), { target: { value: "300000" } });
    expect(onRefreshIntervalChange).toHaveBeenCalledWith(300_000);
  });

  it("toggles a single target without affecting the others", () => {
    const onSelectedTargetIdsChange = vi.fn();
    render(
      <RefreshSettingsPanel
        refreshIntervalMs={30_000}
        onRefreshIntervalChange={vi.fn()}
        refreshOnFocus
        onRefreshOnFocusChange={vi.fn()}
        targets={targets}
        selectedTargetIds={["a", "b"]}
        onSelectedTargetIdsChange={onSelectedTargetIdsChange}
      />
    );

    fireEvent.click(screen.getByLabelText("Bridges"));
    expect(onSelectedTargetIdsChange).toHaveBeenCalledWith(["b"]);
  });

  it("marks 'Refresh all' as checked only when every target is selected", () => {
    const { rerender } = render(
      <RefreshSettingsPanel
        refreshIntervalMs={30_000}
        onRefreshIntervalChange={vi.fn()}
        refreshOnFocus
        onRefreshOnFocusChange={vi.fn()}
        targets={targets}
        selectedTargetIds={["a"]}
        onSelectedTargetIdsChange={vi.fn()}
      />
    );
    expect(screen.getByLabelText("Refresh all")).not.toBeChecked();

    rerender(
      <RefreshSettingsPanel
        refreshIntervalMs={30_000}
        onRefreshIntervalChange={vi.fn()}
        refreshOnFocus
        onRefreshOnFocusChange={vi.fn()}
        targets={targets}
        selectedTargetIds={["a", "b"]}
        onSelectedTargetIdsChange={vi.fn()}
      />
    );
    expect(screen.getByLabelText("Refresh all")).toBeChecked();
  });
});
