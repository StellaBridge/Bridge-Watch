import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  validateQueryDefinition: vi.fn(),
  createPreset: vi.fn(),
  listPresets: vi.fn(),
  getPresetById: vi.fn(),
  recordUsage: vi.fn(),
  updatePreset: vi.fn(),
  deletePreset: vi.fn(),
  getPresetVersions: vi.fn(),
  getPresetVersion: vi.fn(),
  comparePresetVersions: vi.fn(),
}));

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("../../services/queryPreset.service.js", () => ({
  queryPresetService: serviceMocks,
}));

vi.mock("../../utils/logger.js", () => ({ logger: loggerMocks }));

import { queryPresetsRoutes } from "../../api/routes/queryPresets.js";

const PREFIX = "/api/v1/query-presets";
const DEFAULT_USER = "00000000-0000-0000-0000-000000000000";
const PRESET_ID = "11111111-1111-4111-8111-111111111111";

const PRESET = {
  id: PRESET_ID,
  name: "Large transfers",
  description: "Transfers above 10k",
  category: "transfers",
  query_definition: { amount: { gt: 10000 } },
  is_shared: false,
  created_by: DEFAULT_USER,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const CREATE_BODY = {
  name: "Large transfers",
  description: "Transfers above 10k",
  category: "transfers",
  query_definition: { amount: { gt: 10000 } },
  is_shared: false,
};

describe("queryPresetsRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.validateQueryDefinition.mockResolvedValue(true);

    app = Fastify();
    app.addHook("preHandler", async (request) => {
      const userId = request.headers["x-test-user-id"];
      if (typeof userId === "string") {
        request.apiKeyAuth = {
          id: userId,
          name: "tester",
          scopes: [],
          rateLimitPerMinute: 60,
          source: "api-key",
        };
      }
    });
    await app.register(queryPresetsRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("POST /", () => {
    it("creates a preset owned by the default user", async () => {
      serviceMocks.createPreset.mockResolvedValue(PRESET);

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/`,
        payload: CREATE_BODY,
      });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual(PRESET);
      expect(serviceMocks.validateQueryDefinition).toHaveBeenCalledWith(
        CREATE_BODY.query_definition,
      );
      expect(serviceMocks.createPreset).toHaveBeenCalledWith({
        ...CREATE_BODY,
        created_by: DEFAULT_USER,
      });
    });

    it("attributes the preset to the authenticated API key", async () => {
      serviceMocks.createPreset.mockResolvedValue({ ...PRESET, created_by: "user-42" });

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/`,
        headers: { "x-test-user-id": "user-42" },
        payload: CREATE_BODY,
      });

      expect(res.statusCode).toBe(201);
      expect(serviceMocks.createPreset).toHaveBeenCalledWith(
        expect.objectContaining({ created_by: "user-42" }),
      );
    });

    it("returns 400 when the query definition is invalid", async () => {
      serviceMocks.validateQueryDefinition.mockResolvedValue(false);

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/`,
        payload: CREATE_BODY,
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "Invalid query definition format" });
      expect(serviceMocks.createPreset).not.toHaveBeenCalled();
    });

    it("returns 400 when required fields are missing", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/`,
        payload: { name: "missing category and definition" },
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.createPreset).not.toHaveBeenCalled();
    });

    it("returns 400 when the query definition is not an object", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/`,
        payload: { ...CREATE_BODY, query_definition: "not-an-object" },
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.createPreset).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.createPreset.mockRejectedValue(new Error("insert failed"));

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/`,
        payload: CREATE_BODY,
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to create query preset" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("GET /", () => {
    it("lists presets for the current user with no filters", async () => {
      serviceMocks.listPresets.mockResolvedValue([PRESET]);

      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([PRESET]);
      expect(serviceMocks.listPresets).toHaveBeenCalledWith(DEFAULT_USER, {
        category: undefined,
        is_shared: undefined,
        search: undefined,
      });
    });

    it("forwards the category and search filters", async () => {
      serviceMocks.listPresets.mockResolvedValue([]);

      await app.inject({
        method: "GET",
        url: `${PREFIX}/?category=transfers&search=large`,
      });

      expect(serviceMocks.listPresets).toHaveBeenCalledWith(DEFAULT_USER, {
        category: "transfers",
        is_shared: undefined,
        search: "large",
      });
    });

    it("maps is_shared=true to a boolean filter", async () => {
      serviceMocks.listPresets.mockResolvedValue([]);

      await app.inject({ method: "GET", url: `${PREFIX}/?is_shared=true` });

      expect(serviceMocks.listPresets).toHaveBeenCalledWith(
        DEFAULT_USER,
        expect.objectContaining({ is_shared: true }),
      );
    });

    it("treats any other is_shared value as no filter", async () => {
      serviceMocks.listPresets.mockResolvedValue([]);

      await app.inject({ method: "GET", url: `${PREFIX}/?is_shared=false` });

      expect(serviceMocks.listPresets).toHaveBeenCalledWith(
        DEFAULT_USER,
        expect.objectContaining({ is_shared: undefined }),
      );
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.listPresets.mockRejectedValue(new Error("select failed"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to list query presets" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("GET /:id", () => {
    it("returns the preset and records usage", async () => {
      serviceMocks.getPresetById.mockResolvedValue(PRESET);

      const res = await app.inject({ method: "GET", url: `${PREFIX}/${PRESET_ID}` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(PRESET);
      expect(serviceMocks.getPresetById).toHaveBeenCalledWith(PRESET_ID, DEFAULT_USER);
      expect(serviceMocks.recordUsage).toHaveBeenCalledWith(PRESET_ID);
    });

    it("returns 404 for an unknown preset", async () => {
      serviceMocks.getPresetById.mockResolvedValue(null);

      const res = await app.inject({ method: "GET", url: `${PREFIX}/${PRESET_ID}` });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Preset not found" });
      expect(serviceMocks.recordUsage).not.toHaveBeenCalled();
    });

    it("returns 404 when the preset belongs to another user", async () => {
      serviceMocks.getPresetById.mockResolvedValue(null);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}`,
        headers: { "x-test-user-id": "someone-else" },
      });

      expect(res.statusCode).toBe(404);
      expect(serviceMocks.getPresetById).toHaveBeenCalledWith(PRESET_ID, "someone-else");
    });

    it("returns 400 when the id is not a UUID", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/not-a-uuid` });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.getPresetById).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.getPresetById.mockRejectedValue(new Error("select failed"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/${PRESET_ID}` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to get query preset" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("PATCH /:id", () => {
    it("updates the preset for its owner", async () => {
      serviceMocks.updatePreset.mockResolvedValue({ ...PRESET, name: "Renamed" });

      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/${PRESET_ID}`,
        payload: { name: "Renamed", change_notes: "rename" },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ...PRESET, name: "Renamed" });
      expect(serviceMocks.updatePreset).toHaveBeenCalledWith(PRESET_ID, DEFAULT_USER, {
        name: "Renamed",
        change_notes: "rename",
        updated_by: DEFAULT_USER,
      });
    });

    it("validates a supplied query definition", async () => {
      serviceMocks.validateQueryDefinition.mockResolvedValue(false);

      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/${PRESET_ID}`,
        payload: { query_definition: { amount: { gt: -1 } } },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "Invalid query definition format" });
      expect(serviceMocks.updatePreset).not.toHaveBeenCalled();
    });

    it("returns 404 when another user owns the preset", async () => {
      serviceMocks.updatePreset.mockResolvedValue(null);

      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/${PRESET_ID}`,
        payload: { name: "Renamed" },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Preset not found or access denied" });
    });

    it("returns 400 when the id is not a UUID", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/not-a-uuid`,
        payload: { name: "Renamed" },
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.updatePreset).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.updatePreset.mockRejectedValue(new Error("update failed"));

      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/${PRESET_ID}`,
        payload: { name: "Renamed" },
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to update query preset" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("DELETE /:id", () => {
    it("deletes the preset and returns 204", async () => {
      serviceMocks.deletePreset.mockResolvedValue(true);

      const res = await app.inject({ method: "DELETE", url: `${PREFIX}/${PRESET_ID}` });

      expect(res.statusCode).toBe(204);
      expect(res.body).toBe("");
      expect(serviceMocks.deletePreset).toHaveBeenCalledWith(PRESET_ID, DEFAULT_USER);
    });

    it("returns 404 when another user owns the preset", async () => {
      serviceMocks.deletePreset.mockResolvedValue(false);

      const res = await app.inject({ method: "DELETE", url: `${PREFIX}/${PRESET_ID}` });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Preset not found or access denied" });
    });

    it("returns 400 when the id is not a UUID", async () => {
      const res = await app.inject({ method: "DELETE", url: `${PREFIX}/not-a-uuid` });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.deletePreset).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.deletePreset.mockRejectedValue(new Error("delete failed"));

      const res = await app.inject({ method: "DELETE", url: `${PREFIX}/${PRESET_ID}` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to delete query preset" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("GET /:id/versions", () => {
    it("returns the version history", async () => {
      const versions = [
        { id: "v-2", preset_id: PRESET_ID, version: "2", query_definition: { a: 2 } },
        { id: "v-1", preset_id: PRESET_ID, version: "1", query_definition: { a: 1 } },
      ];
      serviceMocks.getPresetVersions.mockResolvedValue(versions);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/versions`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(versions);
      expect(serviceMocks.getPresetVersions).toHaveBeenCalledWith(PRESET_ID, DEFAULT_USER);
    });

    it("returns an empty history when the preset has no versions", async () => {
      serviceMocks.getPresetVersions.mockResolvedValue([]);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/versions`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    });

    it("returns 400 when the id is not a UUID", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/not-a-uuid/versions` });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.getPresetVersions).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.getPresetVersions.mockRejectedValue(new Error("select failed"));

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/versions`,
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to get preset versions" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("GET /:id/versions/:version", () => {
    it("returns a single saved version", async () => {
      const version = { id: "v-2", preset_id: PRESET_ID, version: "2", query_definition: { a: 2 } };
      serviceMocks.getPresetVersion.mockResolvedValue(version);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/versions/2`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(version);
      expect(serviceMocks.getPresetVersion).toHaveBeenCalledWith(PRESET_ID, "2", DEFAULT_USER);
    });

    it("returns 404 when the version does not exist", async () => {
      serviceMocks.getPresetVersion.mockResolvedValue(null);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/versions/99`,
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Preset version not found" });
    });

    it("returns 400 when the id is not a UUID", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/not-a-uuid/versions/1`,
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.getPresetVersion).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.getPresetVersion.mockRejectedValue(new Error("select failed"));

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/versions/2`,
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to get preset version" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("GET /:id/version-comparison", () => {
    it("returns a comparison of two versions", async () => {
      const comparison = {
        preset_id: PRESET_ID,
        from: { version: "1", query_definition: { a: 1 } },
        to: { version: "2", query_definition: { a: 1, b: 2 } },
        added_fields: ["b"],
        removed_fields: [],
        changed_fields: [],
      };
      serviceMocks.comparePresetVersions.mockResolvedValue(comparison);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/version-comparison?from=1&to=2`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(comparison);
      expect(serviceMocks.comparePresetVersions).toHaveBeenCalledWith(
        PRESET_ID,
        "1",
        "2",
        DEFAULT_USER,
      );
    });

    it("returns 404 when either version is missing", async () => {
      serviceMocks.comparePresetVersions.mockResolvedValue(null);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/version-comparison?from=1&to=99`,
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Preset versions not found" });
    });

    it("returns 400 when from or to is missing", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/version-comparison?from=1`,
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.comparePresetVersions).not.toHaveBeenCalled();
    });

    it("returns 400 when the id is not a UUID", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/not-a-uuid/version-comparison?from=1&to=2`,
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.comparePresetVersions).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.comparePresetVersions.mockRejectedValue(new Error("select failed"));

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/${PRESET_ID}/version-comparison?from=1&to=2`,
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to compare preset versions" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });
});
