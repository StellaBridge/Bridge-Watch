import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const VALID_UUID_1 = "11111111-1111-4111-8111-111111111111";
const VALID_UUID_2 = "22222222-2222-4222-8222-222222222222";
const ADMIN_TOKEN = "test-admin-secret-token-value";

const adminApiMocks = vi.hoisted(() => ({
  getStats: vi.fn(),
  getPendingEvents: vi.fn(),
  retryEvent: vi.fn(),
  getDeadLetterEvents: vi.fn(),
  getDeadLetterEvent: vi.fn(),
  redriveDeadLetterEvents: vi.fn(),
}));

const dbMocks = vi.hoisted(() => ({
  selectRows: vi.fn(),
  deleteRows: vi.fn(),
}));

vi.mock("../../outbox/adminApi.js", () => ({
  OutboxAdminApi: class {
    getStats = adminApiMocks.getStats;
    getPendingEvents = adminApiMocks.getPendingEvents;
    retryEvent = adminApiMocks.retryEvent;
    getDeadLetterEvents = adminApiMocks.getDeadLetterEvents;
    getDeadLetterEvent = adminApiMocks.getDeadLetterEvent;
    redriveDeadLetterEvents = adminApiMocks.redriveDeadLetterEvents;
  },
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => {
    const queryBuilder = {
      select: vi.fn().mockReturnThis(),
      where: vi.fn().mockImplementation((...args: unknown[]) => {
        if (typeof args[0] === "object" && args[0] !== null) {
          return dbMocks.selectRows(args[0]);
        }
        return queryBuilder;
      }),
      delete: vi.fn().mockImplementation(() => dbMocks.deleteRows()),
    };
    return () => queryBuilder;
  },
}));

