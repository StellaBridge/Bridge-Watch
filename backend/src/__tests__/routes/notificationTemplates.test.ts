import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  createTemplate: vi.fn(),
  getTemplate: vi.fn(),
  updateTemplate: vi.fn(),
  submitForApproval: vi.fn(),
  approveTemplate: vi.fn(),
  archiveTemplate: vi.fn(),
  previewTemplate: vi.fn(),
  validateVariables: vi.fn(),
  getAllTemplates: vi.fn(),
  getTemplateVersions: vi.fn(),
}));

vi.mock("../../services/notificationTemplate.service", () => ({
  notificationTemplateService: serviceMocks,
}));

import { notificationTemplatesRoutes } from "../../api/routes/notificationTemplates.js";

const PREFIX = "/api/v1/notification-templates";

const SAMPLE_TEMPLATE = {
  id: "tpl-001",
  name: "Bridge Depeg Alert",
  description: "Alerts operators when USDC reserve ratio drops below threshold.",
  channel: "email",
  subject: "[{{severity}}] Bridge {{bridgeName}} alert",
  body: "Bridge {{bridgeName}} reported {{metric}} at {{timestamp}}.",
  variables: ["severity", "bridgeName", "metric", "timestamp"],
  metadata: { team: "ops" },
  status: "draft",
  version: 1,
  created_by: "admin-1",
  approved_by: null,
  approved_at: null,
};

