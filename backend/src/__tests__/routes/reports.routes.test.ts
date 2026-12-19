/**
 * Issue #1781 — Reports Route Tests
 *
 * Repository alignment note:
 * The issue text references `backend/src/api/routes/reports.routes.ts` and
 * `/api/v1/reports/{create,:id/status,:id/download}`, which do not exist in this
 * repository (`complianceReports.routes.ts` is already covered by
 * `complianceReports.routes.test.ts`).
 *
 * The actual asynchronous report/export job route module with job creation,
 * `pending`/`processing`/`completed`/`failed` statuses, and signed download URLs is:
 *   - `backend/src/api/routes/exports.ts` (mounted at `/api/v1/exports`)
 *
 * This suite exercises the real `exportsRoutes` and real `ExportService` backed by
 * an in-memory Knex mock while mocking external boundaries (`exportQueue`,
 * `exportQuotaService`, logger, and the nested `exportIntegrityRoutes` plugin).
 *
 * Observed gap vs. issue #1781 acceptance criteria (not fabricated here):
 *   - `GET /api/v1/exports/:exportId/download` catches all service errors and
 *     returns HTTP 400 (not 404) for non-existent or incomplete exports.
 *   - `GET /api/v1/exports/:exportId` returns HTTP 404 for non-existent IDs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createInMemoryDb, type InMemoryDb } from "./helpers/routeTestHelpers.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown as InMemoryDb }));
const queueMock = vi.hoisted(() => ({ add: vi.fn() }));
const quotaMock = vi.hoisted(() => ({
  checkQuota: vi.fn(),
  incrementExport: vi.fn(),
}));
const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => (table: string) => dbHolder.current(table),
}));

vi.mock("../../jobs/export.job.js", () => ({
  exportQueue: queueMock,
}));

vi.mock("../../services/exportQuota.service.js", () => {
  class QuotaExceededException extends Error {
    constructor(
      message: string,
      public remaining: number,
      public resetsAt: Date
    ) {
      super(message);
      this.name = "QuotaExceededException";
    }
  }
  return {
    exportQuotaService: quotaMock,
    QuotaExceededException,
  };
});

vi.mock("../../api/routes/exportIntegrity.routes.js", () => ({
  exportIntegrityRoutes: async () => {},
}));

vi.mock("../../utils/logger.js", () => ({
  logger: loggerMock,
  createChildLogger: () => loggerMock,
}));

import { exportsRoutes } from "../../api/routes/exports.js";

const PREFIX = "/api/v1/exports";

const VALID_BODY = {
  format: "csv" as const,
  dataType: "transactions" as const,
  filters: {
    startDate: "2026-01-01T00:00:00.000Z",
    endDate: "2026-01-15T00:00:00.000Z",
    assetCodes: ["USDC"],
  },
};

function seedExport(db: InMemoryDb, overrides: Record<string, any> = {}) {
  const row = {
    id: overrides.id ?? "exp-1",
    requested_by: "anonymous",
    format: "csv",
    data_type: "transactions",
    filters: JSON.stringify(VALID_BODY.filters),
    status: "pending",
    file_path: null,
    download_url: null,
    download_url_expires_at: null,
    file_size_bytes: null,
    is_compressed: false,
    error_message: null,
    email_delivery: false,
    email_address: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
  db.seed("export_history", [row]);
  return row;
}

describe("exportsRoutes — Async Report/Export Lifecycle (#1781)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    dbHolder.current = createInMemoryDb();
    quotaMock.checkQuota.mockResolvedValue({
      allowed: true,
      remaining: 9,
      resetsAt: new Date(Date.now() + 3_600_000),
    });
    quotaMock.incrementExport.mockResolvedValue(undefined);
    queueMock.add.mockResolvedValue({ id: "job-1" });

    app = Fastify();
    await app.register(exportsRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("POST /api/v1/exports (initiate async report job)", () => {
    it("creates a pending export record, increments quota, and enqueues a BullMQ job", async () => {
      const res = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(201);
      const { export: record } = res.json();
      expect(record.id).toEqual(expect.any(String));
      expect(record.status).toBe("pending");
      expect(record.format).toBe("csv");
      expect(record.data_type).toBe("transactions");
      expect(record.filters).toEqual(VALID_BODY.filters);

      expect(quotaMock.checkQuota).toHaveBeenCalledWith("anonymous", "daily");
      expect(quotaMock.incrementExport).toHaveBeenCalledWith("anonymous", "csv", 1000);
      expect(queueMock.add).toHaveBeenCalledWith(
        "process-export",
        expect.objectContaining({
          exportId: record.id,
          requestedBy: "anonymous",
          format: "csv",
          dataType: "transactions",
        }),
        expect.objectContaining({ attempts: 3 })
      );
    });

    it("returns 400 for invalid format, dataType, date range, or missing emailAddress", async () => {
      const badFormat = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: { ...VALID_BODY, format: "xlsx" },
      });
      expect(badFormat.statusCode).toBe(400);

      const badDataType = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: { ...VALID_BODY, dataType: "unknown" },
      });
      expect(badDataType.statusCode).toBe(400);

      const reversedDates = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: {
          ...VALID_BODY,
          filters: { startDate: "2026-02-01", endDate: "2026-01-01" },
        },
      });
      expect(reversedDates.statusCode).toBe(400);

      const rangeTooWide = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: {
          ...VALID_BODY,
          filters: { startDate: "2025-01-01", endDate: "2025-12-31" },
        },
      });
      expect(rangeTooWide.statusCode).toBe(400);

      const missingEmail = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: { ...VALID_BODY, emailDelivery: true },
      });
      expect(missingEmail.statusCode).toBe(400);

      expect(queueMock.add).not.toHaveBeenCalled();
    });

    it("returns 429 with Retry-After when export quota is exceeded", async () => {
      const resetsAt = new Date(Date.now() + 120_000);
      quotaMock.checkQuota.mockResolvedValue({
        allowed: false,
        remaining: 0,
        resetsAt,
      });

      const res = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(429);
      expect(Number(res.headers["retry-after"])).toBeGreaterThan(0);
      expect(res.json()).toEqual({
        error: "Daily export quota exceeded",
        remaining: 0,
        resetsAt: resetsAt.toISOString(),
      });
      expect(queueMock.add).not.toHaveBeenCalled();
    });

    it("rolls back the inserted export record if quota increment fails", async () => {
      quotaMock.incrementExport.mockRejectedValue(new Error("quota store down"));

      const res = await app.inject({
        method: "POST",
        url: PREFIX,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(400);
      expect(dbHolder.current.getRows("export_history")).toHaveLength(0);
      expect(queueMock.add).not.toHaveBeenCalled();
    });
  });

  describe("GET /api/v1/exports/:exportId (status transitions)", () => {
    it.each(["pending", "processing", "completed", "failed"] as const)(
      "returns status %s accurately",
      async (status) => {
        const row = seedExport(dbHolder.current, {
          id: `exp-${status}`,
          status,
          file_path: status === "completed" ? "/tmp/report.csv" : null,
          error_message: status === "failed" ? "worker crashed" : null,
        });

        const res = await app.inject({
          method: "GET",
          url: `${PREFIX}/${row.id}`,
        });

        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.export.id).toBe(row.id);
        expect(body.export.status).toBe(status);
        if (status === "failed") {
          expect(body.export.error_message).toBe("worker crashed");
        }
      }
    );

    it("returns 404 for a non-existent export ID", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/does-not-exist`,
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Export not found" });
    });

    it("returns 500 when the database fails", async () => {
      dbHolder.current.failNext(new Error("connection lost"));

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/exp-1`,
      });

      expect(res.statusCode).toBe(500);
      expect(loggerMock.error).toHaveBeenCalled();
    });
  });

  describe("GET /api/v1/exports/:exportId/download (signed download URL)", () => {
    it("generates and persists a signed tokenized download URL for a completed export", async () => {
      seedExport(dbHolder.current, {
        id: "exp-ready",
        status: "completed",
        file_path: "/tmp/exp-ready.csv",
      });

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/exp-ready/download`,
      });

      expect(res.statusCode).toBe(200);
      const { downloadLink } = res.json();
      expect(downloadLink.url).toMatch(/^\/api\/v1\/exports\/exp-ready\/download\?token=[a-f0-9]{64}$/);
      expect(new Date(downloadLink.expiresAt).getTime()).toBeGreaterThan(Date.now());

      const stored = dbHolder.current.getRows("export_history")[0];
      expect(stored.download_url).toBe(downloadLink.url);
      expect(stored.download_url_expires_at).toBeTruthy();
    });

    it("returns 400 (current route behavior) for non-existent, pending, processing, or fileless exports", async () => {
      const missing = await app.inject({
        method: "GET",
        url: `${PREFIX}/missing-id/download`,
      });
      expect(missing.statusCode).toBe(400);
      expect(missing.json().error).toMatch(/not found/i);

      seedExport(dbHolder.current, { id: "exp-pending", status: "pending" });
      const pending = await app.inject({
        method: "GET",
        url: `${PREFIX}/exp-pending/download`,
      });
      expect(pending.statusCode).toBe(400);
      expect(pending.json().error).toMatch(/not completed/i);

      seedExport(dbHolder.current, { id: "exp-processing", status: "processing" });
      const processing = await app.inject({
        method: "GET",
        url: `${PREFIX}/exp-processing/download`,
      });
      expect(processing.statusCode).toBe(400);
      expect(processing.json().error).toMatch(/not completed/i);

      seedExport(dbHolder.current, { id: "exp-no-file", status: "completed", file_path: null });
      const noFile = await app.inject({
        method: "GET",
        url: `${PREFIX}/exp-no-file/download`,
      });
      expect(noFile.statusCode).toBe(400);
      expect(noFile.json().error).toMatch(/file path not found/i);
    });
  });

  describe("GET /api/v1/exports and DELETE /api/v1/exports/:exportId", () => {
    it("lists exports with pagination metadata", async () => {
      seedExport(dbHolder.current, { id: "exp-1", created_at: "2026-01-01T00:00:00.000Z" });
      seedExport(dbHolder.current, { id: "exp-2", created_at: "2026-01-02T00:00:00.000Z" });
      seedExport(dbHolder.current, { id: "exp-3", created_at: "2026-01-03T00:00:00.000Z" });

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}?page=1&limit=2`,
      });

      expect(res.statusCode).toBe(200);
      const { exports: page } = res.json();
      expect(page.exports).toHaveLength(2);
      expect(page.total).toBe(3);
      expect(page.page).toBe(1);
      expect(page.limit).toBe(2);
      expect(page.totalPages).toBe(2);
      expect(page.exports[0].id).toBe("exp-3");
    });

    it("deletes an existing export with 204 and returns 400 when deleting a missing export", async () => {
      seedExport(dbHolder.current, { id: "exp-del" });

      const delRes = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/exp-del`,
      });
      expect(delRes.statusCode).toBe(204);
      expect(dbHolder.current.getRows("export_history")).toHaveLength(0);

      const missingRes = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/exp-del`,
      });
      expect(missingRes.statusCode).toBe(400);
    });
  });
});
