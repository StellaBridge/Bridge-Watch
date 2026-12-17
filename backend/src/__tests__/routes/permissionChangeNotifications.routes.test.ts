import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  notify: vi.fn(),
  listUserNotifications: vi.fn(),
  markAsRead: vi.fn(),
  getStats: vi.fn(),
}));

vi.mock("../../services/permissionChangeNotification.service.js", () => ({
  permissionChangeNotificationService: serviceMocks,
}));

// Any request carrying `x-test-key` is authenticated as that API key name.
vi.mock("../../api/middleware/auth.js", () => ({
  authMiddleware: () => async (request: any, reply: any) => {
    const name = request.headers["x-test-key"];
    if (typeof name !== "string") {
      return reply.status(401).send({ error: "Unauthorized" });
    }
    request.apiKeyAuth = { name };
  },
}));

import { permissionChangeNotificationRoutes } from "../../api/routes/permissionChangeNotification.routes.js";

const PREFIX = "/api/v1/notifications/permission-changes";
const AUTH = { "x-test-key": "security-bot" };

const NOTIFICATION = {
  id: "n-1",
  targetUserId: "user-1",
  actorId: "security-bot",
  action: "ROLE_ASSIGNED",
  permissionOrRole: "admin",
  channels: ["IN_APP", "SLACK"],
  status: "SENT",
  details: { reason: "onboarding" },
  readAt: null,
};

describe("permissionChangeNotificationRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.notify.mockResolvedValue(NOTIFICATION);
    serviceMocks.listUserNotifications.mockResolvedValue([NOTIFICATION]);
    serviceMocks.markAsRead.mockResolvedValue({ ...NOTIFICATION, readAt: "2026-01-01T00:00:00Z" });
    serviceMocks.getStats.mockResolvedValue({ total: 1, byStatus: {}, byAction: {} });

    app = Fastify();
    await app.register(permissionChangeNotificationRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("POST / (dispatch)", () => {
    it("dispatches a role-assignment notification with the expected payload shape", async () => {
      const res = await app.inject({
        method: "POST",
        url: PREFIX,
        headers: AUTH,
        payload: {
          targetUserId: "user-1",
          action: "ROLE_ASSIGNED",
          permissionOrRole: "admin",
          channels: ["IN_APP", "SLACK"],
          details: { reason: "onboarding" },
        },
      });

      expect(res.statusCode).toBe(201);
      expect(serviceMocks.notify).toHaveBeenCalledWith({
        targetUserId: "user-1",
        actorId: "security-bot",
        action: "ROLE_ASSIGNED",
        permissionOrRole: "admin",
        channels: ["IN_APP", "SLACK"],
        details: { reason: "onboarding" },
      });
      expect(res.json().notification).toMatchObject({
        action: "ROLE_ASSIGNED",
        permissionOrRole: "admin",
        channels: ["IN_APP", "SLACK"],
      });
    });

    it("prefers an explicit actorId over the authenticated key name", async () => {
      await app.inject({
        method: "POST",
        url: PREFIX,
        headers: AUTH,
        payload: { targetUserId: "u", actorId: "alice", action: "ROLE_REVOKED", permissionOrRole: "admin" },
      });
      expect(serviceMocks.notify).toHaveBeenCalledWith(expect.objectContaining({ actorId: "alice" }));
    });

    it.each([
      ["targetUserId", { action: "ROLE_ASSIGNED", permissionOrRole: "admin" }],
      ["action", { targetUserId: "u", permissionOrRole: "admin" }],
      ["permissionOrRole", { targetUserId: "u", action: "ROLE_ASSIGNED" }],
    ])("returns 400 when %s is missing", async (_name, payload) => {
      const res = await app.inject({ method: "POST", url: PREFIX, headers: AUTH, payload });
      expect(res.statusCode).toBe(400);
      expect(serviceMocks.notify).not.toHaveBeenCalled();
    });

    it("returns 400 when dispatch fails", async () => {
      serviceMocks.notify.mockRejectedValue(new Error("channel down"));
      const res = await app.inject({
        method: "POST",
        url: PREFIX,
        headers: AUTH,
        payload: { targetUserId: "u", action: "ROLE_ASSIGNED", permissionOrRole: "admin" },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("GET / (history)", () => {
    it("returns recent permission changes for the requested user", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}?targetUserId=user-1&status=SENT&unreadOnly=true&limit=10&offset=0`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().notifications).toHaveLength(1);
      expect(serviceMocks.listUserNotifications).toHaveBeenCalledWith("user-1", {
        status: "SENT",
        unreadOnly: true,
        limit: 10,
        offset: 0,
      });
    });

    it("defaults to the authenticated caller when no targetUserId is given", async () => {
      await app.inject({ method: "GET", url: PREFIX, headers: AUTH });
      expect(serviceMocks.listUserNotifications).toHaveBeenCalledWith(
        "security-bot",
        expect.objectContaining({ unreadOnly: false })
      );
    });
  });

  describe("PATCH /:id/read", () => {
    it("marks a notification as read", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/n-1/read`,
        headers: AUTH,
        payload: { targetUserId: "user-1" },
      });
      expect(res.statusCode).toBe(200);
      expect(serviceMocks.markAsRead).toHaveBeenCalledWith("n-1", "user-1");
    });

    it("returns 404 when the notification is missing or already read", async () => {
      serviceMocks.markAsRead.mockResolvedValue(null);
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/n-1/read`,
        headers: AUTH,
        payload: {},
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("GET /stats", () => {
    it("returns notification stats", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/stats`, headers: AUTH });
      expect(res.statusCode).toBe(200);
      expect(res.json().stats.total).toBe(1);
    });
  });

  describe("authentication", () => {
    it.each([
      ["GET", ""],
      ["POST", ""],
      ["GET", "/stats"],
      ["PATCH", "/n-1/read"],
    ])("rejects unauthenticated %s %s with 401", async (method, path) => {
      const res = await app.inject({
        method: method as "GET" | "POST" | "PATCH",
        url: `${PREFIX}${path}`,
        payload: method === "GET" ? undefined : {},
      });
      expect(res.statusCode).toBe(401);
      expect(serviceMocks.notify).not.toHaveBeenCalled();
      expect(serviceMocks.listUserNotifications).not.toHaveBeenCalled();
    });
  });
});
