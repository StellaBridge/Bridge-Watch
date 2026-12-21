import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
  post: vi.fn(),
  isAxiosError: vi.fn(),
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("axios", () => ({
  default: {
    post: mocks.post,
    isAxiosError: mocks.isAxiosError,
  },
}));
vi.mock("../../utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { rpcCapabilityDiscoveryService } from "../../services/rpcCapabilityDiscovery.service.js";

function mockDatabase() {
  const rows: Array<Record<string, unknown>> = [];
  let inserted: Record<string, unknown> | undefined;
  const query = {
    where: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue(undefined),
    insert: vi.fn((row: Record<string, unknown>) => {
      inserted = {
        id: `capability-${rows.length + 1}`,
        created_at: new Date("2026-01-01T00:00:00Z"),
        updated_at: new Date("2026-01-01T00:00:00Z"),
        ...row,
      };
      rows.push(inserted);
      return query;
    }),
    returning: vi.fn(async () => [inserted]),
  };
  mocks.getDatabase.mockReturnValue(vi.fn(() => query) as never);
  return { query, rows };
}

describe("rpcCapabilityDiscoveryService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("records supported and unsupported methods and maps returned schemas", async () => {
    const { query, rows } = mockDatabase();
    mocks.post.mockImplementation(async (_url: string, request: { method: string }) => {
      if (request.method === "eth_blockNumber") {
        return { data: { error: { code: -32601, message: "method not found" } } };
      }
      return { data: { result: { chainId: "0x1", syncing: false } } };
    });

    const capabilities = await rpcCapabilityDiscoveryService.discoverCapabilities(
      "https://rpc.example.test",
    );

    expect(capabilities.length).toBeGreaterThan(0);
    expect(query.insert).toHaveBeenCalled();
    expect(rows.find((row) => row.method_name === "eth_blockNumber")?.is_supported).toBe(false);
    expect(rows.find((row) => row.method_name === "eth_chainId")).toMatchObject({
      is_supported: true,
      response_schema: JSON.stringify({ chainId: "string", syncing: "boolean" }),
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "https://rpc.example.test",
      expect.objectContaining({ jsonrpc: "2.0", method: "eth_blockNumber" }),
      expect.objectContaining({ timeout: 5000 }),
    );
  });

  it("records all probed methods as unsupported when the endpoint is unreachable", async () => {
    const { rows } = mockDatabase();
    mocks.post.mockRejectedValue({ code: "ECONNREFUSED" });
    mocks.isAxiosError.mockReturnValue(true);

    const capabilities = await rpcCapabilityDiscoveryService.discoverCapabilities(
      "https://unreachable.example.test",
    );

    expect(capabilities.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.is_supported === false)).toBe(true);
  });
});
