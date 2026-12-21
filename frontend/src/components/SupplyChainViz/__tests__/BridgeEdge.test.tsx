import { render, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import BridgeEdge from "../BridgeEdge";
import type { BridgeEdge as BridgeEdgeType, ChainNode } from "../types";

const nodes: ChainNode[] = [
  {
    id: "a",
    label: "A",
    chain: "a",
    color: "#111",
    totalSupplyUsd: 0,
    lockedSupplyUsd: 0,
    healthScore: 90,
    assets: [],
    position: { x: 0, y: 0 },
  },
  {
    id: "b",
    label: "B",
    chain: "b",
    color: "#222",
    totalSupplyUsd: 0,
    lockedSupplyUsd: 0,
    healthScore: 90,
    assets: [],
    position: { x: 100, y: 100 },
  },
];

const edge: BridgeEdgeType = {
  id: "edge-1",
  source: "a",
  target: "b",
  bridgeName: "Test Bridge",
  protocol: "ibc",
  volume24hUsd: 5_000_000,
  assets: ["USDC"],
  status: "healthy",
  flowDirection: "bidirectional",
  latencyMs: 400,
};

function renderEdge(overrides: Partial<React.ComponentProps<typeof BridgeEdge>> = {}) {
  const onSelect = vi.fn();
  const onHover = vi.fn();
  const { container } = render(
    <svg>
      <BridgeEdge
        edge={edge}
        nodes={nodes}
        isSelected={false}
        isHovered={false}
        isDimmed={false}
        onSelect={onSelect}
        onHover={onHover}
        {...overrides}
      />
    </svg>
  );
  return { onSelect, onHover, container };
}

describe("BridgeEdge", () => {
  it("renders a path connecting the source and target nodes", () => {
    const { container } = renderEdge();
    expect(container.querySelectorAll("path").length).toBeGreaterThan(0);
  });

  it("returns null when the source or target node cannot be found", () => {
    const { container } = renderEdge({
      edge: { ...edge, source: "missing" },
    });
    expect(container.querySelector("svg")?.firstChild).toBeNull();
  });

  it("calls onSelect with the edge id when clicked", () => {
    const { onSelect, container } = renderEdge();
    fireEvent.click(container.querySelector("g")!);
    expect(onSelect).toHaveBeenCalledWith("edge-1");
  });

  it("calls onHover with the edge id on mouse enter and null on mouse leave", () => {
    const { onHover, container } = renderEdge();
    const g = container.querySelector("g")!;
    fireEvent.mouseEnter(g);
    expect(onHover).toHaveBeenCalledWith("edge-1");
    fireEvent.mouseLeave(g);
    expect(onHover).toHaveBeenCalledWith(null);
  });

  it("shows a formatted volume label only when selected or hovered", () => {
    const { container: unselected } = renderEdge();
    expect(unselected.querySelector("text")).toBeNull();

    const { container: selected } = renderEdge({ isSelected: true });
    expect(selected.querySelector("text")?.textContent).toBe("$5.0M");
  });
});
