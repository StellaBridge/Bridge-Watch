import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "../../test/utils";
import userEvent from "@testing-library/user-event";
import Reports from "../Reports";
import { useAssetsWithHealth } from "../../hooks/useAssets";
import { useBridges } from "../../hooks/useBridges";

vi.mock("../../hooks/useAssets", () => ({
  useAssetsWithHealth: vi.fn(),
}));

vi.mock("../../hooks/useBridges", () => ({
  useBridges: vi.fn(),
}));

const refetchAssets = vi.fn();
const refetchBridges = vi.fn();

function mockReports(options?: { loading?: boolean; error?: boolean }) {
  vi.mocked(useAssetsWithHealth).mockReturnValue({
    data: options?.loading
      ? undefined
      : [
          {
            symbol: "USDC",
            name: "USD Coin",
            health: {
              overallScore: 91,
              trend: "stable",
              factors: {
                liquidityDepth: 80,
                priceStability: 85,
                bridgeUptime: 90,
                reserveBacking: 88,
              },
            },
          },
        ],
    isLoading: Boolean(options?.loading),
    isError: Boolean(options?.error),
    refetch: refetchAssets,
  } as unknown as ReturnType<typeof useAssetsWithHealth>);
  vi.mocked(useBridges).mockReturnValue({
    data: options?.loading
      ? undefined
      : {
          bridges: [
            {
              name: "Allbridge",
              status: "healthy",
              totalValueLocked: 5000,
              supplyOnStellar: 1,
              supplyOnSource: 1,
              mismatchPercentage: 0,
            },
          ],
        },
    isLoading: Boolean(options?.loading),
    refetch: refetchBridges,
  } as unknown as ReturnType<typeof useBridges>);
}

beforeEach(() => {
  refetchAssets.mockReset();
  refetchBridges.mockReset();
  mockReports();
});

describe("Reports page", () => {
  it("renders the report and asset health table", () => {
    render(<Reports />);
    expect(screen.getByRole("heading", { name: "Reports" })).toBeInTheDocument();
    expect(screen.getByText("USDC")).toBeInTheDocument();
    expect(screen.getByText("USD Coin")).toBeInTheDocument();
    expect(screen.getByText("91")).toBeInTheDocument();
  });

  it("validates the date range inputs and switches report templates", async () => {
    const user = userEvent.setup();
    render(<Reports />);
    const from = screen.getByLabelText("From");
    const to = screen.getByLabelText("To");
    expect(from).toHaveAttribute("max", (to as HTMLInputElement).value);
    expect(to).toHaveAttribute("min", (from as HTMLInputElement).value);
    await user.click(screen.getByRole("button", { name: /Asset Health Detail/i }));
    expect(screen.getByRole("button", { name: /Asset Health Detail/i })).toHaveAttribute("aria-pressed", "true");
  });

  it("offers print and export actions for a completed report", async () => {
    const user = userEvent.setup();
    const createObjectURL = vi.fn(() => "blob:report");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    render(<Reports />);
    expect(screen.getByRole("button", { name: "Print / Export PDF" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /CSV|Export as CSV/i }));
    expect(createObjectURL).toHaveBeenCalled();
  });

  it("shows a loading state while report data is unavailable", () => {
    mockReports({ loading: true });
    render(<Reports />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading report data…");
  });
});
