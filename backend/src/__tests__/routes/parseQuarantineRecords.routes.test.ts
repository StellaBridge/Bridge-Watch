import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  retry: vi.fn(),
  resolve: vi.fn(),
  dispose: vi.fn(),
  stats: vi.fn(),
}));

vi.mock("../../services/parseQuarantineQueue.service.js", () => ({
  parseQuarantineQueueService: serviceMocks,
}));

// Grants the scopes listed in `x-test-scopes`; no header means unauthenticated.
vi.mock("../../api/middleware/auth.js", () => ({
  authMiddleware:
    (options: { requiredScopes?: string[] } = {}) =>
    async (request: any, reply: any) => {
      const header = request.headers["x-test-scopes"];
      if (typeof header !== "string") {
        return reply.status(401).send({ error: "Unauthorized" });
      }
      const granted = header.split(",").map((s: string) => s.trim()).filter(Boolean);
      const required = options.requiredScopes ?? [];
      if (!granted.includes("*") && !required.every((scope) => granted.includes(scope))) {
        return reply.status(403).send({ error: "Forbidden" });
      }
      request.apiKeyAuth = { name: "reviewer-1" };
    },
}));

import { parseQuarantineQueueRoutes } from "../../api/routes/parseQuarantineQueue.routes.js";

const PREFIX = "/api/v1/admin/quarantine";
const REVIEWER = { "x-test-scopes": "quarantine:manage" };
const NON_ADMIN = { "x-test-scopes": "reports:read" };

const RECORD = {
  id: "rec-1",
  source: "horizon",
  dataType: "ledger_event",
  rawPayload: { ledger: 1 },
  parseError: "Unexpected token at position 4\n    at parse (parser.ts:10:5)",
  errorCode: "PARSE_ERR",
  status: "quarantined",
  retryCount: 0,
};

