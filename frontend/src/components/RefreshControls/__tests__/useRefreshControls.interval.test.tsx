import { renderHook, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useRefreshControls } from "../../../hooks/useRefreshControls";

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("useRefreshControls auto-refresh interval", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not start an interval until auto-refresh is enabled", () => {
    const refetch = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(
      () =>
        useRefreshControls({
          viewId: "interval-test-disabled",
          targets: [{ id: "a", label: "A", refetch }],
          defaultIntervalMs: 1_000,
        }),
      { wrapper: createWrapper() }
    );

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(refetch).not.toHaveBeenCalled();

    expect(result.current.preferences.autoRefreshEnabled).toBe(false);
  });

  it("invokes the refetch callback on each tick once auto-refresh is enabled", async () => {
    const refetch = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(
      () =>
        useRefreshControls({
          viewId: "interval-test-enabled",
          targets: [{ id: "a", label: "A", refetch }],
          defaultIntervalMs: 1_000,
        }),
      { wrapper: createWrapper() }
    );

    act(() => {
      result.current.setAutoRefreshEnabled(true);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(refetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it("clears the interval on unmount so no further ticks fire", async () => {
    const refetch = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(
      () =>
        useRefreshControls({
          viewId: "interval-test-unmount",
          targets: [{ id: "a", label: "A", refetch }],
          defaultIntervalMs: 1_000,
        }),
      { wrapper: createWrapper() }
    );

    act(() => {
      result.current.setAutoRefreshEnabled(true);
    });

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(refetch).not.toHaveBeenCalled();
  });

  it("restarts the interval with the new cadence when refreshIntervalMs changes", async () => {
    const refetch = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(
      () =>
        useRefreshControls({
          viewId: "interval-test-cadence",
          targets: [{ id: "a", label: "A", refetch }],
          defaultIntervalMs: 1_000,
        }),
      { wrapper: createWrapper() }
    );

    act(() => {
      result.current.setAutoRefreshEnabled(true);
      result.current.setRefreshIntervalMs(2_000);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(refetch).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
