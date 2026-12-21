import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import TransactionFilters from "./TransactionFilters";
import type { TransactionFilters as Filters } from "../types";

const EMPTY_FILTERS: Filters = {
  bridge: "",
  asset: "",
  status: "all",
  search: "",
  dateFrom: "",
  dateTo: "",
};

function renderFilters(filters: Filters = EMPTY_FILTERS) {
  const onFilterChange = vi.fn();
  const onReset = vi.fn();
  const onExport = vi.fn();
  render(
    <TransactionFilters
      filters={filters}
      onFilterChange={onFilterChange}
      onReset={onReset}
      onExport={onExport}
    />
  );
  return { onFilterChange, onReset, onExport };
}

describe("TransactionFilters", () => {
  it("emits a filter update for the bridge select", () => {
    const { onFilterChange } = renderFilters();
    fireEvent.change(screen.getByLabelText("Filter by bridge"), { target: { value: "Wormhole" } });
    expect(onFilterChange).toHaveBeenCalledWith({ bridge: "Wormhole" });
  });

  it("emits a filter update for the status select", () => {
    const { onFilterChange } = renderFilters();
    fireEvent.change(screen.getByLabelText("Filter by status"), { target: { value: "failed" } });
    expect(onFilterChange).toHaveBeenCalledWith({ status: "failed" });
  });

  it("emits a filter update for the asset select", () => {
    const { onFilterChange } = renderFilters();
    fireEvent.change(screen.getByLabelText("Filter by asset"), { target: { value: "XLM" } });
    expect(onFilterChange).toHaveBeenCalledWith({ asset: "XLM" });
  });

  it("emits date range updates", () => {
    const { onFilterChange } = renderFilters();
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2024-01-01" } });
    expect(onFilterChange).toHaveBeenCalledWith({ dateFrom: "2024-01-01" });

    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2024-02-01" } });
    expect(onFilterChange).toHaveBeenCalledWith({ dateTo: "2024-02-01" });
  });

  it("only shows 'Clear all filters' when a filter is active, and wires it to onReset", () => {
    const { rerender } = render(
      <TransactionFilters filters={EMPTY_FILTERS} onFilterChange={vi.fn()} onReset={vi.fn()} onExport={vi.fn()} />
    );
    expect(screen.queryByTestId("clear-all-filters-btn")).not.toBeInTheDocument();

    const onReset = vi.fn();
    rerender(
      <TransactionFilters
        filters={{ ...EMPTY_FILTERS, bridge: "Circle" }}
        onFilterChange={vi.fn()}
        onReset={onReset}
        onExport={vi.fn()}
      />
    );
    const clearBtn = screen.getByTestId("clear-all-filters-btn");
    fireEvent.click(clearBtn);
    expect(onReset).toHaveBeenCalled();
  });

  it("calls onExport when Export CSV is clicked", () => {
    const { onExport } = renderFilters();
    fireEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
    expect(onExport).toHaveBeenCalled();
  });
});
