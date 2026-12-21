import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRef } from "react";
import ExportButton from "../ExportButton";

describe("ExportButton", () => {
  let anchorClick: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:mock"),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    anchorClick.mockRestore();
    vi.unstubAllGlobals();
  });

  function renderButton() {
    const ref = createRef<SVGSVGElement>();
    const { container } = render(
      <>
        <svg ref={ref} />
        <ExportButton svgRef={ref} filename="bridge-watch-supply-chain" />
      </>
    );
    return container;
  }

  it("renders SVG and PNG export actions", () => {
    renderButton();
    expect(screen.getByRole("button", { name: "Export as SVG" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export as PNG" })).toBeInTheDocument();
  });

  it("triggers a download when exporting as SVG", () => {
    renderButton();
    fireEvent.click(screen.getByRole("button", { name: "Export as SVG" }));
    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the svg ref is not attached", () => {
    const ref = createRef<SVGSVGElement>();
    render(<ExportButton svgRef={ref} />);
    fireEvent.click(screen.getByRole("button", { name: "Export as SVG" }));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
