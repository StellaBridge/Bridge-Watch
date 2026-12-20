import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { BridgeIncident } from "../../hooks/useIncidentFeed";
import { useIncidentFeed } from "../../hooks/useIncidentFeed";
import Incidents from "../Incidents";

vi.mock("../../hooks/useIncidentFeed", () => ({
  useIncidentFeed: vi.fn(),
}));

function createIncident(
  overrides: Partial<BridgeIncident> = {}
): BridgeIncident {
  return {
    id: "incident-1",
    bridgeId: "bridge-1",
    assetCode: "ETH",
    severity: "critical",
    status: "open",
    title: "Bridge incident",
    description: "An incident occurred",
    sourceUrl: null,
    sourceType: null,
    sourceExternalId: null,
    sourceRepository: null,
    sourceRepoAvatarUrl: null,
    sourceActor: null,
    sourceAttribution: {},
    requiresManualReview: false,
    ingestionAttemptCount: 0,
    lastIngestionError: null,
    normalizedFingerprint: null,
    followUpActions: [],
    occurredAt: "2026-01-01T10:00:00.000Z",
    resolvedAt: null,
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

function mockIncidentFeed(incidents: BridgeIncident[]) {
  vi.mocked(useIncidentFeed).mockReturnValue({
    incidents,
    total: incidents.length,
    unreadCount: incidents.length,
    isLoading: false,
    error: null,
    readIds: new Set(),
    markRead: vi.fn(),
    refetch: vi.fn(),
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Incidents page", () => {
  it("renders incidents of each severity, including active and resolved incidents", () => {
    mockIncidentFeed([
      createIncident({
        id: "critical-incident",
        severity: "critical",
        status: "open",
        occurredAt: "2026-01-01T10:00:00.000Z",
      }),
      createIncident({
        id: "high-incident",
        assetCode: "BTC",
        severity: "high",
        status: "investigating",
        occurredAt: "2026-01-02T10:00:00.000Z",
      }),
      createIncident({
        id: "medium-incident",
        assetCode: "USDC",
        severity: "medium",
        status: "resolved",
        occurredAt: "2026-01-03T10:00:00.000Z",
        resolvedAt: "2026-01-03T11:00:00.000Z",
      }),
      createIncident({
        id: "low-incident",
        assetCode: "DAI",
        severity: "low",
        status: "open",
        occurredAt: "2026-01-04T10:00:00.000Z",
      }),
    ]);

    render(<Incidents />);

    expect(
      screen.getByRole("heading", { name: "Incident Heatmap", level: 1 })
    ).toBeInTheDocument();

    expect(
      screen.getByLabelText("2026-01-01 \u2013 ETH: 1 incident")
    ).toHaveClass("bg-red-600");
    expect(
      screen.getByLabelText("2026-01-02 \u2013 BTC: 1 incident")
    ).toHaveClass("bg-orange-500");
    expect(
      screen.getByLabelText("2026-01-03 \u2013 USDC: 1 incident")
    ).toHaveClass("bg-yellow-400");
    expect(
      screen.getByLabelText("2026-01-04 \u2013 DAI: 1 incident")
    ).toHaveClass("bg-green-300");
  });

  it("renders an empty state when there are no incidents", () => {
    mockIncidentFeed([]);

    render(<Incidents />);

    expect(screen.getByText("No incidents")).toBeInTheDocument();
    expect(
      screen.getByText(
        "All systems operational — no incidents recorded for this period."
      )
    ).toBeInTheDocument();
  });
});
