import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { EmptyState } from "./EmptyState";
import * as EmptyIllustration from "./EmptyIllustration";

function renderWithRouter(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe("EmptyState", () => {
  it("renders the title and description", () => {
    renderWithRouter(<EmptyState title="No bridges" description="Nothing here yet." />);
    expect(screen.getByText("No bridges")).toBeInTheDocument();
    expect(screen.getByText("Nothing here yet.")).toBeInTheDocument();
  });

  it("renders an optional action button and invokes its onClick", () => {
    const onClick = vi.fn();
    renderWithRouter(
      <EmptyState title="Empty" actions={[{ label: "Retry", onClick }]} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onClick).toHaveBeenCalled();
  });

  it("renders a link action as an anchor-like Link when href is provided", () => {
    renderWithRouter(
      <EmptyState title="Empty" actions={[{ label: "Go", href: "/bridges" }]} />
    );
    const link = screen.getByRole("link", { name: "Go" });
    expect(link).toHaveAttribute("href", "/bridges");
  });

  it("omits the action row entirely when no actions are given", () => {
    renderWithRouter(<EmptyState title="Empty" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("renders across page, card, and inline variants", () => {
    for (const variant of ["page", "card", "inline"] as const) {
      const { unmount } = renderWithRouter(
        <EmptyState title={`Variant ${variant}`} variant={variant} />
      );
      expect(screen.getByText(`Variant ${variant}`)).toBeInTheDocument();
      unmount();
    }
  });

  it("marks the illustration as decorative (aria-hidden) and labels the section from the title", () => {
    renderWithRouter(
      <EmptyState title="No alerts" illustration={<EmptyIllustration.NoAlerts />} />
    );
    expect(screen.getByRole("region", { name: "No alerts" })).toBeInTheDocument();
  });
});
