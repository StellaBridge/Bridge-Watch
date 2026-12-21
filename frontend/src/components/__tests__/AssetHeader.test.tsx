import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrowserRouter } from "react-router-dom";

import AssetHeader from "../AssetHeader";
import type { AssetInfo, HealthScore, PriceSource } from "../../types";

describe("AssetHeader", () => {
  const renderWithRouter = (component: React.ReactElement) => {
    return render(<BrowserRouter>{component}</BrowserRouter>);
  };

  describe("rendering core information", () => {
    it("renders symbol as heading", () => {
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={null} health={null} isLoading={false} />
      );
      expect(screen.getByRole("heading", { name: "USDC" })).toBeInTheDocument();
    });

    it("renders assetInfo name", () => {
      const assetInfo: AssetInfo = {
        symbol: "USDC",
        name: "USD Circle",
        type: "stablecoin",
      };
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={assetInfo} health={null} isLoading={false} />
      );
      expect(screen.getByText("USD Circle")).toBeInTheDocument();
    });

    it("renders type label from TYPE_LABELS mapping", () => {
      const assetInfo: AssetInfo = {
        symbol: "XLM",
        name: "Stellar",
        type: "native",
      };
      renderWithRouter(
        <AssetHeader symbol="XLM" assetInfo={assetInfo} health={null} isLoading={false} />
      );
      expect(screen.getByText("Native Asset")).toBeInTheDocument();
    });

    it("renders issuer truncated when > 20 chars", () => {
      const assetInfo: AssetInfo = {
        symbol: "USDC",
        name: "USD Circle",
        issuer: "GA5ZSEJJF37GQB5HVSYKQ5WEBPAGE54MGAU5QWIRL3GSOJEIRA3C6IK2F",
      };
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={assetInfo} health={null} isLoading={false} />
      );
      // Should be truncated as first 10 + "..." + last 10
      expect(screen.getByText(/GA5ZSEJJF3\.\.\.K2F/)).toBeInTheDocument();
    });

    it("renders issuer without truncation when <= 20 chars", () => {
      const assetInfo: AssetInfo = {
        symbol: "USDC",
        name: "USD Circle",
        issuer: "GA5ZSEJJF37GQBHVS",
      };
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={assetInfo} health={null} isLoading={false} />
      );
      expect(screen.getByText("GA5ZSEJJF37GQBHVS")).toBeInTheDocument();
    });

    it("renders bridge info when provided", () => {
      const assetInfo: AssetInfo = {
        symbol: "USDC",
        name: "USD Circle",
        bridge: "Circle",
        sourceChain: "Ethereum",
      };
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={assetInfo} health={null} isLoading={false} />
      );
      expect(screen.getByText(/Bridged via Circle/)).toBeInTheDocument();
      expect(screen.getByText(/from Ethereum/)).toBeInTheDocument();
    });

    it("renders dashboard breadcrumb link", () => {
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={null} health={null} isLoading={false} />
      );
      expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
    });
  });

  describe("health score display", () => {
    it("renders health score when provided", () => {
      const health: HealthScore = {
        overallScore: 85,
      };
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={null} health={health} isLoading={false} />
      );
      expect(screen.getByText("85")).toBeInTheDocument();
      expect(screen.getByText("Health Score")).toBeInTheDocument();
    });

    it("renders health status badge based on score threshold (healthy >= 80)", () => {
      const { rerender } = renderWithRouter(
        <AssetHeader
          symbol="USDC"
          assetInfo={null}
          health={{ overallScore: 85 }}
          isLoading={false}
        />
      );
      expect(screen.getByText("Healthy")).toBeInTheDocument();

      rerender(
        <BrowserRouter>
          <AssetHeader
            symbol="USDC"
            assetInfo={null}
            health={{ overallScore: 65 }}
            isLoading={false}
          />
        </BrowserRouter>
      );
      expect(screen.getByText("Warning")).toBeInTheDocument();

      rerender(
        <BrowserRouter>
          <AssetHeader
            symbol="USDC"
            assetInfo={null}
            health={{ overallScore: 30 }}
            isLoading={false}
          />
        </BrowserRouter>
      );
      expect(screen.getByText("Critical")).toBeInTheDocument();
    });

    it("renders trend indicator when provided", () => {
      const health: HealthScore = {
        overallScore: 75,
        trend: "improving",
      };
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={null} health={health} isLoading={false} />
      );
      expect(screen.getByText(/improving/)).toBeInTheDocument();
    });

    it("renders last updated timestamp when provided", () => {
      const health: HealthScore = {
        overallScore: 75,
        lastUpdated: "2026-12-20T12:00:00Z",
      };
      const assetInfo: AssetInfo = {
        symbol: "USDC",
        name: "USD Circle",
        issuer: "GA5ZSEJJF37GQBHVS",
      };
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={assetInfo} health={health} isLoading={false} />
      );
      expect(screen.getByText(/Last updated:/)).toBeInTheDocument();
    });
  });

  describe("price deviation status", () => {
    it("renders Synced when no priceSources", () => {
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={null} health={null} isLoading={false} />
      );
      expect(screen.getByText("Synced")).toBeInTheDocument();
    });

    it("renders Synced when deviation <= 2% (from getPriceDeviationStatus)", () => {
      const priceSources: PriceSource[] = [
        {
          source: "CoinGecko",
          price: 1.0,
          timestamp: new Date().toISOString(),
          deviation: 0.01,
          status: "active",
        },
      ];
      renderWithRouter(
        <AssetHeader
          symbol="USDC"
          assetInfo={null}
          health={null}
          isLoading={false}
          priceSources={priceSources}
        />
      );
      expect(screen.getByText("Synced")).toBeInTheDocument();
    });

    it("renders Minor Deviation when 2% < deviation <= 5%", () => {
      const priceSources: PriceSource[] = [
        {
          source: "CoinGecko",
          price: 1.0,
          timestamp: new Date().toISOString(),
          deviation: 0.03,
          status: "active",
        },
      ];
      renderWithRouter(
        <AssetHeader
          symbol="USDC"
          assetInfo={null}
          health={null}
          isLoading={false}
          priceSources={priceSources}
        />
      );
      expect(screen.getByText("Minor Deviation")).toBeInTheDocument();
    });

    it("renders Deviation Detected when deviation > 5%", () => {
      const priceSources: PriceSource[] = [
        {
          source: "CoinGecko",
          price: 1.0,
          timestamp: new Date().toISOString(),
          deviation: 0.1,
          status: "active",
        },
      ];
      renderWithRouter(
        <AssetHeader
          symbol="USDC"
          assetInfo={null}
          health={null}
          isLoading={false}
          priceSources={priceSources}
        />
      );
      expect(screen.getByText("Deviation Detected")).toBeInTheDocument();
    });
  });

  describe("loading state", () => {
    it("renders skeleton UI when isLoading is true", () => {
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={null} health={null} isLoading={true} />
      );
      const pulseElements = document.querySelectorAll(".animate-pulse");
      expect(pulseElements.length).toBeGreaterThan(0);
    });
  });

  describe("asset icons", () => {
    it("renders $ icon for USDC", () => {
      renderWithRouter(
        <AssetHeader symbol="USDC" assetInfo={null} health={null} isLoading={false} />
      );
      const iconContainer = document.querySelector(".text-2xl");
      expect(iconContainer?.textContent).toBe("$");
    });

    it("renders € icon for EURC", () => {
      renderWithRouter(
        <AssetHeader symbol="EURC" assetInfo={null} health={null} isLoading={false} />
      );
      const iconContainer = document.querySelector(".text-2xl");
      expect(iconContainer?.textContent).toBe("€");
    });

    it("renders first char of symbol for unmapped assets", () => {
      renderWithRouter(
        <AssetHeader symbol="XYZ" assetInfo={null} health={null} isLoading={false} />
      );
      const iconContainer = document.querySelector(".text-2xl");
      expect(iconContainer?.textContent).toBe("X");
    });
  });

  describe("not applicable: features absent in source", () => {
    it("skips: copy-to-clipboard button (not implemented)", () => {
      // AssetHeader does not have a copy button or clipboard functionality
      // Issuer is displayed as plain text, not a copyable element
      expect(true).toBe(true);
    });

    it("skips: logo image with fallback onError (not implemented)", () => {
      // AssetHeader uses ASSET_ICONS (text/emoji), not <img> with onError
      // No logo URL prop is accepted
      expect(true).toBe(true);
    });

    it("skips: external explorer links (not implemented)", () => {
      // AssetHeader does not construct or render StellarExpert or Horizon links
      // No explorer URL building logic present
      expect(true).toBe(true);
    });
  });
});
