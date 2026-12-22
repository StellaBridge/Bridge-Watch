import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const sourceKeyMocks = vi.hoisted(() => ({
  findActiveKey: vi.fn(),
}));

const signatureServiceMocks = vi.hoisted(() => ({
  validateSignedPayload: vi.fn(),
}));

const dbMocks = vi.hoisted(() => {
  const insert = vi.fn().mockResolvedValue([1]);
  const table = vi.fn(() => ({ insert }));
  return { table, insert, getDatabase: vi.fn(() => table) };
});

vi.mock("../../services/eventSourceKey.service.js", () => ({
  EventSourceKeyService: class {
    findActiveKey(...args: unknown[]) {
      return sourceKeyMocks.findActiveKey(...args);
    }
  },
}));

vi.mock("../../services/signatureValidation.service.js", () => ({
  validateSignedPayload: (...args: unknown[]) =>
    signatureServiceMocks.validateSignedPayload(...args),
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => dbMocks.getDatabase(),
}));

import { signatureValidationMiddleware } from "../../api/middleware/signatureValidation.js";

function makeSignedHeader(overrides: Record<string, string> = {}) {
  const parts = {
    source: overrides.source ?? "bridge-relayer",
    sig: overrides.sig ?? "deadbeef",
    ts: overrides.ts ?? new Date().toISOString(),
    payload: overrides.payload ?? Buffer.from(JSON.stringify({ id: "evt-1" })).toString("base64"),
  };
  return `source=${parts.source},sig=${parts.sig},ts=${parts.ts},payload=${parts.payload}`;
}

describe("signatureValidationMiddleware", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    dbMocks.insert.mockResolvedValue([1]);
    dbMocks.table.mockReturnValue({ insert: dbMocks.insert });
    dbMocks.getDatabase.mockReturnValue(dbMocks.table);

    sourceKeyMocks.findActiveKey.mockResolvedValue({
      source_name: "bridge-relayer",
      public_key: "-----BEGIN PUBLIC KEY-----test-----END PUBLIC KEY-----",
      algorithm: "ed25519",
      is_active: true,
    });
    signatureServiceMocks.validateSignedPayload.mockReturnValue({
      valid: true,
      ageMs: 42,
    });

    app = Fastify();
    app.post(
      "/federated-events",
      { preHandler: signatureValidationMiddleware() },
      async (request) => ({
        ok: true,
        eventSourceName: (request as any).eventSourceName,
        signatureAgeMs: (request as any).signatureAgeMs,
      }),
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("passes request through when HMAC/Ed25519 signature is valid", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/federated-events",
      headers: { "x-event-signature": makeSignedHeader() },
      payload: { ignored: true },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      eventSourceName: "bridge-relayer",
      signatureAgeMs: 42,
    });
    expect(sourceKeyMocks.findActiveKey).toHaveBeenCalledWith("bridge-relayer");
    expect(signatureServiceMocks.validateSignedPayload).toHaveBeenCalledTimes(1);
    const [signedPayload, publicKey, algorithm] =
      signatureServiceMocks.validateSignedPayload.mock.calls[0];
    expect(signedPayload).toMatchObject({
      sourceName: "bridge-relayer",
      signature: "deadbeef",
    });
    expect(publicKey).toContain("BEGIN PUBLIC KEY");
    expect(algorithm).toBe("ed25519");
    expect(dbMocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        source_name: "bridge-relayer",
        status: "accepted",
        error_message: null,
      }),
    );
  });

  it("returns 401 for invalid or tampered payload signature", async () => {
    signatureServiceMocks.validateSignedPayload.mockReturnValue({
      valid: false,
      error: "Signature verification failed",
      ageMs: 10,
    });

    const res = await app.inject({
      method: "POST",
      url: "/federated-events",
      headers: { "x-event-signature": makeSignedHeader({ sig: "tampered-signature" }) },
      payload: {},
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({
      error: "Unauthorized",
      message: "Signature verification failed",
    });
    expect(dbMocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "rejected_signature",
        error_message: "Signature verification failed",
      }),
    );
  });

  it("rejects replay/timestamp outside allowed skew window", async () => {
    signatureServiceMocks.validateSignedPayload.mockReturnValue({
      valid: false,
      error: "Signature expired: age 600001ms exceeds max 300000ms",
      ageMs: 600001,
    });

    const res = await app.inject({
      method: "POST",
      url: "/federated-events",
      headers: {
        "x-event-signature": makeSignedHeader({
          ts: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        }),
      },
      payload: {},
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().message).toContain("Signature expired");
    expect(dbMocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "rejected_timestamp",
        timestamp_age_ms: 600001,
      }),
    );
  });

  it("returns 401 when signature header is missing or malformed", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/federated-events",
      headers: { "x-event-signature": "not-a-valid-header" },
      payload: {},
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: "Unauthorized" });
    expect(sourceKeyMocks.findActiveKey).not.toHaveBeenCalled();
    expect(signatureServiceMocks.validateSignedPayload).not.toHaveBeenCalled();
  });

  it("returns 403 for unknown or inactive event source", async () => {
    sourceKeyMocks.findActiveKey.mockResolvedValue(null);

    const res = await app.inject({
      method: "POST",
      url: "/federated-events",
      headers: { "x-event-signature": makeSignedHeader({ source: "unknown-source" }) },
      payload: {},
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "Forbidden",
      message: "Unknown or inactive event source: unknown-source",
    });
    expect(signatureServiceMocks.validateSignedPayload).not.toHaveBeenCalled();
    expect(dbMocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        source_name: "unknown-source",
        status: "rejected_unknown_source",
      }),
    );
  });

  it("handles mismatched-length/abnormal signatures safely (no throw, returns 401)", async () => {
    // Simulates constant-time comparison rejecting mismatched lengths safely:
    // service returns invalid result rather than throwing.
    signatureServiceMocks.validateSignedPayload.mockReturnValue({
      valid: false,
      error: "Signature verification failed",
      ageMs: 5,
    });

    const res = await app.inject({
      method: "POST",
      url: "/federated-events",
      headers: { "x-event-signature": makeSignedHeader({ sig: "ab" }) },
      payload: {},
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({
      error: "Unauthorized",
      message: "Signature verification failed",
    });
  });

  it("handles validator exceptions defensively by returning service error payload path only on normal results", async () => {
    // Guard against malformed timestamp parsing path surfaced as invalid result.
    signatureServiceMocks.validateSignedPayload.mockReturnValue({
      valid: false,
      error: "Invalid signedAt timestamp",
    });

    const res = await app.inject({
      method: "POST",
      url: "/federated-events",
      headers: { "x-event-signature": makeSignedHeader({ ts: "not-a-date" }) },
      payload: {},
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe("Invalid signedAt timestamp");
  });
});
