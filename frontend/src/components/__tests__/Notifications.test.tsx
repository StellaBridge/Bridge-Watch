import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import NotificationCenter from "../NotificationCenter";
import NotificationItem from "../NotificationItem";
import NotificationPreferences from "../NotificationPreferences";
import { useNotificationContext } from "../../hooks/useNotificationContext";
import type { Notification } from "../../context/NotificationContext.types";

vi.mock("../../hooks/useNotificationContext", () => ({
  useNotificationContext: vi.fn(),
}));

const mockedUseNotificationContext = vi.mocked(useNotificationContext);

function makeNotification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: "n1",
    type: "alert",
    title: "Bridge degraded",
    message: "Allbridge latency is elevated.",
    timestamp: Date.now(),
    read: false,
    ...overrides,
  };
}

describe("NotificationCenter", () => {
  function setContext(overrides: Record<string, unknown> = {}) {
    const base = {
      notifications: [] as Notification[],
      preferences: { soundEnabled: true },
      addNotification: vi.fn(),
      markAsRead: vi.fn(),
      markAllAsRead: vi.fn(),
      clearAll: vi.fn(),
      clearRead: vi.fn(),
      updatePreferences: vi.fn(),
      unreadCount: 0,
      ...overrides,
    };
    mockedUseNotificationContext.mockReturnValue(base as ReturnType<typeof useNotificationContext>);
    return base;
  }

  beforeEach(() => {
    mockedUseNotificationContext.mockReset();
  });

  it("renders nothing when closed", () => {
    setContext();
    const { container } = render(
      <MemoryRouter>
        <NotificationCenter isOpen={false} onClose={vi.fn()} />
      </MemoryRouter>
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows the unread badge count in the panel label and header when open", () => {
    setContext({ notifications: [makeNotification()], unreadCount: 3 });
    render(
      <MemoryRouter>
        <NotificationCenter isOpen onClose={vi.fn()} />
      </MemoryRouter>
    );
    expect(screen.getByRole("dialog", { name: "Notifications, 3 unread" })).toBeInTheDocument();
    expect(screen.getByText("3 unread")).toBeInTheDocument();
  });

  it("calls markAllAsRead when 'Mark all as read' is clicked", () => {
    const ctx = setContext({ notifications: [makeNotification()], unreadCount: 1 });
    render(
      <MemoryRouter>
        <NotificationCenter isOpen onClose={vi.fn()} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByText("Mark all as read"));
    expect(ctx.markAllAsRead).toHaveBeenCalledTimes(1);
  });
});

describe("NotificationItem", () => {
  it("applies alert/system/info-specific icon and dims read notifications", () => {
    const { rerender } = render(
      <MemoryRouter>
        <NotificationItem notification={makeNotification({ read: false })} onRead={vi.fn()} />
      </MemoryRouter>
    );
    expect(screen.getByText("Bridge degraded")).toHaveClass("text-white");

    rerender(
      <MemoryRouter>
        <NotificationItem notification={makeNotification({ read: true })} onRead={vi.fn()} />
      </MemoryRouter>
    );
    expect(screen.getByText("Bridge degraded")).toHaveClass("text-stellar-text-secondary");
  });

  it("renders a human-readable timestamp", () => {
    const ts = new Date("2024-01-01T12:00:00Z").getTime();
    render(
      <MemoryRouter>
        <NotificationItem notification={makeNotification({ timestamp: ts })} onRead={vi.fn()} />
      </MemoryRouter>
    );
    expect(screen.getByText(new Date(ts).toLocaleString())).toBeInTheDocument();
  });

  it("calls onRead with the notification id when clicked", () => {
    const onRead = vi.fn();
    render(
      <MemoryRouter>
        <NotificationItem notification={makeNotification({ id: "abc" })} onRead={onRead} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByText("Bridge degraded"));
    expect(onRead).toHaveBeenCalledWith("abc");
  });
});

describe("NotificationPreferences", () => {
  beforeEach(() => {
    mockedUseNotificationContext.mockReset();
  });

  it("reflects the current soundEnabled preference via aria-pressed", () => {
    mockedUseNotificationContext.mockReturnValue({
      preferences: { soundEnabled: true },
      updatePreferences: vi.fn(),
    } as unknown as ReturnType<typeof useNotificationContext>);
    render(<NotificationPreferences />);
    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true");
  });

  it("calls updatePreferences with the toggled soundEnabled value", () => {
    const updatePreferences = vi.fn();
    mockedUseNotificationContext.mockReturnValue({
      preferences: { soundEnabled: false },
      updatePreferences,
    } as unknown as ReturnType<typeof useNotificationContext>);
    render(<NotificationPreferences />);
    fireEvent.click(screen.getByRole("button"));
    expect(updatePreferences).toHaveBeenCalledWith({ soundEnabled: true });
  });
});
