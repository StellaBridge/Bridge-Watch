import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../utils/logger.js", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { WebhookBatchBufferService } from "../../services/webhookBatchBuffer.service.js";

describe("WebhookBatchBufferService", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for the max-wait timer before flushing a buffered batch", async () => {
    const onFlush = vi.fn().mockResolvedValue(undefined);
    const service = new WebhookBatchBufferService(onFlush);

    service.buffer({
      endpointId: "endpoint-1",
      deliveryId: "delivery-1",
      eventType: "alert.triggered",
      payload: { alertId: "alert-1" },
      windowMs: 1000,
    });
    service.buffer({
      endpointId: "endpoint-1",
      deliveryId: "delivery-2",
      eventType: "alert.triggered",
      payload: { alertId: "alert-2" },
      windowMs: 1000,
    });

    expect(onFlush).not.toHaveBeenCalled();
    expect(service.getStatus("endpoint-1")?.eventCount).toBe(2);

    await vi.advanceTimersByTimeAsync(999);
    expect(onFlush).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onFlush).toHaveBeenCalledOnce();
    expect(onFlush).toHaveBeenCalledWith({
      endpointId: "endpoint-1",
      eventType: "alert.triggered",
      events: [{ alertId: "alert-1" }, { alertId: "alert-2" }],
      deliveryIds: ["delivery-1", "delivery-2"],
    });
    expect(service.openWindowCount).toBe(0);
  });

  it("clears the pending timer after a manual flush", async () => {
    const onFlush = vi.fn().mockResolvedValue(undefined);
    const service = new WebhookBatchBufferService(onFlush);

    service.buffer({
      endpointId: "endpoint-1",
      deliveryId: "delivery-1",
      eventType: "alert.triggered",
      payload: { alertId: "alert-1" },
      windowMs: 1000,
    });

    await expect(service.flush("endpoint-1")).resolves.toEqual({ flushed: 1 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(onFlush).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("flushes every open window and clears their timers during graceful shutdown", async () => {
    const onFlush = vi.fn().mockResolvedValue(undefined);
    const service = new WebhookBatchBufferService(onFlush);

    for (const endpointId of ["endpoint-1", "endpoint-2"]) {
      service.buffer({
        endpointId,
        deliveryId: `${endpointId}-delivery`,
        eventType: "alert.triggered",
        payload: { endpointId },
        windowMs: 1000,
      });
    }

    await service.flushAll();

    expect(onFlush).toHaveBeenCalledTimes(2);
    expect(service.openWindowCount).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onFlush).toHaveBeenCalledTimes(2);
  });
});
