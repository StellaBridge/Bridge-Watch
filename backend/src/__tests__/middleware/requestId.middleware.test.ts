/**
 * Unit tests for requestId.middleware.ts (#1885).
 *
 * The middleware has three jobs:
 *   1. Pick a request id — inbound X-Request-ID / X-Correlation-ID,
 *      else a fresh UUID.
 *   2. Mirror that id onto `req.requestId` and the response's
 *      X-Request-ID header so the client can correlate.
 *   3. Run the rest of the request inside an AsyncLocalStorage
 *      context so downstream code can read the id without having
 *      to thread `req` through.
 *
 * These tests cover each of those paths against a thin express-shaped
 * fake so we aren't bound to a specific framework in the unit layer.
 */

import { describe, it, expect, vi } from "vitest";
import {
  requestIdMiddleware,
  getCurrentRequestId,
  getCurrentContext,
  attachRequestIdToJob,
  getRequestIdHeaders,
} from "../../api/middleware/requestId.middleware.js";

interface FakeReq {
  headers: Record<string, string | undefined>;
  requestId?: string;
  tenant?: { id: string };
  user?: { id: string };
}

interface FakeRes {
  headers: Record<string, string>;
  setHeader(name: string, value: string): void;
}

function makeReq(headers: Record<string, string | undefined> = {}): FakeReq {
  return { headers };
}

function makeRes(): FakeRes {
  const headers: Record<string, string> = {};
  return {
    headers,
    setHeader(name, value) {
      headers[name] = value;
    },
  };
}

const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe("requestIdMiddleware", () => {
  it("generates a UUID v4 when the client did not send a request id", () => {
    const req = makeReq();
    const res = makeRes();
    const next = vi.fn();

    requestIdMiddleware(req, res, next);

    expect(req.requestId).toBeDefined();
    expect(req.requestId).toMatch(UUID_V4_RE);
    expect(res.headers["X-Request-ID"]).toBe(req.requestId);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("reuses an inbound X-Request-ID header verbatim", () => {
    const inbound = "11111111-2222-4333-8444-555555555555";
    const req = makeReq({ "x-request-id": inbound });
    const res = makeRes();

    requestIdMiddleware(req, res, vi.fn());

    expect(req.requestId).toBe(inbound);
    expect(res.headers["X-Request-ID"]).toBe(inbound);
  });

  it("falls back to X-Correlation-ID when no X-Request-ID is present", () => {
    const corr = "cccccccc-dddd-4eee-8fff-000000000000";
    const req = makeReq({ "x-correlation-id": corr });
    const res = makeRes();

    requestIdMiddleware(req, res, vi.fn());

    expect(req.requestId).toBe(corr);
    expect(res.headers["X-Request-ID"]).toBe(corr);
  });

  it("prefers X-Request-ID over X-Correlation-ID when both are present", () => {
    const req = makeReq({
      "x-request-id": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      "x-correlation-id": "11111111-2222-4333-8444-555555555555",
    });
    const res = makeRes();

    requestIdMiddleware(req, res, vi.fn());

    expect(req.requestId).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  });

  it("makes the request id and tenant/user ids visible via AsyncLocalStorage inside next()", () => {
    const req = makeReq();
    req.tenant = { id: "tenant-42" };
    req.user = { id: "user-7" };
    const res = makeRes();

    let idInsideNext: string | undefined;
    let contextInsideNext: ReturnType<typeof getCurrentContext>;
    requestIdMiddleware(req, res, () => {
      idInsideNext = getCurrentRequestId();
      contextInsideNext = getCurrentContext();
    });

    expect(idInsideNext).toBe(req.requestId);
    expect(contextInsideNext?.tenantId).toBe("tenant-42");
    expect(contextInsideNext?.userId).toBe("user-7");
    expect(contextInsideNext?.timestamp).toBeInstanceOf(Date);
    // The AsyncLocalStorage must not leak outside of `next()`.
    expect(getCurrentRequestId()).toBeUndefined();
  });

  it("generates a distinct id on every request", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 25; i++) {
      const req = makeReq();
      requestIdMiddleware(req, makeRes(), vi.fn());
      seen.add(req.requestId!);
    }
    expect(seen.size).toBe(25);
  });
});

describe("attachRequestIdToJob", () => {
  it("copies the current request id onto the job data inside a request context", () => {
    const req = makeReq();
    requestIdMiddleware(req, makeRes(), () => {
      const job = attachRequestIdToJob({ action: "ping" });
      expect(job.requestId).toBe(req.requestId);
      expect(job.action).toBe("ping");
    });
  });

  it("synthesises a UUID when there is no active request context", () => {
    const job = attachRequestIdToJob({ action: "worker-tick" });
    expect(job.requestId).toMatch(UUID_V4_RE);
  });
});

describe("getRequestIdHeaders", () => {
  it("returns an empty object outside a request context", () => {
    expect(getRequestIdHeaders()).toEqual({});
  });

  it("returns both X-Request-ID and X-Correlation-ID inside a request context", () => {
    const req = makeReq();
    requestIdMiddleware(req, makeRes(), () => {
      const headers = getRequestIdHeaders();
      expect(headers).toEqual({
        "X-Request-ID": req.requestId,
        "X-Correlation-ID": req.requestId,
      });
    });
  });
});