describe("parseQuarantineQueueRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.list.mockResolvedValue([RECORD]);
    serviceMocks.get.mockResolvedValue(RECORD);
    serviceMocks.enqueue.mockResolvedValue(RECORD);
    serviceMocks.retry.mockResolvedValue({ ...RECORD, status: "in_review", retryCount: 1 });
    serviceMocks.resolve.mockResolvedValue({ ...RECORD, status: "resolved" });
    serviceMocks.dispose.mockResolvedValue({ ...RECORD, status: "disposed" });
    serviceMocks.stats.mockResolvedValue({ total: 1, byStatus: {}, bySource: {} });

    app = Fastify();
    await app.register(parseQuarantineQueueRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /", () => {
    it("lists quarantined records including their parse error details", async () => {
      const res = await app.inject({ method: "GET", url: PREFIX, headers: REVIEWER });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.records).toHaveLength(1);
      expect(body.records[0].parseError).toContain("at parse");
    });

    it("forwards filters and numeric pagination to the service", async () => {
      await app.inject({
        method: "GET",
        url: `${PREFIX}?status=in_review&source=horizon&dataType=ledger_event&limit=5&offset=10`,
        headers: REVIEWER,
      });

      expect(serviceMocks.list).toHaveBeenCalledWith({
        status: "in_review",
        source: "horizon",
        dataType: "ledger_event",
        limit: 5,
        offset: 10,
      });
    });
  });

  describe("GET /:id", () => {
    it("returns a single record", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/rec-1`, headers: REVIEWER });
      expect(res.statusCode).toBe(200);
      expect(res.json().record.id).toBe("rec-1");
    });

    it("returns 404 when the record does not exist", async () => {
      serviceMocks.get.mockResolvedValue(null);
      const res = await app.inject({ method: "GET", url: `${PREFIX}/missing`, headers: REVIEWER });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("POST /:id/retry (replay)", () => {
    it("re-submits the record for processing as the authenticated actor", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/rec-1/retry`,
        headers: REVIEWER,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.retry).toHaveBeenCalledWith("rec-1", "reviewer-1");
      expect(res.json().record.retryCount).toBe(1);
    });

    it("returns 404 when the record is missing or not retryable", async () => {
      serviceMocks.retry.mockResolvedValue(null);
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/rec-1/retry`,
        headers: REVIEWER,
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("POST /:id/dispose (discard)", () => {
    it("discards the record and records the reviewer and note for the audit trail", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/rec-1/dispose`,
        headers: REVIEWER,
        payload: { note: "corrupted payload" },
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.dispose).toHaveBeenCalledWith("rec-1", "reviewer-1", "corrupted payload");
      expect(res.json().record.status).toBe("disposed");
    });

    it("returns 404 when the record does not exist", async () => {
      serviceMocks.dispose.mockResolvedValue(null);
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/nope/dispose`,
        headers: REVIEWER,
        payload: {},
      });
      expect(res.statusCode).toBe(404);
    });

    it("returns 400 when the status transition is invalid", async () => {
      serviceMocks.dispose.mockRejectedValue(new Error("Invalid transition"));
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/rec-1/dispose`,
        headers: REVIEWER,
        payload: {},
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("POST /:id/resolve", () => {
    it("resolves the record with a note", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/rec-1/resolve`,
        headers: REVIEWER,
        payload: { note: "parser fixed" },
      });
      expect(res.statusCode).toBe(200);
      expect(serviceMocks.resolve).toHaveBeenCalledWith("rec-1", "reviewer-1", "parser fixed");
    });
  });

  describe("POST /", () => {
    it("enqueues a failed-parse record", async () => {
      const res = await app.inject({
        method: "POST",
        url: PREFIX,
        headers: REVIEWER,
        payload: { source: "horizon", dataType: "ledger_event", rawPayload: {}, parseError: "bad" },
      });
      expect(res.statusCode).toBe(201);
      expect(serviceMocks.enqueue).toHaveBeenCalled();
    });

    it("returns 400 when parseError is missing", async () => {
      const res = await app.inject({
        method: "POST",
        url: PREFIX,
        headers: REVIEWER,
        payload: { source: "horizon", dataType: "ledger_event", rawPayload: {} },
      });
      expect(res.statusCode).toBe(400);
      expect(serviceMocks.enqueue).not.toHaveBeenCalled();
    });
  });

  describe("GET /stats and /statuses", () => {
    it("returns stats", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/stats`, headers: REVIEWER });
      expect(res.statusCode).toBe(200);
      expect(res.json().stats.total).toBe(1);
    });

    it("returns the valid status list", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/statuses`, headers: REVIEWER });
      expect(res.json().statuses).toEqual(
        expect.arrayContaining(["quarantined", "in_review", "resolved", "disposed", "failed"])
      );
    });
  });

  describe("access control", () => {
    const cases: Array<[string, string, string]> = [
      ["GET", "", "list"],
      ["GET", "/rec-1", "get"],
      ["POST", "/rec-1/retry", "retry"],
      ["POST", "/rec-1/dispose", "dispose"],
    ];

    it.each(cases)("rejects callers without the quarantine scope with 403 (%s %s)", async (method, path) => {
      const res = await app.inject({
        method: method as "GET" | "POST",
        url: `${PREFIX}${path}`,
        headers: NON_ADMIN,
        payload: method === "POST" ? {} : undefined,
      });
      expect(res.statusCode).toBe(403);
    });

    it.each(cases)("rejects unauthenticated callers with 401 (%s %s)", async (method, path) => {
      const res = await app.inject({
        method: method as "GET" | "POST",
        url: `${PREFIX}${path}`,
        payload: method === "POST" ? {} : undefined,
      });
      expect(res.statusCode).toBe(401);
    });

    it("does not call the service for a rejected caller", async () => {
      await app.inject({ method: "POST", url: `${PREFIX}/rec-1/dispose`, headers: NON_ADMIN, payload: {} });
      expect(serviceMocks.dispose).not.toHaveBeenCalled();
    });
  });
});
