import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "../../test/utils";
import Status from "../Status";
import { getBridges, getServerHealth } from "../../services/api";

vi.mock("../../services/api", () => ({
  getServerHealth: vi.fn(),
  getBridges: vi.fn(),
}));

const health = { status: "ok", timestamp: "2026-01-01T00:00:00.000Z" };

function bridge(name: string, status: "healthy" | "degraded" | "down") {
  return {
    name,
    status,
    totalValueLocked: 1000,
    supplyOnStellar: 1,
    supplyOnSource: 1,
    mismatchPercentage: 0,
  };
}

beforeEach(() => {
  vi.mocked(getServerHealth).mockResolvedValue(health);
});

describe("Status page", () => {
  it("shows healthy overall status when every bridge is healthy", async () => {
    vi.mocked(getBridges).mockResolvedValue({
      bridges: [bridge("Allbridge", "healthy")],
    });
    render(<Status />);
    expect(await screen.findByText("healthy")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows degraded overall status and an incident banner", async () => {
    vi.mocked(getBridges).mockResolvedValue({
      bridges: [bridge("Allbridge", "healthy"), bridge("Wormhole", "degraded")],
    });
    render(<Status />);
    expect((await screen.findAllByText("degraded")).length).toBeGreaterThan(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Wormhole");
  });

  it("shows down overall status when a bridge is down", async () => {
    vi.mocked(getBridges).mockResolvedValue({
      bridges: [bridge("Wormhole", "down")],
    });
    render(<Status />);
    await waitFor(() => {
      expect(screen.getAllByText("down").length).toBeGreaterThan(0);
    });
    expect(screen.getByText(/1 active incident/)).toBeInTheDocument();
  });

  it("renders API server status and bridge rows", async () => {
    vi.mocked(getBridges).mockResolvedValue({
      bridges: [bridge("Allbridge", "healthy")],
    });
    render(<Status />);
    expect(await screen.findByRole("heading", { name: "API server" })).toBeInTheDocument();
    expect(
      (await screen.findAllByText((_, el) => el?.textContent === "Status: ok")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Bridges" })).toBeInTheDocument();
    expect(screen.getAllByText("Allbridge").length).toBeGreaterThan(0);
    expect(screen.getAllByText("90-day uptime").length).toBeGreaterThan(0);
  });

  it("keeps the page usable when the API health check fails", async () => {
    vi.mocked(getServerHealth).mockRejectedValue(new Error("API unavailable"));
    vi.mocked(getBridges).mockResolvedValue({
      bridges: [bridge("Allbridge", "degraded")],
    });
    render(<Status />);
    expect(await screen.findByText("API unavailable")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Service status" })).toBeInTheDocument();
    expect(screen.getAllByText("degraded").length).toBeGreaterThan(0);
  });
});
