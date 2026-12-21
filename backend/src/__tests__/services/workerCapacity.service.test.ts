import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queueMocks = vi.hoisted(() => ({ getJobCounts: vi.fn() }));

vi.mock("../../workers/queue.js", () => ({
  QUEUE_NAME: "bridge-watch-jobs",
  JobQueue: { getInstance: () => ({ getJobCounts: queueMocks.getJobCounts }) },
}));

import { getWorkerCapacityMetrics } from "../../services/workerCapacity.service.js";

const originalConcurrency = process.env.WORKER_CONCURRENCY;

describe("getWorkerCapacityMetrics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.WORKER_CONCURRENCY = "4";
  });

  afterEach(() => {
    if (originalConcurrency === undefined) {
      delete process.env.WORKER_CONCURRENCY;
    } else {
      process.env.WORKER_CONCURRENCY = originalConcurrency;
    }
  });

  it("reports saturation, backlog pressure, and worker scaling recommendations per priority", async () => {
    queueMocks.getJobCounts.mockResolvedValue({
      "bridge-watch-jobs-critical": { active: 3, waiting: 4, delayed: 2, paused: 1, failed: 5, completed: 8 },
      "bridge-watch-jobs-high": { active: 8, waiting: 0, delayed: 0, paused: 0 },
      "bridge-watch-jobs-medium": { active: 2, waiting: 1, delayed: 0, paused: 1 },
      "bridge-watch-jobs-low": { active: 0, waiting: 0, delayed: 0, paused: 0 },
    });

    const metrics = await getWorkerCapacityMetrics();

    expect(metrics).toHaveLength(4);
    expect(metrics[0]).toEqual(expect.objectContaining({
      priority: "critical",
      concurrency: 4,
      active: 3,
      waiting: 7,
      failed: 5,
      completed: 8,
      capacityUtilization: 0.75,
      backlogPressure: 1.75,
      recommendedWorkers: 3,
    }));
    expect(metrics[1]).toEqual(expect.objectContaining({
      priority: "high",
      capacityUtilization: 1,
      backlogPressure: 0,
      recommendedWorkers: 2,
    }));
    expect(metrics[2]).toEqual(expect.objectContaining({
      priority: "medium",
      capacityUtilization: 0.5,
      backlogPressure: 0.5,
      recommendedWorkers: 1,
    }));
    expect(metrics[3]).toEqual(expect.objectContaining({
      priority: "low",
      capacityUtilization: 0,
      backlogPressure: 0,
      recommendedWorkers: 1,
    }));
  });

  it("handles zero concurrency and malformed queue counts without producing invalid metrics", async () => {
    process.env.WORKER_CONCURRENCY = "0";
    queueMocks.getJobCounts.mockResolvedValue({
      "bridge-watch-jobs-critical": { active: "not-a-number", waiting: 2, delayed: 1, paused: 0 },
    });

    const [critical] = await getWorkerCapacityMetrics();

    expect(critical).toEqual(expect.objectContaining({
      concurrency: 0,
      active: 0,
      waiting: 3,
      capacityUtilization: 0,
      backlogPressure: 3,
      recommendedWorkers: 3,
    }));
  });
});
