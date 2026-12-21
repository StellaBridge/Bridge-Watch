import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import SupplyBreakdown from "../SupplyBreakdown";
import type { BridgeEdge, ChainNode } from "../types";

const node: ChainNode = {
  id: "stellar",
  label: "Stellar",
  chain: "stellar",
  color: "#7B64FF",
  totalSupplyUsd: 1_000_000,
  lockedSupplyUsd: 900_000,
  healthScore: 92,
  assets: [
    { symbol: "USDC", lockedAmount: 600_000, mintedAmount: 600_000 },
    { symbol: "XLM", lockedAmount: 300_000, mintedAmount: 0 },
    { symbol: "WETH", lockedAmount: 100_000, mintedAmount: 100_000 },
  ],
  position: { x: 0, y: 0 },
};

const edge: BridgeEdge = {
  id: "edge-1",
  source: "stellar",
  target: "ethereum",
  bridgeName: "Allbridge",
  protocol: "ibc",
  volume24hUsd: 2_000_000,
  assets: ["USDC"],
  status: "degraded",
  flowDirection: "source-to-target",
  latencyMs: 0,
};

describe("SupplyBreakdown", () => {
  it("renders nothing when neither node nor edge is provided", () => {
    const { container } = render(<SupplyBreakdown allNodes={[]} onClose={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it("renders node details and each asset's percentage share of locked supply summing to 100%", () => {
    render(<SupplyBreakdown node={node} allNodes={[node]} onClose={vi.fn()} />);

    expect(screen.getByText("Stellar")).toBeInTheDocument();

    const shares = screen
      .getAllByTestId("asset-share-pct")
      .map((el) => parseFloat(el.textContent!.replace(/[()%]/g, "")));

    expect(shares).toHaveLength(3);
    const total = shares.reduce((sum, value) => sum + value, 0);
    expect(total).toBeCloseTo(100, 0);
  });

  it("prefers the node view when both node and edge are provided", () => {
    render(<SupplyBreakdown node={node} edge={edge} allNodes={[node]} onClose={vi.fn()} />);
    expect(screen.getByText("Stellar")).toBeInTheDocument();
    expect(screen.queryByText("Allbridge")).not.toBeInTheDocument();
  });

  it("renders edge details, including bridge name and status, when only an edge is given", () => {
    render(<SupplyBreakdown edge={edge} allNodes={[node]} onClose={vi.fn()} />);
    expect(screen.getByText("Allbridge")).toBeInTheDocument();
    expect(screen.getByText("degraded")).toBeInTheDocument();
  });

  it("calls onClose when the close button is clicked", () => {
    const onClose = vi.fn();
    render(<SupplyBreakdown node={node} allNodes={[node]} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(onClose).toHaveBeenCalled();
  });
});
