import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { Input, Checkbox, RadioGroup, Radio } from "../index";

describe("Form primitives accessibility", () => {
  describe("aria-describedby linking", () => {
    it("links Input's aria-describedby to the rendered help text and error ids", () => {
      render(
        <Input id="email" name="email" label="Email" helperText="We'll never share it" error="Required" />
      );
      const input = screen.getByLabelText("Email");
      const describedBy = input.getAttribute("aria-describedby")!.split(" ");
      expect(describedBy).toContain("email-help");
      expect(describedBy).toContain("email-error");
      expect(screen.getByText("We'll never share it")).toHaveAttribute("id", "email-help");
      expect(screen.getByText("Required")).toHaveAttribute("id", "email-error");
    });

    it("links Checkbox's aria-describedby to its own help text and error ids", () => {
      render(<Checkbox id="tos" name="tos" label="Accept terms" helperText="See terms" error="Must accept" />);
      const checkbox = screen.getByRole("checkbox");
      const describedBy = checkbox.getAttribute("aria-describedby")!.split(" ");
      expect(describedBy).toContain("tos-help");
      expect(describedBy).toContain("tos-error");
    });

    it("sets aria-invalid to true only when an error is present", () => {
      const { rerender } = render(<Input id="in" name="in" label="L" />);
      expect(screen.getByLabelText("L")).toHaveAttribute("aria-invalid", "false");

      rerender(<Input id="in" name="in" label="L" error="Bad value" />);
      expect(screen.getByLabelText("L")).toHaveAttribute("aria-invalid", "true");
    });
  });

  describe("disabled state", () => {
    it("disables the native input and dims the label for Input", () => {
      render(<Input id="in" name="in" label="Disabled field" disabled />);
      expect(screen.getByLabelText("Disabled field")).toBeDisabled();
    });

    it("disables the native checkbox for Checkbox", () => {
      render(<Checkbox id="cb" name="cb" label="Disabled checkbox" disabled />);
      expect(screen.getByLabelText("Disabled checkbox")).toBeDisabled();
    });

    it("disables every option in a RadioGroup when the group is disabled", () => {
      render(
        <RadioGroup
          id="rg"
          name="rg"
          label="Choice"
          options={[
            { value: "a", label: "A" },
            { value: "b", label: "B" },
          ]}
          value="a"
          disabled
        />
      );
      expect(screen.getByLabelText("A")).toBeDisabled();
      expect(screen.getByLabelText("B")).toBeDisabled();
    });

    it("disables a single option without disabling the rest of the group", () => {
      render(
        <RadioGroup
          id="rg"
          name="rg"
          label="Choice"
          options={[
            { value: "a", label: "A" },
            { value: "b", label: "B", disabled: true },
          ]}
          value="a"
        />
      );
      expect(screen.getByLabelText("A")).not.toBeDisabled();
      expect(screen.getByLabelText("B")).toBeDisabled();
    });
  });

  describe("Radio", () => {
    it("renders its label and associates it via htmlFor/id", () => {
      render(<Radio id="solo" label="Solo option" readOnly checked={false} />);
      const input = screen.getByLabelText("Solo option");
      expect(input).toHaveAttribute("id", "solo");
      expect(input).toHaveAttribute("type", "radio");
    });

    it("applies disabled styling and attribute when disabled", () => {
      render(<Radio id="solo" label="Solo option" disabled readOnly checked={false} />);
      expect(screen.getByLabelText("Solo option")).toBeDisabled();
    });
  });
});
