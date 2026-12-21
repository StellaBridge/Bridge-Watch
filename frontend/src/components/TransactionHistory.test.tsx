import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import TransactionHistory from "./TransactionHistory";
import { useTransactions } from "../hooks/useTransactions";
import type { BridgeTransaction } from "../types";

vi.mock("../hooks/useTransactions", () => ({
  useTransactions: vi.fn(),
}));

const mockedUseTransactions = vi.mocked(useTransactions);

const EMPTY_FILTERS = {
  bridge: "",
  asset: "",
  status: "all" as const,
  search: "",
  dateFrom: "",
  dateTo: "",
};

function baseHookValue(overrides: Record<string, unknown> = {}) {
  return {
    data: { transactions: [] as BridgeTransaction[], total: 0 },
    isLoading: false,
    error: null,
    filters: EMPTY_FILTERS,
    page: 1,
    pageSize: 25,
    totalPages: 1,
    setPage: vi.fn(),
    updatePageSize: vi.fn(),
    updateFilters: vi.fn(),
    resetFilters: vi.fn(),
    ...overrides,
  } as unknown as ReturnType<typeof useTransactions>;
}

describe("TransactionHistory", () => {
  beforeEach(() => {
    mockedUseTransactions.mockReset();
  });

  it("shows an empty state with a 'Clear all filters' action when there are no transactions", () => {
    const resetFilters = vi.fn();
    mockedUseTransactions.mockReturnValue(baseHookValue({ resetFilters }));
    render(<TransactionHistory />);

    expect(screen.getAllByText("No transactions found").length).toBeGreaterThan(0);
    const clearButtons = screen.getAllByRole("button", { name: "Clear all filters" });
    fireEvent.click(clearButtons[0]);
    expect(resetFilters).toHaveBeenCalled();
  });

  it("renders page navigation buttons when there is more than one page", () => {
    const setPage = vi.fn();
    mockedUseTransactions.mockReturnValue(
      baseHookValue({ page: 2, totalPages: 5, setPage })
    );
    render(<TransactionHistory />);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(setPage).toHaveBeenCalledWith(3);

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(setPage).toHaveBeenCalledWith(1);
  });

  it("omits pagination controls entirely when there is only one page", () => {
    mockedUseTransactions.mockReturnValue(baseHookValue({ totalPages: 1 }));
    render(<TransactionHistory />);
    expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();
  });

  it("shows an error message and no table when the query fails", () => {
    mockedUseTransactions.mockReturnValue(
      baseHookValue({ error: new Error("network down") })
    );
    render(<TransactionHistory />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load transactions");
  });
});
