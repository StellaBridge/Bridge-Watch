import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({
  listMetrics: vi.fn(),
}));

vi.mock("../../services/savedMetric.service.js", () => ({
  savedMetricService: service,
}));

import { savedMetricsRoutes } from "../../api/routes/savedMetrics.routes.js";

describe("savedMetricsRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    service.listMetrics.mockResolvedValue([{ id: "metric-1", name: "Volume" }]);
    app = Fastify();
    app.addHook("onRequest", async (request) => {
      (request as any).apiKeyAuth = { id: "user-1" };
    });
    await app.register(savedMetricsRoutes, { prefix: "/api/v1/saved-metrics" });
    await app.ready();
  });

  it("lists only the requesting user's saved metrics", async () => {
    const response = await app.inject({ method: "GET", url: "/api/v1/saved-metrics" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ success: true, data: [{ id: "metric-1", name: "Volume" }] });
    expect(service.listMetrics).toHaveBeenCalledWith("user-1");
  });
});
