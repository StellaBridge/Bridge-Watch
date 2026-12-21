import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import HamburgerButton from "../HamburgerButton";
import MobileMenu from "../MobileMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("HamburgerButton", () => {
  it("reflects the open state via aria-expanded", () => {
    const { rerender } = render(<HamburgerButton open={false} onClick={vi.fn()} />);
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "false");

    rerender(<HamburgerButton open onClick={vi.fn()} />);
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "true");
  });

  it("invokes the toggle callback when clicked", () => {
    const onClick = vi.fn();
    render(<HamburgerButton open={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("MobileMenu", () => {
  function renderMenu(open: boolean, onClose = vi.fn()) {
    return render(
      <MemoryRouter>
        <MobileMenu open={open} pathname="/dashboard" onClose={onClose} />
      </MemoryRouter>
    );
  }

  it("renders navigation links when open", () => {
    renderMenu(true);
    expect(screen.getByRole("dialog", { name: "Mobile navigation" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Incidents/ })).toBeInTheDocument();
  });

  it("is hidden from assistive tech when closed", () => {
    const { container } = renderMenu(false);
    const wrapper = container.firstChild as HTMLElement;
    expect(wrapper).toHaveAttribute("aria-hidden", "true");

    const open = renderMenu(true);
    const openWrapper = open.container.firstChild as HTMLElement;
    expect(openWrapper).toHaveAttribute("aria-hidden", "false");
  });

  it("closes on Escape key press", () => {
    const onClose = vi.fn();
    renderMenu(true, onClose);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("closes on backdrop click", () => {
    const onClose = vi.fn();
    renderMenu(true, onClose);
    fireEvent.click(screen.getByRole("button", { name: "Close mobile menu" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("closes automatically when a navigation link is clicked", () => {
    const onClose = vi.fn();
    renderMenu(true, onClose);
    fireEvent.click(screen.getByRole("link", { name: /Incidents/ }));
    expect(onClose).toHaveBeenCalled();
  });
});
