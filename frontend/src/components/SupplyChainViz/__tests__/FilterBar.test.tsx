import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import FilterBar from "../FilterBar";

function renderBar(overrides: Partial<React.ComponentProps<typeof FilterBar>> = {}) {
  const onToggleAsset = vi.fn();
  const onClearFilters = vi.fn();
  const onZoomIn = vi.fn();
  const onZoomOut = vi.fn();
  const onResetView = vi.fn();
  render(
    <FilterBar
      activeAssets={new Set()}
      onToggleAsset={onToggleAsset}
      onClearFilters={onClearFilters}
      onZoomIn={onZoomIn}
      onZoomOut={onZoomOut}
      onResetView={onResetView}
      zoomLevel={1}
      {...overrides}
    />
  );
  return { onToggleAsset, onClearFilters, onZoomIn, onZoomOut, onResetView };
}

describe("FilterBar", () => {
  it("renders every supported asset as a toggle and marks all active with no filter", () => {
    renderBar();
    ["USDC", "USDT", "WBTC", "WETH", "XLM"].forEach((asset) => {
      expect(screen.getByRole("button", { name: asset })).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("marks only the filtered assets as pressed when a filter is active", () => {
    renderBar({ activeAssets: new Set(["USDC"]) });
    expect(screen.getByRole("button", { name: "USDC" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "USDT" })).toHaveAttribute("aria-pressed", "false");
  });

  it("calls onToggleAsset with the clicked asset symbol", () => {
    const { onToggleAsset } = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "WBTC" }));
    expect(onToggleAsset).toHaveBeenCalledWith("WBTC");
  });

  it("shows a Clear button only when a partial filter is active", () => {
    renderBar();
    expect(screen.queryByText("Clear")).not.toBeInTheDocument();

    renderBar({ activeAssets: new Set(["USDC"]) });
    expect(screen.getByText("Clear")).toBeInTheDocument();
  });

  it("calls onClearFilters when Clear is clicked", () => {
    const { onClearFilters } = renderBar({ activeAssets: new Set(["USDC"]) });
    fireEvent.click(screen.getByText("Clear"));
    expect(onClearFilters).toHaveBeenCalled();
  });

  it("wires zoom in, zoom out, and reset callbacks, and formats the zoom level", () => {
    const { onZoomIn, onZoomOut, onResetView } = renderBar({ zoomLevel: 1.5 });
    expect(screen.getByText("150%")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(onZoomIn).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(onZoomOut).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
    expect(onResetView).toHaveBeenCalled();
  });
});
