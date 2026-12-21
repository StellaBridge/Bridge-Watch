import { describe, expect, it } from "vitest";
import { render, screen } from "../../test/utils";
import userEvent from "@testing-library/user-event";
import Help from "../Help";
import { faqItems, helpArticles } from "../../content/helpContent";

describe("Help page", () => {
  it("renders FAQ sections", () => {
    render(<Help />);
    expect(screen.getByRole("heading", { name: "Help Center" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "FAQ" })).toBeInTheDocument();
    expect(screen.getByText(faqItems[0].question)).toBeInTheDocument();
  });

  it("filters help topics by keyword", async () => {
    const user = userEvent.setup();
    render(<Help />);
    await user.type(screen.getByLabelText("Search documentation"), "refresh controls");
    const articleButtons = screen
      .getAllByRole("button")
      .filter((button) => button.className.includes("p-3"));
    expect(articleButtons.some((button) => /Tune refresh controls/i.test(button.textContent ?? ""))).toBe(true);
    expect(
      articleButtons.some((button) => /Build your first monitoring dashboard/i.test(button.textContent ?? "")),
    ).toBe(false);
  });

  it("gives external documentation links a safe rel", () => {
    render(<Help />);
    const links = screen.getAllByRole("link").filter((link) => link.getAttribute("target") === "_blank");
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
    expect(helpArticles.some((article) => article.videoUrl)).toBe(true);
  });
});
