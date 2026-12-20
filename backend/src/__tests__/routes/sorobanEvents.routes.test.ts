import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({
  getPaginatedEvents: vi.fn(),
  syncEvents: vi.fn(),
}));

vi.mock("../../services/sorobanEventIndex.service.js", () => ({
  sorobanEventIndexService: service,
}));

import { sorobanEventsRoutes } from "../../api/routes/sorobanEvents.routes.js";

describe("sorobanEventsRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    service.getPaginatedEvents.mockResolvedValue({ data: [], nextCursor: "next" });
    app = Fastify();
    await app.register(sorobanEventsRoutes, { prefix: "/api/v1/soroban/events" });
    await app.ready();
  });

  it("forwards contract, limit, and cursor filters", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/soroban/events?contractId=CABC&limit=25&cursor=page-1",
    });

    expect(response.statusCode).toBe(200);
    expect(service.getPaginatedEvents).toHaveBeenCalledWith("CABC", 25, "page-1");
  });

  it("rejects a zero page limit", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/v1/soroban/events?limit=0",
    });

    expect(response.statusCode).toBe(400);
    expect(service.getPaginatedEvents).not.toHaveBeenCalled();
  });
});
