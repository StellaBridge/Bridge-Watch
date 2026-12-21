import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import SupplyChainViz from "../SupplyChainViz";
import type { SupplyChainGraph } from "../types";

const data: SupplyChainGraph = {
  nodes: [
    {
      id: "stellar",
      label: "Stellar",
      chain: "stellar",
      color: "#7B64FF",
      totalSupplyUsd: 1_000_000,
      lockedSupplyUsd: 900_000,
      healthScore: 92,
      assets: [{ symbol: "USDC", lockedAmount: 900_000, mintedAmount: 900_000 }],
      position: { x: 200, y: 200 },
    },
    {
      id: "ethereum",
      label: "Ethereum",
      chain: "ethereum",
      color: "#627EEA",
      totalSupplyUsd: 2_000_000,
      lockedSupplyUsd: 1_800_000,
      healthScore: 88,
      assets: [{ symbol: "USDC", lockedAmount: 1_800_000, mintedAmount: 0 }],
      position: { x: 500, y: 300 },
    },
  ],
  edges: [
    {
      id: "edge-1",
      source: "stellar",
      target: "ethereum",
      bridgeName: "Allbridge",
      protocol: "ibc",
      volume24hUsd: 1_000_000,
      assets: ["USDC"],
      status: "healthy",
      flowDirection: "bidirectional",
      latencyMs: 300,
    },
  ],
  totalSupplyUsd: 3_000_000,
  totalBridgeVolumeUsd: 1_000_000,
  lastUpdated: new Date("2024-01-01T00:00:00Z").toISOString(),
};

describe("SupplyChainViz", () => {
  it("shows a loading state", () => {
    render(<SupplyChainViz data={data} isLoading />);
    expect(screen.getByText("Loading supply chain data…")).toBeInTheDocument();
  });

  it("shows an error state", () => {
    render(<SupplyChainViz data={data} error="Failed to load" />);
    expect(screen.getByText("Failed to load")).toBeInTheDocument();
  });

  it("renders every chain node and bridge once loaded", () => {
    render(<SupplyChainViz data={data} />);
    expect(screen.getByRole("button", { name: "Stellar chain node", hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ethereum chain node", hidden: true })).toBeInTheDocument();
    expect(screen.getByText(/2 chains · 1 bridges/)).toBeInTheDocument();
  });

  it("filters nodes and edges when an asset filter is toggled", () => {
    render(<SupplyChainViz data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "WETH" }));
    expect(screen.getByText(/0 chains · 0 bridges/)).toBeInTheDocument();
  });

  it("opens the detail panel on node click and clears selection on Escape", () => {
    render(<SupplyChainViz data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Stellar chain node", hidden: true }));
    expect(screen.getByRole("button", { name: "Close panel" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Close panel" })).not.toBeInTheDocument();
  });
});
