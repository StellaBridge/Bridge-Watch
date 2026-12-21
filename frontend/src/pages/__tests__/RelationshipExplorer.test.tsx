import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "../../test/utils";
import userEvent from "@testing-library/user-event";
import RelationshipExplorer from "../RelationshipExplorer";
import { getDependencyGraph } from "../../services/api";
import type { DependencyGraph } from "../../types";

vi.mock("../../services/api", () => ({
  getDependencyGraph: vi.fn(),
}));

const graph: DependencyGraph = {
  summary: { totalNodes: 3, degradedServices: 1, downServices: 0 },
  nodes: [
    {
      id: "bridge-1",
      label: "Wormhole",
      description: "Bridge node",
      type: "bridge",
      status: "healthy",
      impactHint: "Moves assets",
    },
    {
      id: "asset-1",
      label: "USDC",
      description: "Stable asset",
      type: "asset",
      status: "degraded",
      impactHint: "Liquidity drops",
    },
    {
      id: "svc-1",
      label: "Indexer",
      description: "Indexes events",
      type: "service",
      status: "healthy",
      impactHint: "Search stalls",
    },
  ],
  edges: [
    { from: "bridge-1", to: "asset-1", kind: "locks" },
    { from: "asset-1", to: "bridge-1", kind: "depends" },
    { from: "svc-1", to: "asset-1", kind: "indexes" },
  ],
};

beforeEach(() => {
  vi.mocked(getDependencyGraph).mockResolvedValue(graph);
});

describe("RelationshipExplorer page", () => {
  it("loads the relationship graph after searching for a root entity", async () => {
    const user = userEvent.setup();
    render(<RelationshipExplorer />);
    expect(await screen.findByLabelText("Dependency relationship graph")).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Search nodes…"), "Wormhole");
    expect(screen.getByRole("button", { name: "Wormhole (healthy)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "USDC (degraded)" })).not.toBeInTheDocument();
  });

  it("filters the graph when the type selector changes", async () => {
    const user = userEvent.setup();
    render(<RelationshipExplorer />);
    await screen.findByLabelText("Dependency relationship graph");
    await user.selectOptions(screen.getByDisplayValue("All types"), "asset");
    expect(screen.getByRole("button", { name: "USDC (degraded)" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wormhole (healthy)" })).not.toBeInTheDocument();
  });

  it("shows entity metadata when a node is selected", async () => {
    const user = userEvent.setup();
    render(<RelationshipExplorer />);
    await user.click(await screen.findByRole("button", { name: "Wormhole (healthy)" }));
    const panel = screen.getByLabelText("Node detail panel");
    expect(panel).toHaveTextContent("Wormhole");
    expect(panel).toHaveTextContent("Bridge node");
    expect(panel).toHaveTextContent("Moves assets");
  });

  it("renders an empty graph and still handles a cyclic graph", async () => {
    vi.mocked(getDependencyGraph).mockResolvedValueOnce({
      summary: { totalNodes: 0, degradedServices: 0, downServices: 0 },
      nodes: [],
      edges: [],
    });
    const { unmount } = render(<RelationshipExplorer />);
    expect(await screen.findByText("No dependency data available.")).toBeInTheDocument();
    unmount();

    vi.mocked(getDependencyGraph).mockResolvedValue(graph);
    render(<RelationshipExplorer />);
    expect(await screen.findByRole("button", { name: "Wormhole (healthy)" })).toBeInTheDocument();
    expect(screen.getByText("Total nodes")).toBeInTheDocument();
  });
});
