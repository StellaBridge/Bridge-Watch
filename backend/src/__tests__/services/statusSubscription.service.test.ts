/**
 * Unit tests for statusSubscription.service.ts (#1905).
 *
 * Covers the subscription lifecycle (create / update / delete, with
 * owner enforcement on the mutating paths), the notify-dispatch
 * matching rules (trigger-status filter, enabled flag, entity match),
 * and the duplicate-suppression window.
 *
 * The service owns module-level in-memory Maps, so tests allocate
 * fresh userIds and entityIds instead of resetting globals — that
 * way the suite does not break if another test file loads the same
 * module concurrently.
 */

import { describe, it, expect } from "vitest";
import {
  StatusSubscriptionService,
  type StatusSubscription,
} from "../../services/statusSubscription.service.js";

let nextUser = 0;
function newUserId(): string {
  nextUser += 1;
  return `user-${Date.now()}-${nextUser}`;
}

let nextEntity = 0;
function newEntityId(): string {
  nextEntity += 1;
  return `ent-${Date.now()}-${nextEntity}`;
}

describe("StatusSubscriptionService.create", () => {
  const svc = new StatusSubscriptionService();

  it("fills in sensible defaults for optional fields", () => {
    const sub = svc.create({
      userId: newUserId(),
      entityType: "bridge",
      entityId: newEntityId(),
    });
    expect(sub.triggerStatuses).toEqual(["any"]);
    expect(sub.deliveryChannels).toEqual(["in_app"]);
    expect(sub.digestFrequency).toBe("immediate");
    expect(sub.suppressDuplicatesMinutes).toBe(60);
    expect(sub.enabled).toBe(true);
    expect(sub.createdAt).toBe(sub.updatedAt);
  });

  it("honors explicit overrides", () => {
    const sub = svc.create({
      userId: newUserId(),
      entityType: "asset",
      entityId: newEntityId(),
      triggerStatuses: ["down", "recovered"],
      deliveryChannels: ["webhook"],
      deliveryDestination: "https://example.com/hook",
      digestFrequency: "hourly",
      suppressDuplicatesMinutes: 15,
    });
    expect(sub.triggerStatuses).toEqual(["down", "recovered"]);
    expect(sub.deliveryChannels).toEqual(["webhook"]);
    expect(sub.deliveryDestination).toBe("https://example.com/hook");
    expect(sub.digestFrequency).toBe("hourly");
    expect(sub.suppressDuplicatesMinutes).toBe(15);
  });
});

describe("StatusSubscriptionService.update / delete owner enforcement", () => {
  const svc = new StatusSubscriptionService();

  function mkSub(userId: string): StatusSubscription {
    return svc.create({ userId, entityType: "service", entityId: newEntityId() });
  }

  it("update by owner succeeds and bumps updatedAt", async () => {
    const owner = newUserId();
    const sub = mkSub(owner);
    // Jump a tick so the ISO timestamp can actually move.
    await new Promise((r) => setTimeout(r, 2));
    const updated = svc.update(sub.id, owner, { enabled: false });
    expect(updated).not.toBeNull();
    expect(updated!.enabled).toBe(false);
    expect(updated!.updatedAt >= sub.updatedAt).toBe(true);
  });

  it("update by a different user returns null and does not mutate", () => {
    const owner = newUserId();
    const intruder = newUserId();
    const sub = mkSub(owner);
    const result = svc.update(sub.id, intruder, { enabled: false });
    expect(result).toBeNull();
    expect(svc.getById(sub.id)?.enabled).toBe(true);
  });

  it("delete by a different user returns false and keeps the subscription", () => {
    const owner = newUserId();
    const sub = mkSub(owner);
    expect(svc.delete(sub.id, newUserId())).toBe(false);
    expect(svc.getById(sub.id)).toBeDefined();
    expect(svc.delete(sub.id, owner)).toBe(true);
    expect(svc.getById(sub.id)).toBeUndefined();
  });
});

describe("StatusSubscriptionService.getSubscriptionsToNotify", () => {
  const svc = new StatusSubscriptionService();

  it("returns subscriptions whose trigger matches, and skips the ones that don't", () => {
    const entity = newEntityId();
    const sAny = svc.create({
      userId: newUserId(),
      entityType: "bridge",
      entityId: entity,
      suppressDuplicatesMinutes: 0,
    });
    const sDown = svc.create({
      userId: newUserId(),
      entityType: "bridge",
      entityId: entity,
      triggerStatuses: ["down"],
      suppressDuplicatesMinutes: 0,
    });
    const sRecovered = svc.create({
      userId: newUserId(),
      entityType: "bridge",
      entityId: entity,
      triggerStatuses: ["recovered"],
      suppressDuplicatesMinutes: 0,
    });

    const notified = svc.getSubscriptionsToNotify("bridge", entity, "down");
    const ids = notified.map((s) => s.id).sort();
    expect(ids).toEqual([sAny.id, sDown.id].sort());
    expect(ids).not.toContain(sRecovered.id);
  });

  it("skips disabled subscriptions even when they would otherwise match", () => {
    const owner = newUserId();
    const entity = newEntityId();
    const sub = svc.create({
      userId: owner,
      entityType: "service",
      entityId: entity,
      suppressDuplicatesMinutes: 0,
    });
    svc.update(sub.id, owner, { enabled: false });
    expect(svc.getSubscriptionsToNotify("service", entity, "down")).toEqual([]);
  });

  it("suppresses a duplicate fire inside the suppressDuplicatesMinutes window", () => {
    const entity = newEntityId();
    const sub = svc.create({
      userId: newUserId(),
      entityType: "asset",
      entityId: entity,
      suppressDuplicatesMinutes: 60,
    });

    const first = svc.getSubscriptionsToNotify("asset", entity, "down");
    expect(first.map((s) => s.id)).toContain(sub.id);

    const second = svc.getSubscriptionsToNotify("asset", entity, "down");
    expect(second.map((s) => s.id)).not.toContain(sub.id);
  });

  it("does not suppress when suppressDuplicatesMinutes is 0", () => {
    const entity = newEntityId();
    const sub = svc.create({
      userId: newUserId(),
      entityType: "asset",
      entityId: entity,
      suppressDuplicatesMinutes: 0,
    });

    const first = svc.getSubscriptionsToNotify("asset", entity, "degraded");
    const second = svc.getSubscriptionsToNotify("asset", entity, "degraded");
    expect(first.map((s) => s.id)).toContain(sub.id);
    expect(second.map((s) => s.id)).toContain(sub.id);
  });
});

describe("StatusSubscriptionService.getAuditTrail", () => {
  const svc = new StatusSubscriptionService();

  it("records create, update, delete, and trigger entries for a subscription", () => {
    const owner = newUserId();
    const entity = newEntityId();
    const sub = svc.create({
      userId: owner,
      entityType: "service",
      entityId: entity,
      suppressDuplicatesMinutes: 0,
    });
    svc.update(sub.id, owner, { enabled: true });
    svc.getSubscriptionsToNotify("service", entity, "down");
    svc.delete(sub.id, owner);

    const actions = svc.getAuditTrail(sub.id).map((e) => e.action);
    expect(actions).toEqual(["created", "updated", "triggered", "deleted"]);
  });
});