vi.mock("../../utils/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { outboxAdminRoutes } from "../../api/routes/outbox-admin.js";

const PREFIX = "/api/v1/admin/outbox";
const AUTH_HEADERS = {
  authorization: `Bearer ${ADMIN_TOKEN}`,
};

describe("outboxAdminRoutes", () => {
  let app: FastifyInstance;
  let originalAdminToken: string | undefined;

  beforeEach(async () => {
    vi.resetAllMocks();
    originalAdminToken = process.env.ADMIN_API_TOKEN;
    process.env.ADMIN_API_TOKEN = ADMIN_TOKEN;

    adminApiMocks.getStats.mockResolvedValue({
      outbox: {
        pending: 4,
        processing: 1,
        delivered: 120,
        failed: 2,
        deadLetter: 3,
        totalEvents: 130,
      },
      deadLetter: {
        total: 3,
        byEventType: [{ eventType: "bridge.transfer", count: 3 }],
        byError: [{ error: "Timeout", count: 3 }],
      },
      dispatcher: {
        queueWaiting: 4,
        queueActive: 1,
        isRunning: true,
      },
    });

    adminApiMocks.getPendingEvents.mockResolvedValue({
      events: [{ id: VALID_UUID_1, eventType: "bridge.transfer", status: "pending" }],
      total: 1,
    });

    adminApiMocks.retryEvent.mockResolvedValue({ success: true, eventId: VALID_UUID_1 });

    adminApiMocks.getDeadLetterEvents.mockResolvedValue({
      events: [
        {
          id: VALID_UUID_1,
          outboxId: "outbox-1",
          eventType: "bridge.transfer",
          errorCount: 5,
          lastError: "Horizon timeout",
        },
      ],
      total: 1,
    });

    adminApiMocks.getDeadLetterEvent.mockResolvedValue({
      id: VALID_UUID_1,
      outboxId: "outbox-1",
      eventType: "bridge.transfer",
      payload: { txHash: "0xabc" },
      lastError: "Horizon timeout",
    });

    adminApiMocks.redriveDeadLetterEvents.mockResolvedValue({
      redriven: 1,
      failed: 0,
      eventIds: [VALID_UUID_1],
    });

    dbMocks.selectRows.mockResolvedValue([]);
    dbMocks.deleteRows.mockResolvedValue(7);

    app = Fastify();
    await app.register(outboxAdminRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    if (originalAdminToken === undefined) {
      delete process.env.ADMIN_API_TOKEN;
    } else {
      process.env.ADMIN_API_TOKEN = originalAdminToken;
    }
  });

  describe("admin authentication enforcement", () => {
    it("rejects unauthenticated requests across read and mutation routes with 401", async () => {
      const requests = [
        { method: "GET" as const, url: `${PREFIX}/stats` },
        { method: "GET" as const, url: `${PREFIX}/pending` },
        { method: "GET" as const, url: `${PREFIX}/dlq` },
        { method: "POST" as const, url: `${PREFIX}/retry/${VALID_UUID_1}` },
        {
          method: "POST" as const,
          url: `${PREFIX}/retry-batch`,
          payload: { eventIds: [VALID_UUID_1] },
        },
        { method: "POST" as const, url: `${PREFIX}/purge/delivered`, payload: { olderThanDays: 30 } },
        {
          method: "POST" as const,
          url: `${PREFIX}/dlq/redrive`,
          payload: { eventIds: [VALID_UUID_1] },
        },
      ];

      for (const req of requests) {
        const res = await app.inject(req);
        expect(res.statusCode).toBe(401);
      }

      expect(adminApiMocks.getStats).not.toHaveBeenCalled();
      expect(adminApiMocks.retryEvent).not.toHaveBeenCalled();
      expect(adminApiMocks.redriveDeadLetterEvents).not.toHaveBeenCalled();
      expect(dbMocks.deleteRows).not.toHaveBeenCalled();
    });

    it("rejects invalid bearer tokens and missing ADMIN_API_TOKEN config", async () => {
      const wrongToken = await app.inject({
        method: "POST",
        url: `${PREFIX}/retry/${VALID_UUID_1}`,
        headers: { authorization: "Bearer wrong-token" },
      });
      expect(wrongToken.statusCode).toBe(401);
      expect(wrongToken.json()).toEqual({ error: "Invalid token" });

      delete process.env.ADMIN_API_TOKEN;
      const missingEnv = await app.inject({
        method: "GET",
        url: `${PREFIX}/stats`,
        headers: AUTH_HEADERS,
      });
      expect(missingEnv.statusCode).toBe(401);
      expect(missingEnv.json()).toEqual({ error: "Invalid token" });
    });
  });

  describe("stats and paginated listing routes", () => {
    it("returns comprehensive outbox and dead-letter stats on GET /stats", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/stats`,
        headers: AUTH_HEADERS,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        outbox: { pending: 4, failed: 2, deadLetter: 3, totalEvents: 130 },
        deadLetter: { total: 3 },
        dispatcher: { isRunning: true },
      });
    });

    it("lists pending outbox events with pagination and eventType filter", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/pending?limit=25&offset=50&eventType=bridge.transfer`,
        headers: AUTH_HEADERS,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().events).toHaveLength(1);
      expect(adminApiMocks.getPendingEvents).toHaveBeenCalledWith(25, 50, "bridge.transfer");
    });

    it("lists dead-letter events with pagination and validates bounds", async () => {
      const okRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/dlq?limit=10&offset=20&eventType=bridge.transfer`,
        headers: AUTH_HEADERS,
      });
      expect(okRes.statusCode).toBe(200);
      expect(adminApiMocks.getDeadLetterEvents).toHaveBeenCalledWith(10, 20, "bridge.transfer");

      const badRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/dlq?limit=5000`,
        headers: AUTH_HEADERS,
      });
      expect(badRes.statusCode).toBe(400);
    });
  });

  describe("single-event inspection and 404 handling", () => {
    it("returns mapped event details on GET /events/:eventId", async () => {
      dbMocks.selectRows.mockResolvedValueOnce([
        {
          id: VALID_UUID_1,
          aggregate_type: "Bridge",
          aggregate_id: "eth-xlm",
          sequence_no: 42,
          event_type: "bridge.transfer",
          payload: JSON.stringify({ amount: "100" }),
          metadata: JSON.stringify({ traceId: "trace-1" }),
          status: "failed",
          retry_count: 2,
          retry_after: null,
          delivered_at: null,
          error_message: "Temporary failure",
          created_at: "2026-12-20T00:00:00.000Z",
        },
      ]);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/events/${VALID_UUID_1}`,
        headers: AUTH_HEADERS,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        id: VALID_UUID_1,
        aggregateType: "Bridge",
        aggregateId: "eth-xlm",
        sequenceNo: "42",
        eventType: "bridge.transfer",
        payload: { amount: "100" },
        metadata: { traceId: "trace-1" },
        status: "failed",
        retryCount: 2,
      });
    });

    it("returns 404 for non-existent outbox event IDs", async () => {
      dbMocks.selectRows.mockResolvedValueOnce([]);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/events/non-existent-id`,
        headers: AUTH_HEADERS,
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Event not found" });
    });

    it("returns 200 for existing DLQ event and 404 for non-existent DLQ event ID", async () => {
      const okRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/dlq/${VALID_UUID_1}`,
        headers: AUTH_HEADERS,
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json().id).toBe(VALID_UUID_1);

      adminApiMocks.getDeadLetterEvent.mockResolvedValueOnce(null);
      const missingRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/dlq/${VALID_UUID_2}`,
        headers: AUTH_HEADERS,
      });
      expect(missingRes.statusCode).toBe(404);
      expect(missingRes.json()).toEqual({ error: "Dead letter event not found" });
    });
  });

  describe("retry, purge, and DLQ redrive mutations", () => {
    it("retries a single failed event and rejects invalid UUIDs or unsuccessful retries with 400", async () => {
      const okRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/retry/${VALID_UUID_1}`,
        headers: AUTH_HEADERS,
      });
      expect(okRes.statusCode).toBe(200);
      expect(adminApiMocks.retryEvent).toHaveBeenCalledWith(VALID_UUID_1);

      adminApiMocks.retryEvent.mockResolvedValueOnce({
        success: false,
        error: "Event already delivered",
      });
      const failedRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/retry/${VALID_UUID_2}`,
        headers: AUTH_HEADERS,
      });
      expect(failedRes.statusCode).toBe(400);

      const badIdRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/retry/not-a-uuid`,
        headers: AUTH_HEADERS,
      });
      expect(badIdRes.statusCode).toBe(400);
    });

    it("retries a batch of events and summarizes succeeded vs failed counts", async () => {
      adminApiMocks.retryEvent
        .mockResolvedValueOnce({ success: true })
        .mockRejectedValueOnce(new Error("DB timeout"));

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/retry-batch`,
        headers: AUTH_HEADERS,
        payload: { eventIds: [VALID_UUID_1, VALID_UUID_2] },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: 1, failed: 1 });
    });

    it("purges old delivered events and returns deleted count", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/purge/delivered`,
        headers: AUTH_HEADERS,
        payload: { olderThanDays: 14 },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ deleted: 7, olderThanDays: 14 });
      expect(dbMocks.deleteRows).toHaveBeenCalledTimes(1);
    });

    it("redrives explicit DLQ eventIds back to pending queue", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/dlq/redrive`,
        headers: AUTH_HEADERS,
        payload: { eventIds: [VALID_UUID_1] },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ redriven: 1, failed: 0, eventIds: [VALID_UUID_1] });
      expect(adminApiMocks.redriveDeadLetterEvents).toHaveBeenCalledWith([VALID_UUID_1]);
    });

    it("redrives all DLQ entries when all=true and returns 400 when DLQ is empty or body is empty", async () => {
      const allRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/dlq/redrive`,
        headers: AUTH_HEADERS,
        payload: { all: true },
      });
      expect(allRes.statusCode).toBe(200);
      expect(adminApiMocks.getDeadLetterEvents).toHaveBeenCalledWith(1000, 0);
      expect(adminApiMocks.redriveDeadLetterEvents).toHaveBeenCalledWith([VALID_UUID_1]);

      adminApiMocks.getDeadLetterEvents.mockResolvedValueOnce({ events: [], total: 0 });
      const emptyDlq = await app.inject({
        method: "POST",
        url: `${PREFIX}/dlq/redrive`,
        headers: AUTH_HEADERS,
        payload: { all: true },
      });
      expect(emptyDlq.statusCode).toBe(400);
      expect(emptyDlq.json()).toEqual({ error: "No dead letter events to redrive" });

      const missingBody = await app.inject({
        method: "POST",
        url: `${PREFIX}/dlq/redrive`,
        headers: AUTH_HEADERS,
        payload: {},
      });
      expect(missingBody.statusCode).toBe(400);
    });
  });
});
