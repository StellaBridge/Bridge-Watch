import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProviderLatencyComparison from "../ProviderLatencyComparison";

describe("ProviderLatencyComparison page", () => {
  it("renders comparative latency cards and percentile summaries", () => {
    render(<ProviderLatencyComparison />);
    expect(screen.getByRole("heading", { name: "Provider Latency Comparison View" })).toBeInTheDocument();
    expect(screen.getAllByText("Infura Ethereum Mainnet").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Alchemy RPC Node").length).toBeGreaterThan(0);
    expect(screen.getAllByText("p95 Latency").length).toBeGreaterThan(0);
    expect(screen.getAllByText("88 ms").length).toBeGreaterThan(0);
    expect(screen.getAllByText("145 ms").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Full Provider Latency Matrix" })).toBeInTheDocument();
  });

  it("keeps every provider visible in the comparison matrix", () => {
    render(<ProviderLatencyComparison />);
    expect(screen.getAllByText("QuickNode Stellar RPC").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Ankr Public Node").length).toBeGreaterThan(0);
    expect(screen.getAllByText("DEGRADED").length).toBeGreaterThan(0);
  });

  it("runs an on-demand benchmark and reports completion", async () => {
    vi.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ProviderLatencyComparison />);
    await user.click(screen.getByRole("button", { name: "Run On-Demand Benchmark Probe" }));
    expect(screen.getByRole("button", { name: "Running Benchmark..." })).toBeDisabled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(
      screen.getByText("✓ On-demand latency benchmark probe finished successfully across 100 endpoints!"),
    ).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("leaves the comparison usable after a benchmark finishes", async () => {
    vi.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<ProviderLatencyComparison />);
    await user.click(screen.getByRole("button", { name: "Run On-Demand Benchmark Probe" }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(screen.getByRole("button", { name: "Run On-Demand Benchmark Probe" })).toBeEnabled();
    expect(screen.getAllByText("42").length).toBeGreaterThan(0);
    vi.useRealTimers();
  });
});
