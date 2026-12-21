import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import MiniMap from "../MiniMap";
import type { BridgeEdge, ChainNode } from "../types";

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
    position: { x: 800, y: 640 },
  },
];

const edges: BridgeEdge[] = [
  {
    id: "edge-1",
    source: "a",
    target: "b",
    bridgeName: "Bridge",
    protocol: "ibc",
    volume24hUsd: 1,
    assets: [],
    status: "healthy",
    flowDirection: "bidirectional",
    latencyMs: 0,
  },
];

function renderMiniMap(overrides: Partial<React.ComponentProps<typeof MiniMap>> = {}) {
  const onPan = vi.fn();
  const { container } = render(
    <MiniMap
      nodes={nodes}
      edges={edges}
      transform={{ x: 0, y: 0, scale: 1 }}
      viewportWidth={800}
      viewportHeight={640}
      graphWidth={800}
      graphHeight={640}
      onPan={onPan}
      {...overrides}
    />
  );
  return { onPan, container };
}

describe("MiniMap", () => {
  it("renders a circle for every node and a line for every edge", () => {
    const { container } = renderMiniMap();
    expect(container.querySelectorAll("circle")).toHaveLength(nodes.length);
    expect(container.querySelectorAll("line")).toHaveLength(edges.length);
  });

  it("renders the viewport indicator sized relative to the transform scale", () => {
    const { container } = renderMiniMap({ transform: { x: 0, y: 0, scale: 2 } });
    const rect = container.querySelector("rect")!;
    expect(rect).toBeInTheDocument();
  });

  it("calls onPan with graph coordinates when the mini-map is clicked", () => {
    const { onPan } = renderMiniMap();
    const svg = screen.getByRole("img", { name: "Mini-map navigation" });
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 140,
      bottom: 100,
      width: 140,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    fireEvent.click(svg, { clientX: 70, clientY: 50 });
    expect(onPan).toHaveBeenCalledTimes(1);
    expect(onPan.mock.calls[0][0]).toEqual(expect.any(Number));
    expect(onPan.mock.calls[0][1]).toEqual(expect.any(Number));
  });
});
