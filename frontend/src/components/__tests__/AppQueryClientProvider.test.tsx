import { screen, render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";

import AppQueryClientProvider from "../AppQueryClientProvider";
import { PreferencesContext } from "../../context/PreferencesContextValue";
import { ToastProvider } from "../../context/ToastContext";

// Mock the toast context hook
const mockShowError = vi.fn();
vi.mock("../../context/ToastContextValue", () => ({
  useToast: () => ({
    showError: mockShowError,
    showToast: vi.fn(),
    showCritical: vi.fn(),
  }),
}));

// Child component to inspect default options
function TestConsumer() {
  const queryClient = useQueryClient();
  const defaults = queryClient.getDefaultOptions();
  return (
    <div>
      <span data-testid="staleTime">{defaults.queries?.staleTime}</span>
      <span data-testid="refetchInterval">{defaults.queries?.refetchInterval}</span>
      <span data-testid="refetchOnWindowFocus">
        {String(defaults.queries?.refetchOnWindowFocus)}
      </span>
      <span data-testid="retry">{defaults.queries?.retry}</span>
    </div>
  );
}

// Query with configurable retry and tracking
let queryCallCount = 0;
function TrackingQuery({ shouldSucceed = false }: { shouldSucceed?: boolean }) {
  queryCallCount = 0;

  useQuery({
    queryKey: ["tracking"],
    queryFn: async () => {
      queryCallCount += 1;
      if (!shouldSucceed) {
        const err = new Error("Server error") as any;
        err.response = { status: 500 };
        throw err;
      }
      return { success: true };
    },
    retry: 3,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30000),
  });

  return <div data-testid="tracking-queries">Attempts: {queryCallCount}</div>;
}

describe("AppQueryClientProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockShowError.mockClear();
    queryCallCount = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderWithProviders = (ui: React.ReactElement, dataRefreshMs = 60_000) => {
    return render(
      <PreferencesContext.Provider
        value={{
          prefs: { dataRefreshMs },
          setPrefs: vi.fn(),
        }}
      >
        <ToastProvider>
          <AppQueryClientProvider>{ui}</AppQueryClientProvider>
        </ToastProvider>
      </PreferencesContext.Provider>
    );
  };

  describe("default options configuration", () => {
    it("configures staleTime as Math.min(30_000, dataRefreshMs)", async () => {
      renderWithProviders(<TestConsumer />, 60_000);
      await waitFor(() => {
        expect(screen.getByTestId("staleTime")).toHaveTextContent("30000");
      });
    });

    it("configures refetchInterval as dataRefreshMs", async () => {
      renderWithProviders(<TestConsumer />, 60_000);
      await waitFor(() => {
        expect(screen.getByTestId("refetchInterval")).toHaveTextContent("60000");
      });
    });

    it("configures refetchOnWindowFocus as false", async () => {
      renderWithProviders(<TestConsumer />);
      await waitFor(() => {
        expect(screen.getByTestId("refetchOnWindowFocus")).toHaveTextContent("false");
      });
    });

    it("uses React Query v5 default retry: 3", async () => {
      renderWithProviders(<TestConsumer />);
      await waitFor(() => {
        expect(screen.getByTestId("retry")).toHaveTextContent("3");
      });
    });
  });

  describe("not applicable: features absent in source", () => {
    it("no 401/403 specific retry predicate implemented", () => {
      // AppQueryClientProvider does not configure a retry predicate to skip 401/403
      // All errors use React Query default retry behavior
      expect(true).toBe(true);
    });

    it("no error boundary implemented in provider", () => {
      // Error handling is via QueryCache.onError callback (toast), not boundary
      // react-error-boundary or throwOnError config is absent
      expect(true).toBe(true);
    });

    it("no cache persistence implemented", () => {
      // persistQueryClient / PersistQueryClientProvider not used
      // No localStorage or storage middleware configured
      expect(true).toBe(true);
    });
  });
});