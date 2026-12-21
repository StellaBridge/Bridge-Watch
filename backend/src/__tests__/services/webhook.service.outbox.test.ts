import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Knex } from "knex";

const mocks = vi.hoisted(() => ({
  publishTransactional: vi.fn(),
  redact: vi.fn(),
  recordDecision: vi.fn(),
  transaction: vi.fn(),
  tx: vi.fn(),
}));

vi.mock("../../database/connection.js", () => ({ getDatabase: vi.fn() }));
vi.mock("../../utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));
vi.mock("../../outbox/eventProducer.js", () => ({
  OutboxProducer: class {
    publishTransactional = mocks.publishTransactional;
  },
}));
vi.mock("../../privacy/redaction.service.js", () => ({
  redactionService: { redact: mocks.redact },
}));
vi.mock("../../privacy/redactionDecision.service.js", () => ({
  redactionDecisionService: { record: mocks.recordDecision },
}));

import { OutboxWebhookService } from "../../services/webhook.service.outbox.js";

const endpoint = {
  id: "endpoint-1",
  owner_address: "GOWNER",
  url: "https://hooks.example.test/alerts",
  name: "alerts",
  secret: "webhook-signing-secret",
  is_active: true,
  rate_limit_per_minute: 60,
  custom_headers: JSON.stringify({ "x-source": "bridge-watch" }),
  filter_event_types: "[]",
  is_batch_delivery_enabled: false,
  batch_window_ms: 5000,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
};

const inputPayload = { alertId: "alert-1", token: "sensitive-value" };
const redactedPayload = { alertId: "alert-1", token: "[REDACTED]" };
const delivery = {
  id: "delivery-1",
  webhook_endpoint_id: endpoint.id,
  event_type: "alert.triggered",
  payload: JSON.stringify(redactedPayload),
  status: "pending",
  attempts: 0,
  created_at: new Date("2026-01-01T00:00:00Z"),
};

describe("OutboxWebhookService", () => {
  let service: OutboxWebhookService;
  let endpointQuery: { select: ReturnType<typeof vi.fn>; where: ReturnType<typeof vi.fn> };
  let deliveryQuery: { insert: ReturnType<typeof vi.fn>; returning: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    endpointQuery = {
      select: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([endpoint]),
    };
    deliveryQuery = {
      insert: vi.fn().mockReturnThis(),
      returning: vi.fn().mockResolvedValue([delivery]),
    };
    mocks.tx.mockImplementation((table: string) =>
      table === "webhook_endpoints" ? endpointQuery : deliveryQuery,
    );
    mocks.transaction.mockImplementation(async (run: (tx: typeof mocks.tx) => unknown) =>
      run(mocks.tx),
    );
    mocks.redact.mockReturnValue({ output: redactedPayload, decision: { action: "redact" } });
    mocks.recordDecision.mockResolvedValue(undefined);
    mocks.publishTransactional.mockResolvedValue(undefined);
    service = new OutboxWebhookService({ transaction: mocks.transaction } as unknown as Knex);
  });

  it("enqueues a redacted delivery and its signing material in the same transaction", async () => {
    const result = await service.queueDelivery({
      webhookEndpointId: endpoint.id,
      eventType: "alert.triggered",
      payload: inputPayload,
    });

    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(endpointQuery.where).toHaveBeenCalledWith({ id: endpoint.id, is_active: true });
    expect(deliveryQuery.insert).toHaveBeenCalledWith(expect.objectContaining({
      webhook_endpoint_id: endpoint.id,
      payload: JSON.stringify(redactedPayload),
      status: "pending",
      attempts: 0,
    }));
    expect(mocks.publishTransactional).toHaveBeenCalledWith(
      mocks.tx,
      expect.objectContaining({
        aggregateType: "Webhook",
        aggregateId: delivery.id,
        eventType: "webhook.delivery",
        payload: expect.objectContaining({
          deliveryId: delivery.id,
          webhookEndpointId: endpoint.id,
          payload: redactedPayload,
          url: endpoint.url,
          secret: endpoint.secret,
          customHeaders: { "x-source": "bridge-watch" },
        }),
      }),
    );
    expect(mocks.redact).toHaveBeenCalledWith(inputPayload, { sink: "webhook" });
    expect(result).toEqual(expect.objectContaining({
      id: delivery.id,
      webhookEndpointId: endpoint.id,
      payload: redactedPayload,
      status: "pending",
    }));
  });

  it("propagates outbox failures so the enclosing transaction can roll back", async () => {
    mocks.publishTransactional.mockRejectedValueOnce(new Error("outbox unavailable"));

    await expect(service.queueDelivery({
      webhookEndpointId: endpoint.id,
      eventType: "alert.triggered",
      payload: inputPayload,
    })).rejects.toThrow("outbox unavailable");
  });
});
