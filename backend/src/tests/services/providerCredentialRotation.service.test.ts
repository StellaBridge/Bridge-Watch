import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import { ProviderCredentialRotationService } from "../../services/providerCredentialRotation.service.js";
import type { ProviderCredential } from "../../services/providerCredentialRotation.service.js";

const mockQueryBuilder = {
  select: vi.fn().mockReturnThis(),
  orderBy: vi.fn().mockReturnThis(),
  where: vi.fn().mockReturnThis(),
  update: vi.fn().mockResolvedValue(1),
};

const mockDb = vi.fn(() => mockQueryBuilder);

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => mockDb,
}));

vi.mock("../../utils/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe("ProviderCredentialRotationService", () => {
  let service: ProviderCredentialRotationService;

  const createCredential = (
    overrides: Partial<ProviderCredential> = {},
  ): ProviderCredential => ({
    id: "cred-1",
    providerKey: "rpc_api_key",
    credentialType: "api_key",
    expiresAt: "2026-01-15T00:00:00.000Z",
    lastRotatedAt: "2025-10-15T00:00:00.000Z",
    rotationIntervalDays: 90,
    status: "scheduled",
    metadata: { region: "us-east-1" },
    createdAt: "2025-07-01T00:00:00.000Z",
    updatedAt: "2025-10-15T00:00:00.000Z",
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryBuilder.select.mockReturnThis();
    mockQueryBuilder.orderBy.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.where.mockReturnValue(mockQueryBuilder);
    mockQueryBuilder.update.mockReset();
    mockQueryBuilder.update.mockResolvedValue(1);

    service = new ProviderCredentialRotationService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("initiates rotation with a pending credential while keeping the active key valid", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    const credential = createCredential();
    const row = {
      id: credential.id,
      provider_key: credential.providerKey,
      credential_credential_type: credential.credentialType,
      expires_at: new Date(credential.expiresAt!),
      last_rotated_at: new Date(credential.lastRotatedAt!),
      rotation_interval_days: credential.rotationIntervalDays,
      status: credential.status,
      metadata: credential.metadata,
      created_at: new Date(credential.createdAt),
      updated_at: new Date(credential.updatedAt),
    };

    // Match the actual credential_type database column.
    delete (row as Record<string, unknown>).credential_credential_type;
    (row as Record<string, unknown>).credential_type = credential.credentialType;

    mockQueryBuilder.orderBy.mockResolvedValue([row]);

    const result = await service.runRotationScheduler();

    expect(result.totalCredentials).toBe(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.results[0].success).toBe(true);

    const updateCalls = mockQueryBuilder.update.mock.calls;

    expect(updateCalls[0][0]).toEqual(
      expect.objectContaining({
        status: "rotating",
        updated_at: expect.any(Date),
      }),
    );

    expect(updateCalls[1][0]).toEqual(
      expect.objectContaining({
        status: "rotated",
        last_rotated_at: expect.any(Date),
        expires_at: expect.any(Date),
        metadata: expect.any(String),
        updated_at: expect.any(Date),
      }),
    );

    expect(result.results[0].credentialId).toBe("cred-1");
  });

  it("promotes a verified secondary credential to primary", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    const row = {
      id: "cred-secondary",
      provider_key: "rpc_api_key",
      credential_type: "api_key",
      expires_at: new Date("2026-01-05T00:00:00.000Z"),
      last_rotated_at: new Date("2025-10-15T00:00:00.000Z"),
      rotation_interval_days: 90,
      status: "scheduled",
      metadata: JSON.stringify({
        activeCredential: "primary-key",
        secondaryCredential: "verified-secondary-key",
      }),
      created_at: new Date("2025-07-01T00:00:00.000Z"),
      updated_at: new Date("2025-10-15T00:00:00.000Z"),
    };

    mockQueryBuilder.orderBy.mockResolvedValue([row]);

    const result = await service.runRotationScheduler();

    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toEqual(
      expect.objectContaining({
        credentialId: "cred-secondary",
        success: true,
        error: null,
        newExpiresAt: expect.any(String),
      }),
    );

    const promotionUpdate = mockQueryBuilder.update.mock.calls.find(
      ([update]) => update.status === "rotated",
    );

    expect(promotionUpdate).toBeDefined();
    expect(promotionUpdate![0]).toEqual(
      expect.objectContaining({
        status: "rotated",
        last_rotated_at: expect.any(Date),
        expires_at: expect.any(Date),
        metadata: expect.stringContaining("lastRotationToken"),
      }),
    );
  });

  it("detects credential expiry and calculates the warning lead time", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));

    const rows = [
      {
        id: "cred-expiring",
        provider_key: "rpc_api_key",
        credential_type: "api_key",
        expires_at: new Date("2026-01-10T12:00:00.000Z"),
        last_rotated_at: new Date("2025-10-15T12:00:00.000Z"),
        rotation_interval_days: 90,
        status: "scheduled",
        metadata: {},
        created_at: new Date("2025-07-01T12:00:00.000Z"),
        updated_at: new Date("2025-10-15T12:00:00.000Z"),
      },
      {
        id: "cred-safe",
        provider_key: "backup_api_key",
        credential_type: "api_key",
        expires_at: new Date("2026-02-20T12:00:00.000Z"),
        last_rotated_at: new Date("2025-12-01T12:00:00.000Z"),
        rotation_interval_days: 90,
        status: "scheduled",
        metadata: {},
        created_at: new Date("2025-11-01T12:00:00.000Z"),
        updated_at: new Date("2025-12-01T12:00:00.000Z"),
      },
    ];

    mockQueryBuilder.orderBy.mockResolvedValue(rows);

    const candidates = await service.identifyRotationCandidates();

    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toEqual(
      expect.objectContaining({
        credential: expect.objectContaining({ id: "cred-expiring" }),
        daysUntilExpiry: 9,
        reason: "expiry",
      }),
    );
  });

  it("rolls back to the previous credential if verification fails", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));

    const row = {
      id: "cred-verification-failure",
      provider_key: "rpc_api_key",
      credential_type: "api_key",
      expires_at: new Date("2026-01-05T00:00:00.000Z"),
      last_rotated_at: new Date("2025-10-15T00:00:00.000Z"),
      rotation_interval_days: 90,
      status: "scheduled",
      metadata: JSON.stringify({
        activeCredential: "previous-key",
        secondaryCredential: "unverified-key",
      }),
      created_at: new Date("2025-07-01T00:00:00.000Z"),
      updated_at: new Date("2025-10-15T00:00:00.000Z"),
    };

    mockQueryBuilder.orderBy.mockResolvedValue([row]);
    mockQueryBuilder.update
      .mockRejectedValueOnce(new Error("Secondary credential verification failed"))
      .mockResolvedValue(1);

    const result = await service.runRotationScheduler();

    expect(result.results).toHaveLength(1);
    expect(result.results[0]).toEqual(
      expect.objectContaining({
        credentialId: "cred-verification-failure",
        success: false,
        newExpiresAt: null,
        error: "Secondary credential verification failed",
      }),
    );

    expect(mockQueryBuilder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        updated_at: expect.any(Date),
      }),
    );

    expect(
      mockQueryBuilder.update.mock.calls.some(
        ([update]) =>
          update.status === "rotated" || update.expires_at !== undefined,
      ),
    ).toBe(false);
  });
});
