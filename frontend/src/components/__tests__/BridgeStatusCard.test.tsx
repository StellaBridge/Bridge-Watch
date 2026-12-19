import { describe, it, expect } from "vitest";
import { Route, Routes } from "react-router-dom";
import { render, screen, userEvent } from "../../test/utils";
import BridgeStatusCard from "../BridgeStatusCard";

const baseProps = {
  name: "Allbridge",
  status: "healthy" as const,
  totalValueLocked: 1_200_000,
  supplyOnStellar: 1_000_000,
  supplyOnSource: 1_000_500,
  mismatchPercentage: 0.1,
};

describe("BridgeStatusCard", () => {
  it("renders the bridge name, TVL and both supply figures", () => {
    render(<BridgeStatusCard {...baseProps} />);

    expect(screen.getByRole("heading", { name: "Allbridge" })).toBeInTheDocument();
    expect(screen.getByText("$1.20M")).toBeInTheDocument();
    expect(screen.getByText("1,000,000")).toBeInTheDocument();
    expect(screen.getByText("1,000,500")).toBeInTheDocument();
  });

  it.each([
    ["healthy", "Healthy", "text-green-400"],
    ["degraded", "Warning", "text-yellow-400"],
    ["down", "Critical", "text-red-400"],
  ] as const)("status %s shows the %s badge in its colour", (status, label, colour) => {
    render(<BridgeStatusCard {...baseProps} status={status} />);

    const badge = screen.getByText(label);
    expect(badge.closest(`[class*="${colour}"]`)).not.toBeNull();
  });

  it.each([
    [1_200_000, "$1.20M"],
    [450_000, "$450.00K"],
    [2_500_000_000, "$2.50B"],
    [800, "$800.00"],
  ])("abbreviates a TVL of %d as %s", (tvl, expected) => {
    render(<BridgeStatusCard {...baseProps} totalValueLocked={tvl} />);

    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("colours the mismatch green at or below 0.5%, yellow up to 1%, red above 1%", () => {
    const { unmount } = render(<BridgeStatusCard {...baseProps} mismatchPercentage={0.1} />);
    expect(screen.getByText("0.100%")).toHaveClass("text-green-400");
    unmount();

    const yellow = render(<BridgeStatusCard {...baseProps} mismatchPercentage={0.7} />);
    expect(screen.getByText("0.700%")).toHaveClass("text-yellow-400");
    yellow.unmount();

    render(<BridgeStatusCard {...baseProps} mismatchPercentage={1.5} />);
    expect(screen.getByText("1.500%")).toHaveClass("text-red-400");
  });

  it("links to the bridge detail view with the bridge name selected", () => {
    render(<BridgeStatusCard {...baseProps} />);

    const link = screen.getByRole("link", { name: "View details for bridge Allbridge" });
    expect(link).toHaveAttribute("href", "/bridges?selected=Allbridge");
  });

  it("navigates to the bridge detail view when the card is clicked", async () => {
    render(
      <>
        <BridgeStatusCard {...baseProps} />
        <Routes>
          <Route path="/bridges" element={<p>Bridge detail page</p>} />
        </Routes>
      </>
    );

    await userEvent.click(screen.getByRole("link", { name: "View details for bridge Allbridge" }));

    expect(await screen.findByText("Bridge detail page")).toBeInTheDocument();
  });

  it("renders the top-right slot outside the navigation link", () => {
    render(<BridgeStatusCard {...baseProps} topRight={<button type="button">Favourite</button>} />);

    const button = screen.getByRole("button", { name: "Favourite" });
    expect(button.closest("a")).toBeNull();
  });
});
