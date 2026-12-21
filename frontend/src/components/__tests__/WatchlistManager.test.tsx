import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WatchlistManager } from "../WatchlistManager";
import { useWatchlist } from "../../hooks/useWatchlist";

vi.mock("../../hooks/useWatchlist", () => ({
  useWatchlist: vi.fn(),
}));

const mockUseWatchlist = vi.mocked(useWatchlist);

describe("WatchlistManager (#1931)", () => {
  const createWatchlist = vi.fn();
  const renameWatchlist = vi.fn();
  const deleteWatchlist = vi.fn();
  const setActiveWatchlist = vi.fn();
  const importWatchlists = vi.fn();

  function setupMock(
    watchlists = [
      { id: "default", name: "Default", assets: ["USDC", "XLM"] },
      { id: "bridges", name: "Top Bridges", assets: [] },
    ],
    activeListId = "default"
  ) {
    mockUseWatchlist.mockReturnValue({
      watchlists,
      activeWatchlist: watchlists.find((w) => w.id === activeListId),
      activeListId,
      activeSymbols: [],
      addAsset: vi.fn(),
      removeAsset: vi.fn(),
      toggleAsset: vi.fn(),
      isWatched: vi.fn(),
      createWatchlist,
      renameWatchlist,
      deleteWatchlist,
      setActiveWatchlist,
      importWatchlists,
      exportWatchlists: vi.fn(),
      reorderAssets: vi.fn(),
    } as unknown as ReturnType<typeof useWatchlist>);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    setupMock();
    vi.spyOn(window, "alert").mockImplementation(() => {});
  });

  it("renders watchlists, active badge, and item counts", () => {
    render(<WatchlistManager />);

    expect(screen.getByText("Default")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("2 items")).toBeInTheDocument();
    expect(screen.getByText("Top Bridges")).toBeInTheDocument();
    expect(screen.getByText("0 items")).toBeInTheDocument();
  });

  it("creates a new watchlist and clears input", () => {
    render(<WatchlistManager />);

    const input = screen.getByPlaceholderText("New watchlist name...");
    const createBtn = screen.getByRole("button", { name: "Create" });
    expect(createBtn).toBeDisabled();

    fireEvent.change(input, { target: { value: "  Stablecoins  " } });
    expect(createBtn).toBeEnabled();
    fireEvent.click(createBtn);

    expect(createWatchlist).toHaveBeenCalledWith("Stablecoins");
    expect(input).toHaveValue("");
  });

  it("renames a watchlist and supports canceling", () => {
    render(<WatchlistManager />);

    const renameButtons = screen.getAllByRole("button", { name: "Rename" });
    fireEvent.click(renameButtons[0]);

    const editInput = screen.getByDisplayValue("Default");
    fireEvent.change(editInput, { target: { value: "Core Assets" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(renameWatchlist).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0]);
    fireEvent.change(screen.getByDisplayValue("Default"), { target: { value: "Core Assets" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(renameWatchlist).toHaveBeenCalledWith("default", "Core Assets");
  });

  it("switches active watchlist and deletes non-last watchlists", () => {
    render(<WatchlistManager />);

    fireEvent.click(screen.getByRole("button", { name: "Set Active" }));
    expect(setActiveWatchlist).toHaveBeenCalledWith("bridges");

    const deleteButtons = screen.getAllByRole("button", { name: "Delete" });
    fireEvent.click(deleteButtons[1]);
    expect(deleteWatchlist).toHaveBeenCalledWith("bridges");
  });

  it("hides delete button when only one watchlist exists", () => {
    setupMock([{ id: "default", name: "Default", assets: [] }], "default");
    render(<WatchlistManager />);

    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
  });

  it("imports watchlists JSON and alerts on success or failure", () => {
    importWatchlists.mockReturnValueOnce(true).mockReturnValueOnce(false);
    render(<WatchlistManager />);

    const textarea = screen.getByPlaceholderText(/Paste JSON data here/i);
    fireEvent.change(textarea, { target: { value: '[{"name":"My List","assets":["XLM"]}]' } });
    fireEvent.click(screen.getByRole("button", { name: "Import JSON" }));

    expect(importWatchlists).toHaveBeenCalledWith('[{"name":"My List","assets":["XLM"]}]');
    expect(window.alert).toHaveBeenCalledWith("Watchlists imported successfully!");
    expect(textarea).toHaveValue("");

    fireEvent.change(textarea, { target: { value: "invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "Import JSON" }));
    expect(window.alert).toHaveBeenCalledWith("Failed to import: Invalid JSON format");
  });
});
