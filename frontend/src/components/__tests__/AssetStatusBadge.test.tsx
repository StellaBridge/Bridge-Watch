import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssetStatusBadge } from "../AssetStatusBadge";

describe("AssetStatusBadge (#1791)", () => {
  it("renders a healthy badge with green styling", () => {
    render(<AssetStatusBadge status="healthy" />);

    const badge = screen.getByRole("status", { name: "Asset is healthy" });
    expect(badge).toHaveTextContent("Healthy");
    expect(badge).toHaveClass("bg-green-500/15", "text-green-400");
  });

  it("renders warning and critical badges with their status colours", () => {
    const { rerender } = render(<AssetStatusBadge status="warning" />);

    const warning = screen.getByRole("status", { name: "Asset requires attention" });
    expect(warning).toHaveTextContent("Warning");
    expect(warning).toHaveClass("bg-yellow-500/15", "text-yellow-400");

    rerender(<AssetStatusBadge status="critical" />);

    const critical = screen.getByRole("status", { name: "Asset is in a critical state" });
    expect(critical).toHaveTextContent("Critical");
    expect(critical).toHaveClass("bg-red-500/15", "text-red-400");
  });

  it("exposes the label as a title in dot mode", () => {
    render(<AssetStatusBadge status="warning" dot />);

    expect(screen.getByRole("status", { name: "Asset requires attention" })).toHaveAttribute(
      "title",
      "Warning"
    );
  });
});
