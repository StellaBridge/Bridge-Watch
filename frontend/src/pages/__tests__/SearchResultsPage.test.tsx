import { describe, expect, it, vi, beforeEach } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SearchResultsPage from "../SearchResultsPage";
import { searchIndexed, type IndexedSearchResult } from "../../services/api";

vi.mock("../../services/api", () => ({
  searchIndexed: vi.fn(),
}));

function result(
  id: string,
  type: IndexedSearchResult["type"],
  title: string,
): IndexedSearchResult {
  return {
    id,
    type,
    title,
    description: `${title} description`,
    relevanceScore: 10,
    highlights: [],
    metadata: {},
  };
}

function renderSearch(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <SearchResultsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(searchIndexed).mockReset();
});

describe("SearchResultsPage", () => {
  it("reads q from the URL and shows categorized results", async () => {
    vi.mocked(searchIndexed).mockResolvedValue({
      success: true,
      data: {
        results: [
          result("a1", "asset", "USDC"),
          result("b1", "bridge", "Wormhole"),
          result("t1", "incident", "Outage"),
        ],
        total: 3,
      },
    });
    renderSearch("/search?q=usd");
    expect((await screen.findAllByText((_, el) => el?.textContent === "USDC")).length).toBeGreaterThan(0);
    expect(screen.getAllByText((_, el) => el?.textContent === "Wormhole").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /Assets/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Bridges/ })).toBeInTheDocument();
    expect(searchIndexed).toHaveBeenCalledWith("usd", 200);
  });

  it("switches category tabs", async () => {
    const user = userEvent.setup();
    vi.mocked(searchIndexed).mockResolvedValue({
      success: true,
      data: {
        results: [result("a1", "asset", "USDC"), result("b1", "bridge", "Wormhole")],
        total: 2,
      },
    });
    renderSearch("/search?q=bridge");
    expect((await screen.findAllByText((_, el) => el?.textContent === "USDC")).length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: /Bridges/ }));
    expect(screen.getAllByText((_, el) => el?.textContent === "Wormhole").length).toBeGreaterThan(0);
    expect(screen.queryAllByText((_, el) => el?.textContent === "USDC")).toHaveLength(0);
  });

  it("paginates large result sets", async () => {
    const user = userEvent.setup();
    const results = Array.from({ length: 21 }, (_, i) =>
      result(`a${i}`, "asset", `Asset ${String(i).padStart(2, "0")}`),
    );
    vi.mocked(searchIndexed).mockResolvedValue({
      success: true,
      data: { results, total: results.length },
    });
    renderSearch("/search?q=asset");
    expect((await screen.findAllByText((_, el) => el?.textContent === "Asset 00")).length).toBeGreaterThan(0);
    expect(screen.queryAllByText((_, el) => el?.textContent === "Asset 20")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "2" }));
    expect((await screen.findAllByText((_, el) => el?.textContent === "Asset 20")).length).toBeGreaterThan(0);
  });

  it("shows the empty state and search tips", async () => {
    vi.mocked(searchIndexed).mockResolvedValue({
      success: true,
      data: { results: [], total: 0 },
    });
    renderSearch("/search?q=zzzz");
    expect(await screen.findByText(/No results for/)).toBeInTheDocument();
    expect(screen.getByText(/Try adjusting your search term/)).toBeInTheDocument();
  });

  it("shows an error when search fails", async () => {
    vi.mocked(searchIndexed).mockRejectedValue(new Error("search down"));
    renderSearch("/search?q=usd");
    await waitFor(() => {
      expect(screen.getByText("Search failed. Please try again.")).toBeInTheDocument();
    });
  });
});
