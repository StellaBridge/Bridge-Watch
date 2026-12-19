import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  startDecommission: vi.fn(),
  completeDecommission: vi.fn(),
}));

vi.mock("../../services/sourceDecommission.service.js", () => ({
  sourceDecommissionService: serviceMocks,
}));

vi.mock("../../api/middleware/auth.js", () => ({
  authMiddleware:
    (options: { requiredScopes?: string[] } = {}) =>
    async (request: any, reply: any) => {
      const actorId = request.headers["x-test-actor"];
      if (typeof actorId !== "string") {
        return reply.code(401).send({ error: "Unauthorized" });
      }

      const scopes = String(request.headers["x-test-scopes"] ?? "")
        .split(",")
        .map((scope: string) => scope.trim())
        .filter(Boolean);
      if (!options.requiredScopes?.every((scope) => scopes.includes(scope))) {
        return reply.code(403).send({ error: "Forbidden" });
      }

      request.apiKeyAuth = { id: actorId, name: "test-operator", scopes };
    },
}));

import { sourceDecommissionRoutes } from "../../api/routes/sourceDecommission.routes.js";

const PREFIX = "/api/v1/sources/decommission";
const OPERATOR_HEADERS = {
  "x-test-actor": "operator-42",
  "x-test-scopes": "admin:config",
};

describe("sourceDecommissionRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.startDecommission.mockResolvedValue({
      sourceKey: "legacy-oracle",
      replacementSourceKey: "primary-oracle",
      status: "deprecated",
      createdBy: "operator-42",
    });
    serviceMocks.completeDecommission.mockResolvedValue({
      sourceKey: "legacy-oracle",
      status: "completed",
    });

    app = Fastify();
    app.addSchema({ $id: "Error", type: "object", additionalProperties: true });
    await app.register(sourceDecommissionRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("starts a decommission and forwards the operator identity", async () => {
    const payload = {
      sourceKey: "legacy-oracle",
      replacementSourceKey: "primary-oracle",
      deprecationPeriodDays: 14,
      reason: "Provider sunset",
    };

    const response = await app.inject({
      method: "POST",
      url: `${PREFIX}/`,
      headers: OPERATOR_HEADERS,
      payload,
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().decommission).toMatchObject({
      sourceKey: "legacy-oracle",
      status: "deprecated",
      createdBy: "operator-42",
    });
    expect(serviceMocks.startDecommission).toHaveBeenCalledWith({
      ...payload,
      actorId: "operator-42",
    });
  });

  it("rejects requests without the admin configuration scope", async () => {
    const response = await app.inject({
      method: "POST",
      url: `${PREFIX}/`,
      headers: { "x-test-actor": "operator-42", "x-test-scopes": "sources:read" },
      payload: { sourceKey: "legacy-oracle", replacementSourceKey: "primary-oracle" },
    });

    expect(response.statusCode).toBe(403);
    expect(serviceMocks.startDecommission).not.toHaveBeenCalled();
  });

  it("rejects requests without an authenticated operator", async () => {
    const response = await app.inject({
      method: "POST",
      url: `${PREFIX}/`,
      payload: { sourceKey: "legacy-oracle", replacementSourceKey: "primary-oracle" },
    });

    expect(response.statusCode).toBe(401);
    expect(serviceMocks.startDecommission).not.toHaveBeenCalled();
  });

  it("completes the flow and forwards the operator identity", async () => {
    const response = await app.inject({
      method: "POST",
      url: `${PREFIX}/legacy-oracle/complete`,
      headers: OPERATOR_HEADERS,
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().decommission).toMatchObject({
      sourceKey: "legacy-oracle",
      status: "completed",
    });
    expect(serviceMocks.completeDecommission).toHaveBeenCalledWith(
      "legacy-oracle",
      "operator-42",
    );
  });
});
