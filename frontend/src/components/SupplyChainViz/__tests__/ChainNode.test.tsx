import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import ChainNode from "../ChainNode";
import type { ChainNode as ChainNodeType } from "../types";

const node: ChainNodeType = {
  id: "stellar",
  label: "Stellar",
  chain: "stellar",
  color: "#7B64FF",
  totalSupplyUsd: 1_250_000,
  lockedSupplyUsd: 900_000,
  healthScore: 92,
  assets: [],
  position: { x: 100, y: 200 },
};

function renderNode(overrides: Partial<React.ComponentProps<typeof ChainNode>> = {}) {
  const onSelect = vi.fn();
  const onHover = vi.fn();
  render(
    <svg>
      <ChainNode
        node={node}
        isSelected={false}
        isHovered={false}
        isDimmed={false}
        onSelect={onSelect}
        onHover={onHover}
        {...overrides}
      />
    </svg>
  );
  return { onSelect, onHover };
}

describe("ChainNode", () => {
  it("renders the node label and an accessible button role", () => {
    renderNode();
    expect(screen.getByRole("button", { name: "Stellar chain node" })).toBeInTheDocument();
    expect(screen.getByText("Stellar")).toBeInTheDocument();
  });

  it("calls onSelect with the node id when clicked", () => {
    const { onSelect } = renderNode();
    fireEvent.click(screen.getByRole("button", { name: "Stellar chain node" }));
    expect(onSelect).toHaveBeenCalledWith("stellar");
  });

  it("calls onHover with the node id on mouse enter and null on mouse leave", () => {
    const { onHover } = renderNode();
    const el = screen.getByRole("button", { name: "Stellar chain node" });
    fireEvent.mouseEnter(el);
    expect(onHover).toHaveBeenCalledWith("stellar");
    fireEvent.mouseLeave(el);
    expect(onHover).toHaveBeenCalledWith(null);
  });

  it("dims the node when isDimmed is true", () => {
    renderNode({ isDimmed: true });
    const el = screen.getByRole("button", { name: "Stellar chain node" });
    expect(el).toHaveStyle({ opacity: "0.25" });
  });

  it("keeps full opacity when not dimmed", () => {
    renderNode();
    const el = screen.getByRole("button", { name: "Stellar chain node" });
    expect(el).toHaveStyle({ opacity: "1" });
  });
});
