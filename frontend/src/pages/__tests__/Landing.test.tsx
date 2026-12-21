import { describe, expect, it, vi } from "vitest";
import { render, screen } from "../../test/utils";
import Landing from "../Landing";
import { useAssetsWithHealth } from "../../hooks/useAssets";
import { useBridges } from "../../hooks/useBridges";

vi.mock("../../hooks/useAssets", () => ({
  useAssetsWithHealth: vi.fn(),
}));

vi.mock("../../hooks/useBridges", () => ({
  useBridges: vi.fn(),
}));

function mockData(loading = false) {
  vi.mocked(useAssetsWithHealth).mockReturnValue({
    data: loading
      ? undefined
      : [
          { symbol: "USDC", name: "USD Coin", health: { overallScore: 90 } },
          { symbol: "EURC", name: "Euro Coin", health: { overallScore: 80 } },
        ],
    isLoading: loading,
  } as ReturnType<typeof useAssetsWithHealth>);
  vi.mocked(useBridges).mockReturnValue({
    data: loading ? undefined : { bridges: [{ name: "Allbridge" }] },
    isLoading: loading,
  } as ReturnType<typeof useBridges>);
}

describe("Landing page", () => {
  it("renders the hero, feature cards, and primary calls to action", () => {
    mockData();
    render(<Landing />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Real-Time Bridge Monitoring");
    expect(screen.getByRole("heading", { name: "Real-Time Health Scores" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open Dashboard/i })).toHaveAttribute("href", "/dashboard");
    expect(screen.getByRole("link", { name: /Launch App/i })).toHaveAttribute("href", "/dashboard");
  });

  it("formats live stats and shows placeholders while loading", () => {
    mockData(true);
    const { unmount } = render(<Landing />);
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    unmount();

    mockData(false);
    render(<Landing />);
    expect(screen.getByText("Assets Monitored")).toBeInTheDocument();
    expect(screen.getAllByText("2").length).toBeGreaterThan(0);
    expect(screen.getByText("85")).toBeInTheDocument();
    expect(screen.getByText("/100")).toBeInTheDocument();
  });

  it("routes dashboard navigation and keeps a single top-level heading", () => {
    mockData();
    render(<Landing />);
    const dashboardLinks = screen.getAllByRole("link", { name: /Dashboard|Open Dashboard|Launch App|Open the Dashboard/i });
    expect(dashboardLinks.some((link) => link.getAttribute("href") === "/dashboard")).toBe(true);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "View on GitHub" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
  });
});
