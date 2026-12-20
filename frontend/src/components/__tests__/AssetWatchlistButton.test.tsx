import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { AssetWatchlistButton } from "../AssetWatchlistButton";
import { WatchlistProvider } from "../../hooks/useWatchlist";

describe("AssetWatchlistButton", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("toggles an asset and persists the watchlist state", () => {
    render(
      <WatchlistProvider>
        <AssetWatchlistButton symbol="USDC" />
      </WatchlistProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add USDC to Watchlist" }));

    expect(screen.getByRole("button", { name: "Remove USDC from Watchlist" })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("bridgewatch.watchlists.v1") ?? "{}").lists[0].assets).toEqual([
      "USDC",
    ]);
  });

  it("renders a filled state for a persisted watchlisted asset", () => {
    window.localStorage.setItem(
      "bridgewatch.watchlists.v1",
      JSON.stringify({ activeListId: "default", lists: [{ id: "default", name: "Default", assets: ["XLM"] }] }),
    );

    render(
      <WatchlistProvider>
        <AssetWatchlistButton symbol="XLM" />
      </WatchlistProvider>,
    );

    expect(screen.getByRole("button", { name: "Remove XLM from Watchlist" })).toBeInTheDocument();
  });
});
