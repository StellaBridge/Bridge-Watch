/**
 * Unit tests for drainProtection.middleware.ts (#1882).
 *
 * The middleware refuses mutating requests (and all requests in
 * `force` mode) while the service is draining, but always lets
 * exempt paths through so health probes and the drain-control API
 * still work. In every case the in-flight counter is incremented
 * at the start of the request and decremented on reply finish.
 *
 * The drain service is a singleton; we mock it with vi.hoisted so
 * every path is observable from the test without touching the real
 * database/queues the service wires into.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const drainMocks = vi.hoisted(() => ({
  incrementInFlight: vi.fn(),
  decrementInFlight: vi.fn(),
  isDraining: vi.fn(() => false),
  getMode: vi.fn(() => "graceful" as "graceful" | "force" | "read_only"),
  getState: vi.fn(() => "ACTIVE" as const),
}));

vi.mock("../../services/drainProtocol.service.js", () => ({
  drainProtocolService: {
    incrementInFlight: drainMocks.incrementInFlight,
    decrementInFlight: drainMocks.decrementInFlight,
    isDraining: drainMocks.isDraining,
    getMode: drainMocks.getMode,
    getState: drainMocks.getState,
  },
}));

import { registerDrainProtectionMiddleware } from "../../api/middleware/drainProtection.middleware.js";

async function buildServer(): Promise<FastifyInstance> {
  const server = Fastify({ logger: false });
  await registerDrainProtectionMiddleware(server);
  server.get("/health", async () => ({ ok: true }));
  server.get("/api/v1/items", async () => ({ ok: true }));
  server.post("/api/v1/items", async () => ({ ok: true }));
  server.delete("/api/v1/items/:id", async () => ({ ok: true }));
  return server;
}

describe("drainProtection middleware", () => {
  let server: FastifyInstance;

  beforeEach(async () => {
    for (const fn of Object.values(drainMocks)) fn.mockReset?.();
    drainMocks.isDraining.mockReturnValue(false);
    drainMocks.getMode.mockReturnValue("graceful");
    drainMocks.getState.mockReturnValue("ACTIVE");
    server = await buildServer();
  });

  afterEach(async () => {
    await server.close();
  });

  it("lets a GET through when the service is not draining", async () => {
    const res = await server.inject({ method: "GET", url: "/api/v1/items" });
    expect(res.statusCode).toBe(200);
    expect(drainMocks.incrementInFlight).toHaveBeenCalledTimes(1);
  });

  it("lets a POST through when the service is not draining", async () => {
    const res = await server.inject({ method: "POST", url: "/api/v1/items" });
    expect(res.statusCode).toBe(200);
  });

  it("rejects mutating methods with 503 + Retry-After when draining", async () => {
    drainMocks.isDraining.mockReturnValue(true);
    drainMocks.getMode.mockReturnValue("graceful");
    drainMocks.getState.mockReturnValue("DRAINING");

    const post = await server.inject({ method: "POST", url: "/api/v1/items" });
    expect(post.statusCode).toBe(503);
    expect(post.headers["retry-after"]).toBe("30");
    const body = post.json();
    expect(body).toMatchObject({
      error: "Service Unavailable",
      state: "DRAINING",
      retryAfterSeconds: 30,
    });

    const del = await server.inject({ method: "DELETE", url: "/api/v1/items/42" });
    expect(del.statusCode).toBe(503);
  });

  it("still lets GET through under graceful drain so readers can finish", async () => {
    drainMocks.isDraining.mockReturnValue(true);
    drainMocks.getMode.mockReturnValue("graceful");

    const res = await server.inject({ method: "GET", url: "/api/v1/items" });
    expect(res.statusCode).toBe(200);
  });

  it("rejects even GETs when the mode is 'force'", async () => {
    drainMocks.isDraining.mockReturnValue(true);
    drainMocks.getMode.mockReturnValue("force");
    drainMocks.getState.mockReturnValue("DRAINING");

    const res = await server.inject({ method: "GET", url: "/api/v1/items" });
    expect(res.statusCode).toBe(503);
  });

  it("never blocks an exempt path, even while draining in force mode", async () => {
    drainMocks.isDraining.mockReturnValue(true);
    drainMocks.getMode.mockReturnValue("force");

    const res = await server.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
  });

  it("increments on request and decrements on reply finish", async () => {
    await server.inject({ method: "GET", url: "/api/v1/items" });
    // Fastify fires `finish` synchronously after the response is written
    // when using `inject`, so by the time `inject` resolves the hook has run.
    expect(drainMocks.incrementInFlight).toHaveBeenCalledTimes(1);
    expect(drainMocks.decrementInFlight).toHaveBeenCalledTimes(1);
  });
});
