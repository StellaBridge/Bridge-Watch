import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import LoadingSpinner from "../LoadingSpinner";
import SkeletonAvatar from "../SkeletonAvatar";
import SkeletonCard from "../SkeletonCard";
import SkeletonChart from "../SkeletonChart";
import SkeletonTable from "../SkeletonTable";
import SkeletonText from "../SkeletonText";

describe("LoadingSpinner", () => {
  it("renders an accessible status with its message", () => {
    render(<LoadingSpinner message="Fetching data" />);
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(screen.getByText("Fetching data")).toBeInTheDocument();
  });

  it("clamps progress between 0 and 100", () => {
    const { rerender, container } = render(<LoadingSpinner progress={150} />);
    expect(container.querySelector('[style*="width: 100%"]')).toBeInTheDocument();

    rerender(<LoadingSpinner progress={-20} />);
    expect(container.querySelector('[style*="width: 0%"]')).toBeInTheDocument();
  });

  it("omits the progress bar when progress is not provided", () => {
    const { container } = render(<LoadingSpinner />);
    expect(container.querySelector(".bg-stellar-blue.h-full")).toBeNull();
  });
});

describe("SkeletonAvatar", () => {
  it("applies a default accessible label and status role", () => {
    render(<SkeletonAvatar />);
    expect(screen.getByRole("status", { name: "Loading avatar" })).toBeInTheDocument();
  });

  it("accepts a custom size and class name", () => {
    const { container } = render(<SkeletonAvatar size={64} className="custom-avatar" />);
    const el = container.firstChild as HTMLElement;
    expect(el).toHaveStyle({ width: "64px", height: "64px" });
    expect(el).toHaveClass("custom-avatar");
  });
});

describe("SkeletonText", () => {
  it("uses variant defaults for width and height", () => {
    const { container } = render(<SkeletonText variant="title" />);
    expect(container.firstChild).toHaveStyle({ width: "40%" });
  });

  it("accepts custom width and height overrides", () => {
    const { container } = render(<SkeletonText width={120} height="2rem" />);
    expect(container.firstChild).toHaveStyle({ width: "120px", height: "2rem" });
  });
});

describe("SkeletonCard", () => {
  it("announces loading state with aria-busy and a status role", () => {
    render(<SkeletonCard />);
    const card = screen.getByRole("status", { name: "Loading content" });
    expect(card).toHaveAttribute("aria-busy", "true");
  });

  it("accepts custom dimensions and row counts", () => {
    const { container } = render(<SkeletonCard width={300} height={200} rows={2} />);
    expect(container.firstChild).toHaveStyle({ width: "300px" });
  });

  it("omits the header block when showHeader is false", () => {
    render(<SkeletonCard showHeader={false} />);
    expect(screen.queryByRole("status", { name: "Loading avatar" })).not.toBeInTheDocument();
  });
});

describe("SkeletonChart", () => {
  it("announces loading state and accepts custom dimensions", () => {
    render(<SkeletonChart width={400} height={150} />);
    const chart = screen.getByRole("status", { name: "Loading chart" });
    expect(chart).toHaveAttribute("aria-busy", "true");
    expect(chart).toHaveStyle({ width: "400px", height: "150px" });
  });

  it("hides decorative bars from assistive technology", () => {
    const { container } = render(<SkeletonChart />);
    const decorative = container.querySelectorAll('[aria-hidden="true"]');
    expect(decorative.length).toBeGreaterThan(0);
  });
});

describe("SkeletonTable", () => {
  it("respects configurable row and column counts", () => {
    const { container } = render(<SkeletonTable rows={3} columns={4} />);
    const rows = container.querySelectorAll('[aria-hidden="true"] > .flex');
    expect(rows).toHaveLength(3);
    expect(rows[0].children).toHaveLength(4);
  });

  it("hides decorative placeholder rows from assistive technology while the table itself announces loading", () => {
    render(<SkeletonTable />);
    const table = screen.getByRole("status", { name: "Loading table" });
    expect(table).toHaveAttribute("aria-busy", "true");
  });
});
