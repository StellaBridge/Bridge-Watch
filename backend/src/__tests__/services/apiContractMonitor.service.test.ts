/**
 * Unit tests for apiContractMonitor.service.ts (#1888).
 *
 * Scope: the pure-function core — schema extraction, schema hashing,
 * and schema diffing. These are the pieces the drift-detection path
 * composes; getting them right is how a breaking API change gets
 * surfaced instead of silently accepted.
 *
 * The service constructor pulls knex via `getDatabase()`, so that
 * module is mocked out — the tests never touch the DB-facing methods.
 */

import { describe, it, expect, vi } from "vitest";

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => ({}),
}));

import { ApiContractMonitorService } from "../../services/apiContractMonitor.service.js";
import type {
  ApiContractEndpoint,
  ContractDrift,
} from "../../services/apiContractMonitor.service.js";

type PrivateService = ApiContractMonitorService & {
  extractSchema(body: unknown): Record<string, string>;
  hashSchema(schema: Record<string, string>): string;
  diffSchemas(
    endpoint: ApiContractEndpoint,
    previous: Record<string, string>,
    current: Record<string, string>,
    detectedAt: string,
  ): ContractDrift[];
};

const endpoint: ApiContractEndpoint = {
  id: "ep-1",
  providerKey: "horizon",
  endpointUrl: "https://horizon.example/health",
  displayName: "Horizon health",
  schemaPath: null,
  expectedFields: ["status", "core_latest_ledger"],
  enabled: true,
  lastCheckedAt: null,
  lastSchemaHash: null,
  consecutiveFailures: 0,
};

function makeService(): PrivateService {
  return new ApiContractMonitorService() as PrivateService;
}

describe("ApiContractMonitorService.extractSchema", () => {
  it("maps each top-level key to its primitive JS typeof", () => {
    const svc = makeService();
    const schema = svc.extractSchema({
      status: "healthy",
      core_latest_ledger: 12345,
      healthy: true,
      nothing: null,
    });
    // `typeof null` is `object`; the monitor treats null as a shape
    // signal of "could be anything", not a missing field.
    expect(schema).toEqual({
      status: "string",
      core_latest_ledger: "number",
      healthy: "boolean",
      nothing: "object",
    });
  });

  it("flags array fields as 'array', not 'object'", () => {
    const svc = makeService();
    expect(svc.extractSchema({ assets: [1, 2, 3] })).toEqual({ assets: "array" });
  });

  it("returns an empty schema for null or non-object input", () => {
    const svc = makeService();
    expect(svc.extractSchema(null)).toEqual({});
    expect(svc.extractSchema(42)).toEqual({});
    expect(svc.extractSchema("string")).toEqual({});
    expect(svc.extractSchema(undefined)).toEqual({});
  });
});

describe("ApiContractMonitorService.hashSchema", () => {
  it("returns a stable 16-char hex digest regardless of key order", () => {
    const svc = makeService();
    const a = svc.hashSchema({ a: "string", b: "number" });
    const b = svc.hashSchema({ b: "number", a: "string" });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it("changes when a field's type changes", () => {
    const svc = makeService();
    const before = svc.hashSchema({ status: "string" });
    const after = svc.hashSchema({ status: "number" });
    expect(before).not.toBe(after);
  });
});

describe("ApiContractMonitorService.diffSchemas", () => {
  const detectedAt = "2026-12-20T00:00:00.000Z";

  it("reports no drifts when previous and current schemas match", () => {
    const svc = makeService();
    const schema = { status: "string", core_latest_ledger: "number" };
    expect(svc.diffSchemas(endpoint, schema, schema, detectedAt)).toEqual([]);
  });

  it("flags a removed field as a breaking change", () => {
    const svc = makeService();
    const drifts = svc.diffSchemas(
      endpoint,
      { status: "string", core_latest_ledger: "number" },
      { status: "string" },
      detectedAt,
    );
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({
      changeType: "field_removed",
      severity: "breaking",
      fieldPath: "core_latest_ledger",
      previousValue: "number",
      currentValue: null,
    });
  });

  it("flags a type change on an existing field as breaking", () => {
    const svc = makeService();
    const drifts = svc.diffSchemas(
      endpoint,
      { status: "string" },
      { status: "number" },
      detectedAt,
    );
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({
      changeType: "type_changed",
      severity: "breaking",
      fieldPath: "status",
      previousValue: "string",
      currentValue: "number",
    });
  });

  it("flags an added field as non-breaking", () => {
    const svc = makeService();
    const drifts = svc.diffSchemas(
      endpoint,
      { status: "string" },
      { status: "string", version: "string" },
      detectedAt,
    );
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({
      changeType: "field_added",
      severity: "non-breaking",
      fieldPath: "version",
      previousValue: null,
      currentValue: "string",
    });
  });

  it("surfaces every drift in a mixed diff, in previous-then-current order", () => {
    const svc = makeService();
    const drifts = svc.diffSchemas(
      endpoint,
      { a: "string", b: "number", c: "boolean" },
      { a: "string", b: "string", d: "object" },
      detectedAt,
    );
    const changeTypes = drifts.map((d) => d.changeType);
    // Removal (c) and type change (b) come from the previous-keys walk;
    // addition (d) comes from the current-keys walk afterward.
    expect(changeTypes).toEqual(["type_changed", "field_removed", "field_added"]);
    expect(drifts.every((d) => d.endpointId === endpoint.id)).toBe(true);
    expect(drifts.every((d) => !d.acknowledged)).toBe(true);
  });
});
