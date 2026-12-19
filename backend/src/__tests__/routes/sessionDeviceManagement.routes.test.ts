/**
 * Issue #1783 — Session Device Management Route Tests
 *
 * Repository alignment note:
 * The issue text references `backend/src/api/routes/sessionDeviceManagement.routes.ts`
 * and `DELETE /api/v1/sessions/other`, which do not exist in this repository.
 * The actual session & device management route modules are:
 *   - `backend/src/api/routes/sessions.ts` (mounted at `/api/v1/sessions`)
 *   - `backend/src/api/routes/sessionDevice.routes.ts` (mounted at `/api/v1/user/devices`)
 *
 * Both route modules are exercised below against their real `SessionService` and
 * `SessionDeviceService` implementations backed by an in-memory Knex mock so token
 * hashing, validation, revocation, bulk revocation, audit logging, and device
 * isolation are tested end-to-end.
 *
 * Observed gaps vs. issue #1783 acceptance criteria (not fabricated here):
 *   - `sessions.ts` uses opaque session tokens (not JWT refresh tokens).
 *   - `DELETE /api/v1/sessions/:id` checks only the `sessions:write` scope and does
 *     not enforce session ownership (cross-user revocation returns 200, not 403).
 *   - Bulk revocation of other sessions lives at
 *     `DELETE /api/v1/sessions/users/:userId/all?exceptSessionId=<id>` and
 *     `POST /api/v1/user/devices/revoke-others` rather than `DELETE /api/v1/sessions/other`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createInMemoryDb, createAuthMiddlewareMock, type InMemoryDb } from "./helpers/routeTestHelpers.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown as InMemoryDb }));
const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => (table: string) => dbHolder.current(table),
}));

vi.mock("../../utils/logger.js", () => ({
  logger: loggerMock,
  createChildLogger: () => loggerMock,
}));

vi.mock("../../api/middleware/auth.js", () => ({
  authMiddleware: createAuthMiddlewareMock(),
}));

import { sessionsRoutes } from "../../api/routes/sessions.js";
import { sessionDeviceRoutes } from "../../api/routes/sessionDevice.routes.js";

const SESSIONS_PREFIX = "/api/v1/sessions";
const DEVICES_PREFIX = "/api/v1/user/devices";

const READ_HEADERS = { "x-test-scopes": "sessions:read", "x-test-key-id": "actor-1", "x-test-key-name": "alice" };
const WRITE_HEADERS = { "x-test-scopes": "sessions:write", "x-test-key-id": "actor-1", "x-test-key-name": "alice" };
const OTHER_USER_WRITE_HEADERS = { "x-test-scopes": "sessions:write", "x-test-key-id": "actor-2", "x-test-key-name": "bob" };
const JOBS_HEADERS = { "x-test-scopes": "jobs:trigger", "x-test-key-id": "cron-1", "x-test-key-name": "scheduler" };
const ALICE_HEADERS = { "x-test-scopes": "*", "x-test-key-id": "key-alice", "x-test-key-name": "alice" };
const BOB_HEADERS = { "x-test-scopes": "*", "x-test-key-id": "key-bob", "x-test-key-name": "bob" };

async function createSession(
  app: FastifyInstance,
  payload: {
    userId: string;
    deviceId?: string;
    deviceName?: string;
    deviceType?: "web" | "mobile" | "desktop" | "api" | "other";
    ttlSeconds?: number;
  }
) {
  const res = await app.inject({
    method: "POST",
    url: SESSIONS_PREFIX,
    headers: WRITE_HEADERS,
    payload,
  });
  expect(res.statusCode).toBe(201);
  return res.json().data as { session: Record<string, any>; token: string };
}

describe("Session & Device Management Routes (#1783)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    dbHolder.current = createInMemoryDb();

    app = Fastify();
    await app.register(sessionsRoutes, { prefix: SESSIONS_PREFIX });
    await app.register(sessionDeviceRoutes, { prefix: DEVICES_PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("sessionsRoutes (/api/v1/sessions)", () => {
    describe("GET /api/v1/sessions", () => {
      it("returns 401 without authentication and 403 without sessions:read scope", async () => {
        const unauth = await app.inject({ method: "GET", url: SESSIONS_PREFIX });
        expect(unauth.statusCode).toBe(401);

        const forbidden = await app.inject({
          method: "GET",
          url: SESSIONS_PREFIX,
          headers: WRITE_HEADERS,
        });
        expect(forbidden.statusCode).toBe(403);
      });

      it("returns active sessions filtered by userId with pagination headers", async () => {
        const alice1 = await createSession(app, { userId: "alice", deviceName: "Laptop", deviceType: "desktop" });
        const alice2 = await createSession(app, { userId: "alice", deviceName: "Phone", deviceType: "mobile" });
        await createSession(app, { userId: "bob", deviceName: "Bob Desktop", deviceType: "desktop" });

        // Revoke one of Alice's sessions so status=active filters it out
        await app.inject({
          method: "DELETE",
          url: `${SESSIONS_PREFIX}/${alice2.session.id}`,
          headers: WRITE_HEADERS,
          payload: { reason: "logout" },
        });

        const res = await app.inject({
          method: "GET",
          url: `${SESSIONS_PREFIX}?userId=alice&status=active&page=1&limit=10`,
          headers: READ_HEADERS,
        });

        expect(res.statusCode).toBe(200);
        expect(res.headers["x-total-count"]).toBe("1");
        expect(res.headers["x-total-pages"]).toBe("1");
        expect(res.headers["x-current-page"]).toBe("1");

        const body = res.json();
        expect(body.success).toBe(true);
        expect(body.data).toHaveLength(1);
        expect(body.data[0].id).toBe(alice1.session.id);
        expect(body.data[0].userId).toBe("alice");
        expect(body.data[0].status).toBe("active");
        // Token hash must never be exposed in public session responses
        expect(body.data[0]).not.toHaveProperty("token_hash");
        expect(body.data[0]).not.toHaveProperty("tokenHash");
      });

      it("returns 400 for invalid status filter query parameter", async () => {
        const res = await app.inject({
          method: "GET",
          url: `${SESSIONS_PREFIX}?status=invalid`,
          headers: READ_HEADERS,
        });
        expect(res.statusCode).toBe(400);
      });

      it("returns 500 when the database query fails", async () => {
        dbHolder.current.failNext(new Error("db offline"));
        const res = await app.inject({
          method: "GET",
          url: SESSIONS_PREFIX,
          headers: READ_HEADERS,
        });
        expect(res.statusCode).toBe(500);
        expect(res.json()).toEqual({ success: false, error: "Failed to list sessions" });
      });
    });

    describe("POST /api/v1/sessions and GET /api/v1/sessions/:id", () => {
      it("creates a session, returns an opaque token, and retrieves session by id", async () => {
        const { session, token } = await createSession(app, {
          userId: "alice",
          deviceId: "dev-1",
          deviceName: "Work Browser",
          deviceType: "web",
        });

        expect(typeof token).toBe("string");
        expect(token.length).toBeGreaterThanOrEqual(32);

        const stored = dbHolder.current.getRows("user_sessions")[0];
        expect(stored.token_hash).not.toBe(token);

        const fetchRes = await app.inject({
          method: "GET",
          url: `${SESSIONS_PREFIX}/${session.id}`,
          headers: READ_HEADERS,
        });
        expect(fetchRes.statusCode).toBe(200);
        expect(fetchRes.json().data.id).toBe(session.id);

        const missingRes = await app.inject({
          method: "GET",
          url: `${SESSIONS_PREFIX}/non-existent-id`,
          headers: READ_HEADERS,
        });
        expect(missingRes.statusCode).toBe(404);
      });

      it("rejects invalid create payloads with 400", async () => {
        const res = await app.inject({
          method: "POST",
          url: SESSIONS_PREFIX,
          headers: WRITE_HEADERS,
          payload: { userId: "", deviceType: "smartwatch" },
        });
        expect(res.statusCode).toBe(400);
      });
    });

    describe("DELETE /api/v1/sessions/:id and token invalidation", () => {
      it("revokes the specified session, invalidates its token, and preserves other sessions", async () => {
        const s1 = await createSession(app, { userId: "alice", deviceName: "Browser 1" });
        const s2 = await createSession(app, { userId: "alice", deviceName: "Browser 2" });

        const revokeRes = await app.inject({
          method: "DELETE",
          url: `${SESSIONS_PREFIX}/${s1.session.id}`,
          headers: WRITE_HEADERS,
          payload: { reason: "user_logout" },
        });

        expect(revokeRes.statusCode).toBe(200);
        expect(revokeRes.json()).toEqual({ success: true, message: "Session revoked" });

        // Revoked session token is rejected by /validate
        const validateRevoked = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/validate`,
          payload: { token: s1.token },
        });
        expect(validateRevoked.statusCode).toBe(401);

        // Other active session token remains valid
        const validateActive = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/validate`,
          payload: { token: s2.token },
        });
        expect(validateActive.statusCode).toBe(200);
        expect(validateActive.json().data.id).toBe(s2.session.id);

        // Re-revoking an already revoked session returns 404
        const revokeAgain = await app.inject({
          method: "DELETE",
          url: `${SESSIONS_PREFIX}/${s1.session.id}`,
          headers: WRITE_HEADERS,
        });
        expect(revokeAgain.statusCode).toBe(404);
      });

      it("records created and revoked events in the session audit log", async () => {
        const s1 = await createSession(app, { userId: "alice" });

        await app.inject({
          method: "DELETE",
          url: `${SESSIONS_PREFIX}/${s1.session.id}`,
          headers: WRITE_HEADERS,
          payload: { reason: "lost_device" },
        });

        const auditRes = await app.inject({
          method: "GET",
          url: `${SESSIONS_PREFIX}/${s1.session.id}/audit`,
          headers: READ_HEADERS,
        });

        expect(auditRes.statusCode).toBe(200);
        const actions = auditRes.json().data.map((entry: any) => entry.action);
        expect(actions).toContain("created");
        expect(actions).toContain("revoked");
      });

      it("documents current behavior: DELETE /:id only checks sessions:write scope, not session ownership", async () => {
        const aliceSession = await createSession(app, { userId: "alice" });

        // Note: Current implementation does not enforce ownership and returns 200 instead of 403.
        const res = await app.inject({
          method: "DELETE",
          url: `${SESSIONS_PREFIX}/${aliceSession.session.id}`,
          headers: OTHER_USER_WRITE_HEADERS,
        });
        expect(res.statusCode).toBe(200);
      });

      it("returns 400 when /validate is called without a token and 401 for unknown token", async () => {
        const missing = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/validate`,
          payload: {},
        });
        expect(missing.statusCode).toBe(400);

        const unknown = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/validate`,
          payload: { token: "does-not-exist" },
        });
        expect(unknown.statusCode).toBe(401);
      });

      it("returns 403 when caller lacks sessions:write scope", async () => {
        const aliceSession = await createSession(app, { userId: "alice" });
        const res = await app.inject({
          method: "DELETE",
          url: `${SESSIONS_PREFIX}/${aliceSession.session.id}`,
          headers: READ_HEADERS,
        });
        expect(res.statusCode).toBe(403);
      });
    });

    describe("DELETE /api/v1/sessions/users/:userId/all", () => {
      it("revokes every other session for the user while preserving exceptSessionId and other users", async () => {
        const current = await createSession(app, { userId: "alice", deviceName: "Current" });
        const other1 = await createSession(app, { userId: "alice", deviceName: "Old Laptop" });
        const other2 = await createSession(app, { userId: "alice", deviceName: "Old Phone" });
        const bobSession = await createSession(app, { userId: "bob", deviceName: "Bob Phone" });

        const res = await app.inject({
          method: "DELETE",
          url: `${SESSIONS_PREFIX}/users/alice/all?exceptSessionId=${current.session.id}`,
          headers: WRITE_HEADERS,
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, data: { revokedCount: 2 } });

        // Preserved current session stays valid
        expect(
          (await app.inject({ method: "POST", url: `${SESSIONS_PREFIX}/validate`, payload: { token: current.token } })).statusCode
        ).toBe(200);

        // Revoked sessions are invalidated
        expect(
          (await app.inject({ method: "POST", url: `${SESSIONS_PREFIX}/validate`, payload: { token: other1.token } })).statusCode
        ).toBe(401);
        expect(
          (await app.inject({ method: "POST", url: `${SESSIONS_PREFIX}/validate`, payload: { token: other2.token } })).statusCode
        ).toBe(401);

        // Bob's session is completely untouched
        expect(
          (await app.inject({ method: "POST", url: `${SESSIONS_PREFIX}/validate`, payload: { token: bobSession.token } })).statusCode
        ).toBe(200);
      });
    });

    describe("POST /api/v1/sessions/purge-expired", () => {
      it("enforces jobs:trigger scope and marks past-expiry active sessions as expired", async () => {
        const forbidden = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/purge-expired`,
          headers: WRITE_HEADERS,
        });
        expect(forbidden.statusCode).toBe(403);

        const active = await createSession(app, { userId: "alice" });
        const expired = await createSession(app, { userId: "alice" });
        const stored = dbHolder.current.tables.get("user_sessions")!.find((r) => r.id === expired.session.id)!;
        stored.expires_at = new Date(Date.now() - 60_000).toISOString();

        const res = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/purge-expired`,
          headers: JOBS_HEADERS,
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ success: true, data: { purgedCount: 1 } });

        const checkActive = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/validate`,
          payload: { token: active.token },
        });
        expect(checkActive.statusCode).toBe(200);

        const checkExpired = await app.inject({
          method: "POST",
          url: `${SESSIONS_PREFIX}/validate`,
          payload: { token: expired.token },
        });
        expect(checkExpired.statusCode).toBe(401);
      });
    });
  });

  describe("sessionDeviceRoutes (/api/v1/user/devices)", () => {
    it("registers devices, lists them per user, and validates required fields", async () => {
      const badRes = await app.inject({
        method: "POST",
        url: `${DEVICES_PREFIX}/register`,
        headers: ALICE_HEADERS,
        payload: { deviceFingerprint: "", deviceName: "Laptop" },
      });
      expect(badRes.statusCode).toBe(400);

      const d1 = await app.inject({
        method: "POST",
        url: `${DEVICES_PREFIX}/register`,
        headers: ALICE_HEADERS,
        payload: { deviceFingerprint: "fp-alice-1", deviceName: "Alice Mac", deviceType: "DESKTOP" },
      });
      expect(d1.statusCode).toBe(201);
      expect(d1.json().device.isActive).toBe(true);

      await app.inject({
        method: "POST",
        url: `${DEVICES_PREFIX}/register`,
        headers: BOB_HEADERS,
        payload: { deviceFingerprint: "fp-bob-1", deviceName: "Bob Phone", deviceType: "MOBILE" },
      });

      const listAlice = await app.inject({ method: "GET", url: DEVICES_PREFIX, headers: ALICE_HEADERS });
      expect(listAlice.statusCode).toBe(200);
      expect(listAlice.json().devices).toHaveLength(1);
      expect(listAlice.json().devices[0].userId).toBe("alice");
    });

    it("isolates device revocation per user and revokes only other active devices on /revoke-others", async () => {
      const devCurrent = (
        await app.inject({
          method: "POST",
          url: `${DEVICES_PREFIX}/register`,
          headers: ALICE_HEADERS,
          payload: { deviceFingerprint: "fp-1", deviceName: "Current" },
        })
      ).json().device;

      const devOther1 = (
        await app.inject({
          method: "POST",
          url: `${DEVICES_PREFIX}/register`,
          headers: ALICE_HEADERS,
          payload: { deviceFingerprint: "fp-2", deviceName: "Tablet" },
        })
      ).json().device;

      const devBob = (
        await app.inject({
          method: "POST",
          url: `${DEVICES_PREFIX}/register`,
          headers: BOB_HEADERS,
          payload: { deviceFingerprint: "fp-bob", deviceName: "Bob Device" },
        })
      ).json().device;

      // Bob cannot revoke Alice's device (scoped query returns 404)
      const crossUserDelete = await app.inject({
        method: "DELETE",
        url: `${DEVICES_PREFIX}/${devOther1.id}`,
        headers: BOB_HEADERS,
      });
      expect(crossUserDelete.statusCode).toBe(404);

      // Revoke Alice's other devices while preserving currentDeviceId
      const missingCurrent = await app.inject({
        method: "POST",
        url: `${DEVICES_PREFIX}/revoke-others`,
        headers: ALICE_HEADERS,
        payload: { currentDeviceId: "  " },
      });
      expect(missingCurrent.statusCode).toBe(400);

      const revokeOthers = await app.inject({
        method: "POST",
        url: `${DEVICES_PREFIX}/revoke-others`,
        headers: ALICE_HEADERS,
        payload: { currentDeviceId: devCurrent.id },
      });
      expect(revokeOthers.statusCode).toBe(200);
      expect(revokeOthers.json()).toEqual({ revokedCount: 1 });

      const aliceDevices = (
        await app.inject({ method: "GET", url: DEVICES_PREFIX, headers: ALICE_HEADERS })
      ).json().devices as Array<{ id: string; isActive: boolean }>;
      expect(aliceDevices.find((d) => d.id === devCurrent.id)?.isActive).toBe(true);
      expect(aliceDevices.find((d) => d.id === devOther1.id)?.isActive).toBe(false);

      // Bob's device remains active
      const bobDevices = (
        await app.inject({ method: "GET", url: DEVICES_PREFIX, headers: BOB_HEADERS })
      ).json().devices as Array<{ id: string; isActive: boolean }>;
      expect(bobDevices.find((d) => d.id === devBob.id)?.isActive).toBe(true);
    });

    it("toggles trust status only for the owning user's device", async () => {
      const dev = (
        await app.inject({
          method: "POST",
          url: `${DEVICES_PREFIX}/register`,
          headers: ALICE_HEADERS,
          payload: { deviceFingerprint: "fp-trust", deviceName: "Trusted Laptop" },
        })
      ).json().device;

      const crossUserTrust = await app.inject({
        method: "PATCH",
        url: `${DEVICES_PREFIX}/${dev.id}/trust`,
        headers: BOB_HEADERS,
        payload: { isTrusted: true },
      });
      expect(crossUserTrust.statusCode).toBe(404);

      const trustRes = await app.inject({
        method: "PATCH",
        url: `${DEVICES_PREFIX}/${dev.id}/trust`,
        headers: ALICE_HEADERS,
        payload: { isTrusted: true },
      });
      expect(trustRes.statusCode).toBe(200);
      expect(trustRes.json().device.isTrusted).toBe(true);
    });
  });
});