describe("notificationTemplatesRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.createTemplate.mockResolvedValue(SAMPLE_TEMPLATE);
    serviceMocks.getTemplate.mockResolvedValue(SAMPLE_TEMPLATE);
    serviceMocks.updateTemplate.mockResolvedValue({
      ...SAMPLE_TEMPLATE,
      version: 2,
      body: "Updated body for {{bridgeName}}",
    });
    serviceMocks.submitForApproval.mockResolvedValue(undefined);
    serviceMocks.approveTemplate.mockResolvedValue(undefined);
    serviceMocks.archiveTemplate.mockResolvedValue(undefined);
    serviceMocks.previewTemplate.mockResolvedValue({
      subject: "[CRITICAL] Bridge Ethereum-Stellar alert",
      body: "Bridge Ethereum-Stellar reported 0.985 at 2026-12-20T00:00:00Z.",
      variables_used: ["severity", "bridgeName", "metric", "timestamp"],
      missing_variables: [],
    });
    serviceMocks.validateVariables.mockReturnValue({
      valid: true,
      required: ["bridgeName", "severity"],
      missing: [],
      extra: [],
    });
    serviceMocks.getAllTemplates.mockResolvedValue([SAMPLE_TEMPLATE]);
    serviceMocks.getTemplateVersions.mockResolvedValue([
      {
        id: "ver-1",
        template_id: "tpl-001",
        version: 1,
        subject: SAMPLE_TEMPLATE.subject,
        body: SAMPLE_TEMPLATE.body,
        variables: SAMPLE_TEMPLATE.variables,
        created_by: "admin-1",
      },
    ]);

    app = Fastify();
    await app.register(notificationTemplatesRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("CRUD and listing routes", () => {
    it("GET / returns template list with total count and forwards filters", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/?channel=email&status=draft`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        templates: [SAMPLE_TEMPLATE],
        total: 1,
      });
      expect(serviceMocks.getAllTemplates).toHaveBeenCalledWith({
        channel: "email",
        status: "draft",
      });
    });

    it("POST / creates a notification template and returns 201", async () => {
      const payload = {
        name: SAMPLE_TEMPLATE.name,
        description: SAMPLE_TEMPLATE.description,
        channel: "email",
        subject: SAMPLE_TEMPLATE.subject,
        body: SAMPLE_TEMPLATE.body,
        metadata: { team: "ops" },
        created_by: "admin-1",
      };

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/`,
        payload,
      });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ id: "tpl-001", status: "draft", version: 1 });
      expect(serviceMocks.createTemplate).toHaveBeenCalledWith(payload);
    });

    it("GET /:templateId returns template when found and 404 when missing", async () => {
      const okRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/tpl-001`,
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json().id).toBe("tpl-001");

      serviceMocks.getTemplate.mockResolvedValueOnce(null);
      const missingRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/tpl-missing`,
      });
      expect(missingRes.statusCode).toBe(404);
      expect(missingRes.json()).toEqual({ error: "Template not found" });
    });

    it("PATCH /:templateId updates an existing template and returns 404 when missing", async () => {
      const okRes = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/tpl-001`,
        payload: {
          updates: { body: "Updated body for {{bridgeName}}" },
          updatedBy: "admin-2",
        },
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json()).toMatchObject({ id: "tpl-001", version: 2 });
      expect(serviceMocks.updateTemplate).toHaveBeenCalledWith(
        "tpl-001",
        { body: "Updated body for {{bridgeName}}" },
        "admin-2",
      );

      serviceMocks.updateTemplate.mockResolvedValueOnce(null);
      const missingRes = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/tpl-missing`,
        payload: { updates: { body: "Nope" }, updatedBy: "admin-2" },
      });
      expect(missingRes.statusCode).toBe(404);
      expect(missingRes.json()).toEqual({ error: "Template not found" });
    });

    it("GET /:templateId/versions returns version history with total count", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/tpl-001/versions`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().total).toBe(1);
      expect(res.json().versions[0]).toMatchObject({ template_id: "tpl-001", version: 1 });
      expect(serviceMocks.getTemplateVersions).toHaveBeenCalledWith("tpl-001");
    });
  });

  describe("approval lifecycle routes", () => {
    it("handles submit, approve, and archive workflow transitions", async () => {
      const submitRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/tpl-001/submit`,
      });
      expect(submitRes.statusCode).toBe(200);
      expect(submitRes.json()).toEqual({ message: "Template submitted for approval" });
      expect(serviceMocks.submitForApproval).toHaveBeenCalledWith("tpl-001");

      const approveRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/tpl-001/approve`,
        payload: { approvedBy: "approver-1" },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json()).toEqual({ message: "Template approved" });
      expect(serviceMocks.approveTemplate).toHaveBeenCalledWith("tpl-001", "approver-1");

      const archiveRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/tpl-001/archive`,
      });
      expect(archiveRes.statusCode).toBe(200);
      expect(archiveRes.json()).toEqual({ message: "Template archived" });
      expect(serviceMocks.archiveTemplate).toHaveBeenCalledWith("tpl-001");
    });
  });

  describe("preview and variable validation routes", () => {
    it("POST /:templateId/preview renders sample alert data", async () => {
      const variables = {
        severity: "CRITICAL",
        bridgeName: "Ethereum-Stellar",
        metric: "0.985",
        timestamp: "2026-12-20T00:00:00Z",
      };

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/tpl-001/preview`,
        payload: { variables },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        subject: "[CRITICAL] Bridge Ethereum-Stellar alert",
        body: "Bridge Ethereum-Stellar reported 0.985 at 2026-12-20T00:00:00Z.",
        variables_used: ["severity", "bridgeName", "metric", "timestamp"],
        missing_variables: [],
      });
      expect(serviceMocks.previewTemplate).toHaveBeenCalledWith("tpl-001", variables);
    });

    it("POST /validate validates template variables and reports missing placeholders", async () => {
      const validRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/validate`,
        payload: {
          body: "Bridge {{bridgeName}} alert",
          subject: "[{{severity}}]",
          variables: { bridgeName: "Circle", severity: "HIGH" },
        },
      });
      expect(validRes.statusCode).toBe(200);
      expect(validRes.json()).toMatchObject({ valid: true, missing: [] });
      expect(serviceMocks.validateVariables).toHaveBeenCalledWith(
        "Bridge {{bridgeName}} alert",
        "[{{severity}}]",
        { bridgeName: "Circle", severity: "HIGH" },
      );

      serviceMocks.validateVariables.mockReturnValueOnce({
        valid: false,
        required: ["bridgeName", "severity"],
        missing: ["severity"],
        extra: [],
      });
      const invalidRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/validate`,
        payload: {
          body: "Bridge {{bridgeName}}",
          subject: "[{{severity}}]",
          variables: { bridgeName: "Circle" },
        },
      });
      expect(invalidRes.statusCode).toBe(200);
      expect(invalidRes.json()).toMatchObject({ valid: false, missing: ["severity"] });
    });

    it("propagates service errors as 500 responses", async () => {
      serviceMocks.previewTemplate.mockRejectedValueOnce(new Error("Template not found"));

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/tpl-missing/preview`,
        payload: { variables: {} },
      });

      expect(res.statusCode).toBe(500);
    });
  });

  describe("scoped authorization hook enforcement", () => {
    it("blocks unauthorized create/update/approve/archive calls when mounted behind an admin guard", async () => {
      const guardedApp = Fastify();
      await guardedApp.register(
        async (scoped) => {
          scoped.addHook("preHandler", async (request, reply) => {
            if (request.method !== "GET" && request.headers["x-admin-role"] !== "admin") {
              return reply.code(403).send({ error: "Admin role required" });
            }
          });
          await scoped.register(notificationTemplatesRoutes);
        },
        { prefix: PREFIX },
      );
      await guardedApp.ready();

      try {
        const readRes = await guardedApp.inject({ method: "GET", url: `${PREFIX}/` });
        expect(readRes.statusCode).toBe(200);

        const forbiddenCreate = await guardedApp.inject({
          method: "POST",
          url: `${PREFIX}/`,
          payload: { name: "Unauthorized" },
        });
        expect(forbiddenCreate.statusCode).toBe(403);

        const forbiddenPatch = await guardedApp.inject({
          method: "PATCH",
          url: `${PREFIX}/tpl-001`,
          payload: { updates: { name: "Tampered" }, updatedBy: "guest" },
        });
        expect(forbiddenPatch.statusCode).toBe(403);

        const forbiddenApprove = await guardedApp.inject({
          method: "POST",
          url: `${PREFIX}/tpl-001/approve`,
          payload: { approvedBy: "guest" },
        });
        expect(forbiddenApprove.statusCode).toBe(403);

        expect(serviceMocks.createTemplate).not.toHaveBeenCalled();
        expect(serviceMocks.updateTemplate).not.toHaveBeenCalled();
        expect(serviceMocks.approveTemplate).not.toHaveBeenCalled();

        const allowedCreate = await guardedApp.inject({
          method: "POST",
          url: `${PREFIX}/`,
          headers: { "x-admin-role": "admin" },
          payload: { name: "Authorized", body: "Hello {{user}}" },
        });
        expect(allowedCreate.statusCode).toBe(201);
        expect(serviceMocks.createTemplate).toHaveBeenCalledTimes(1);
      } finally {
        await guardedApp.close();
      }
    });
  });
});
