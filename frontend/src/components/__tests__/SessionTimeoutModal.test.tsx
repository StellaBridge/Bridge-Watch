import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionTimeoutModal } from "../SessionTimeoutModal";

describe("SessionTimeoutModal (#1931)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders nothing when closed", () => {
    render(
      <SessionTimeoutModal isOpen={false} timeoutSeconds={60} onExtendSession={vi.fn()} onLogout={vi.fn()} />
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("displays formatted countdown and progress bar when open", () => {
    render(
      <SessionTimeoutModal isOpen timeoutSeconds={65} onExtendSession={vi.fn()} onLogout={vi.fn()} />
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("1:05")).toBeInTheDocument();
    const progress = screen.getByRole("progressbar");
    expect(progress).toHaveAttribute("aria-valuenow", "65");
    expect(progress).toHaveAttribute("aria-valuemax", "65");
  });

  it("counts down every second and triggers logout at zero", () => {
    const onLogout = vi.fn();
    render(
      <SessionTimeoutModal isOpen timeoutSeconds={2} onExtendSession={vi.fn()} onLogout={onLogout} />
    );

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText("0:01")).toBeInTheDocument();
    expect(onLogout).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it("extends session and resets countdown when Stay Logged In is clicked", () => {
    const onExtendSession = vi.fn();
    render(
      <SessionTimeoutModal isOpen timeoutSeconds={10} onExtendSession={onExtendSession} onLogout={vi.fn()} />
    );

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText("0:07")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Stay logged in" }));
    expect(onExtendSession).toHaveBeenCalledTimes(1);
    expect(screen.getByText("0:10")).toBeInTheDocument();
  });

  it("triggers logout immediately when Log Out is clicked", () => {
    const onLogout = vi.fn();
    render(
      <SessionTimeoutModal isOpen timeoutSeconds={30} onExtendSession={vi.fn()} onLogout={onLogout} />
    );

    fireEvent.click(screen.getByRole("button", { name: "Log out now" }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });
});
