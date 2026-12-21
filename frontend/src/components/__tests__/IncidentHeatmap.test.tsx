import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import IncidentHeatmap from "../IncidentHeatmap";
import { useIncidentFeed, type BridgeIncident } from "../../hooks/useIncidentFeed";

vi.mock("../../hooks/useIncidentFeed", () => ({
  useIncidentFeed: vi.fn(),
}));

const mockUseIncidentFeed = vi.mocked(useIncidentFeed);

function makeIncident(overrides: Partial<BridgeIncident> = {}): BridgeIncident {
  return {
    id: "inc-1",
    bridgeName: "Stellar-ETH",
    assetCode: "USDC",
    severity: "low",
    status: "resolved",
    occurredAt: "2026-01-10T12:00:00Z",
    summary: "Minor delay",
    ...overrides,
  } as BridgeIncident;
}

describe("IncidentHeatmap (#1929)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders loading skeleton while incidents are fetching", () => {
    mockUseIncidentFeed.mockReturnValue({
      incidents: [],
      isLoading: true,
      error: null,
    } as ReturnType<typeof useIncidentFeed>);

    render(<IncidentHeatmap />);
    expect(screen.getByRole("heading", { name: "Incident Heatmap" })).toBeInTheDocument();
    expect(screen.getByLabelText("Loading incident heatmap")).toBeInTheDocument();
  });

  it("renders error alert when feed fails to load", () => {
    mockUseIncidentFeed.mockReturnValue({
      incidents: [],
      isLoading: false,
      error: new Error("Network error"),
    } as ReturnType<typeof useIncidentFeed>);

    render(<IncidentHeatmap />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load incidents.");
  });

  it("renders empty state when there are no incidents", () => {
    mockUseIncidentFeed.mockReturnValue({
      incidents: [],
      isLoading: false,
      error: null,
    } as ReturnType<typeof useIncidentFeed>);

    render(<IncidentHeatmap />);
    expect(screen.getByText("No incidents")).toBeInTheDocument();
    expect(
      screen.getByText("All systems operational — no incidents recorded for this period.")
    ).toBeInTheDocument();
  });

  it("buckets incidents by date and asset with severity color classes", () => {
    mockUseIncidentFeed.mockReturnValue({
      incidents: [
        makeIncident({ id: "1", assetCode: "USDC", severity: "critical", occurredAt: "2026-01-10T08:00:00Z" }),
        makeIncident({ id: "2", assetCode: "USDC", severity: "high", occurredAt: "2026-01-10T09:00:00Z" }),
        makeIncident({ id: "3", assetCode: "EURC", severity: "medium", occurredAt: "2026-01-11T10:00:00Z" }),
        makeIncident({ id: "4", assetCode: "XLM", severity: "low", occurredAt: "2026-01-11T11:00:00Z" }),
      ],
      isLoading: false,
      error: null,
    } as ReturnType<typeof useIncidentFeed>);

    render(<IncidentHeatmap />);

    const usdcDay1 = screen.getByLabelText("2026-01-10 – USDC: 2 incidents");
    expect(usdcDay1).toHaveClass("bg-red-600");

    const eurcDay2 = screen.getByLabelText("2026-01-11 – EURC: 1 incident");
    expect(eurcDay2).toHaveClass("bg-yellow-400");

    const xlmDay2 = screen.getByLabelText("2026-01-11 – XLM: 1 incident");
    expect(xlmDay2).toHaveClass("bg-green-300");

    const emptyCell = screen.getByLabelText("2026-01-10 – EURC: 0 incidents");
    expect(emptyCell).toHaveClass("bg-stellar-card");
  });
});
