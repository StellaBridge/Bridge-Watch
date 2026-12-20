import { beforeEach, describe, expect, it, vi } from "vitest";

const modelMocks = vi.hoisted(() => ({
  getByHealthCheckId: vi.fn(),
  getDependents: vi.fn(),
  getGraph: vi.fn(),
}));

vi.mock("../../database/models/healthCheckDependency.model.js", () => ({
  HealthCheckDependencyModel: class {
    getByHealthCheckId = modelMocks.getByHealthCheckId;
    getDependents = modelMocks.getDependents;
    getGraph = modelMocks.getGraph;
  },
}));
vi.mock("../../utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn() },
}));

import { HealthCheckDependencyPolicyService } from "../../services/healthCheckDependencyPolicy.service.js";

const dependency = (health_check_id: string, dependent_check_id: string) => ({
  id: `${health_check_id}-${dependent_check_id}`,
  health_check_id,
  dependent_check_id,
  dependency_type: "blocking" as const,
  failure_impact: "degraded",
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
});

describe("HealthCheckDependencyPolicyService", () => {
  let service: HealthCheckDependencyPolicyService;

  beforeEach(() => {
    vi.clearAllMocks();
    modelMocks.getByHealthCheckId.mockResolvedValue([]);
    modelMocks.getDependents.mockResolvedValue([]);
    modelMocks.getGraph.mockResolvedValue([]);
    service = new HealthCheckDependencyPolicyService();
  });

  it("validates a non-cyclic dependency chain and returns its depth", async () => {
    modelMocks.getByHealthCheckId.mockImplementation(async (id: string) => {
      if (id === "check-1") return [dependency("check-1", "check-2")];
      if (id === "check-2") return [dependency("check-2", "check-3")];
      return [];
    });

    await expect(service.validateDependencyChain("check-1")).resolves.toEqual({
      valid: true,
      hasCycles: false,
      chainDepth: 2,
    });
  });

  it("marks a cyclic chain invalid", async () => {
    modelMocks.getByHealthCheckId.mockImplementation(async (id: string) =>
      id === "check-1"
        ? [dependency("check-1", "check-2")]
        : [dependency("check-2", "check-1")],
    );

    await expect(service.validateDependencyChain("check-1")).resolves.toEqual({
      valid: false,
      hasCycles: true,
      chainDepth: 2,
    });
  });

  it("assembles a graph from dependency records", async () => {
    modelMocks.getGraph.mockResolvedValue([
      dependency("check-1", "check-2"),
      dependency("check-1", "check-3"),
      dependency("check-2", "check-4"),
    ]);

    await expect(service.getFullGraph()).resolves.toEqual(
      new Map([
        ["check-1", ["check-2", "check-3"]],
        ["check-2", ["check-4"]],
      ]),
    );
  });

  it("reports direct and indirect dependents", async () => {
    modelMocks.getDependents.mockImplementation(async (id: string) => {
      if (id === "check-1") return [dependency("check-2", "check-1")];
      if (id === "check-2") return [dependency("check-3", "check-2")];
      return [];
    });

    await expect(service.getImpactAnalysis("check-1")).resolves.toEqual({
      directDependents: ["check-2"],
      indirectDependents: ["check-3"],
      totalAffected: 2,
    });
  });
});
