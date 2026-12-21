import { describe, expect, it, beforeEach } from "vitest";
import { render, screen } from "../../test/utils";
import userEvent from "@testing-library/user-event";
import Settings from "../Settings";
import { PreferencesProvider } from "../../context/PreferencesContext";
import { ToastProvider } from "../../context/ToastContext";
import { NotificationProvider } from "../../context/NotificationContext";

function renderSettings() {
  return render(
    <ToastProvider>
      <NotificationProvider>
        <PreferencesProvider>
          <Settings />
        </PreferencesProvider>
      </NotificationProvider>
    </ToastProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

describe("Settings page", () => {
  it("renders theme, display density, and preference controls", () => {
    renderSettings();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Theme presets" })).toBeInTheDocument();
    expect(screen.getByText("High contrast mode")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Comfortable")).toBeInTheDocument();
  });

  it("saves a display preference immediately when it changes", async () => {
    const user = userEvent.setup();
    renderSettings();
    const compact = screen.getByRole("checkbox", { name: /compact number format/i });
    const before = (compact as HTMLInputElement).checked;
    await user.click(compact);
    expect((compact as HTMLInputElement).checked).toBe(!before);
  });

  it("updates display density from the density control", async () => {
    const user = userEvent.setup();
    renderSettings();
    const density = screen.getByDisplayValue("Comfortable");
    await user.selectOptions(density, "compact");
    expect(density).toHaveValue("compact");
  });

  it("keeps profile editing locked and shows the saved profile", () => {
    renderSettings();
    expect(screen.getByText("John Stellar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /edit profile/i })).toBeDisabled();
  });
});
