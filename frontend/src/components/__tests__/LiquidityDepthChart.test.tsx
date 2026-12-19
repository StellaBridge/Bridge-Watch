import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DepthData } from "../../types/liquidity";

vi.mock("recharts", async () => {
  const React = await import("react");

  interface ChartPoint {
    price: number;
    bidVolume?: number;
    askVolume?: number;
  }

  interface TooltipPayload {
    value: number;
    name: string;
    color: string;
  }

  interface TooltipProps {
    active?: boolean;
    payload?: TooltipPayload[];
    label?: number;
  }

  const TooltipContext = React.createContext<TooltipProps>({
    active: false,
    payload: [],
  });

  const Area = ({ name, stroke }: { name: string; stroke: string }) => (
    <div data-testid={`${name.toLowerCase()}-curve`} data-stroke={stroke} />
  );
  const Tooltip = ({
    content,
  }: {
    content: React.ReactElement<TooltipProps>;
  }) => {
    const tooltipProps = React.useContext(TooltipContext);
    return React.cloneElement(content, tooltipProps);
  };
  const ReferenceLine = ({
    x,
    label,
  }: {
    x: number;
    label?: { value: string };
  }) => (
    <div data-testid="midpoint-indicator" data-x={x}>
      {label?.value}
    </div>
  );

  return {
    ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
      <div data-testid="responsive-container">{children}</div>
    ),
    AreaChart: ({
      data,
      children,
    }: {
      data: ChartPoint[];
      children: React.ReactNode;
    }) => {
      const [hoveredPoint, setHoveredPoint] = React.useState<ChartPoint>();
      const payload: TooltipPayload[] = [];

      if (hoveredPoint?.bidVolume !== undefined) {
        payload.push({
          value: hoveredPoint.bidVolume,
          name: "Bids",
          color: "#00D4AA",
        });
      }
      if (hoveredPoint?.askVolume !== undefined) {
        payload.push({
          value: hoveredPoint.askVolume,
          name: "Asks",
          color: "#FF4D4D",
        });
      }

      return (
        <TooltipContext.Provider
          value={{
            active: hoveredPoint !== undefined,
            payload,
            label: hoveredPoint?.price,
          }}
        >
          <div data-testid="area-chart">
            {React.Children.toArray(children).filter(
              (child) =>
                React.isValidElement(child) &&
                (child.type === Area ||
                  child.type === Tooltip ||
                  child.type === ReferenceLine)
            )}
            {data.map((point) => (
              <button
                key={`${point.price}-${point.bidVolume ?? point.askVolume}`}
                type="button"
                aria-label={`${point.bidVolume !== undefined ? "Bid" : "Ask"} depth curve at ${point.price}`}
                onMouseEnter={() => setHoveredPoint(point)}
                onMouseLeave={() => setHoveredPoint(undefined)}
              />
            ))}
          </div>
        </TooltipContext.Provider>
      );
    },
    Area,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip,
    ReferenceLine,
  };
});

import LiquidityDepthChart from "../liquidity/LiquidityDepthChart";

const depthData: DepthData = {
  pair: "USDC/XLM",
  bids: [
    { price: 0.999, volume: 12_456.789, venue: "SDEX" },
    { price: 0.998, volume: 25_000, venue: "Phoenix" },
  ],
  asks: [
    { price: 1.001, volume: 15_000, venue: "SDEX" },
    { price: 1.002, volume: 28_000, venue: "StellarX" },
  ],
  midPrice: 1,
  timestamp: "2025-01-01T00:00:00Z",
};

describe("LiquidityDepthChart", () => {
  it("renders green bid and red ask curves", () => {
    render(
      <LiquidityDepthChart data={depthData} isLoading={false} pair="USDC/XLM" />
    );

    expect(screen.getByTestId("bids-curve")).toHaveAttribute(
      "data-stroke",
      "#00D4AA"
    );
    expect(screen.getByTestId("asks-curve")).toHaveAttribute(
      "data-stroke",
      "#FF4D4D"
    );
  });

  it("places the midpoint indicator between the highest bid and lowest ask", () => {
    render(
      <LiquidityDepthChart data={depthData} isLoading={false} pair="USDC/XLM" />
    );

    const midpoint = screen.getByTestId("midpoint-indicator");
    const midpointPrice = Number(midpoint.getAttribute("data-x"));
    const highestBid = Math.max(...depthData.bids.map(({ price }) => price));
    const lowestAsk = Math.min(...depthData.asks.map(({ price }) => price));

    expect(midpoint).toHaveTextContent("Mid");
    expect(midpointPrice).toBe(depthData.midPrice);
    expect(midpointPrice).toBeGreaterThan(highestBid);
    expect(midpointPrice).toBeLessThan(lowestAsk);
  });

  it("shows the hovered price and cumulative volume in the tooltip", () => {
    render(
      <LiquidityDepthChart data={depthData} isLoading={false} pair="USDC/XLM" />
    );

    fireEvent.mouseEnter(
      screen.getByRole("button", { name: "Bid depth curve at 0.999" })
    );

    expect(screen.getByText("Price: 0.9990000")).toBeInTheDocument();
    expect(screen.getByText("Bids: 12,456.79")).toBeInTheDocument();
  });

  it("handles empty bid and ask arrays without rendering the chart", () => {
    render(
      <LiquidityDepthChart
        data={{ ...depthData, bids: [], asks: [] }}
        isLoading={false}
        pair="USDC/XLM"
      />
    );

    expect(screen.getByText("No depth data available for USDC/XLM")).toBeInTheDocument();
    expect(screen.queryByTestId("area-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("responsive-container")).not.toBeInTheDocument();
  });
});
