import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import Legend from "../Legend";

describe("Legend", () => {
  it("renders all bridge status labels", () => {
    render(<Legend />);
    expect(screen.getByText("Healthy")).toBeInTheDocument();
    expect(screen.getByText("Degraded")).toBeInTheDocument();
    expect(screen.getByText("Offline")).toBeInTheDocument();
  });

  it("renders all chain health tiers", () => {
    render(<Legend />);
    expect(screen.getByText("High (≥85)")).toBeInTheDocument();
    expect(screen.getByText("Medium (60–84)")).toBeInTheDocument();
    expect(screen.getByText("Low (<60)")).toBeInTheDocument();
  });
});
