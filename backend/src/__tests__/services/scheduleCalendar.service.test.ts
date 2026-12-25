import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRepeatableJobs: vi.fn(),
  listActiveSubscriptions: vi.fn(),
  listActiveSchedules: vi.fn(),
}));

vi.mock("../../workers/queue.js", () => ({
  QUEUE_NAME: "bridge-watch-jobs",
  JobQueue: { getInstance: () => ({ getRepeatableJobs: mocks.getRepeatableJobs }) },
}));

vi.mock("../../services/digestScheduler.service.js", () => ({
  DigestSchedulerService: { getInstance: () => ({ listActiveSubscriptions: mocks.listActiveSubscriptions }) },
}));

vi.mock("../../services/reportScheduling.service.js", () => ({
  ReportSchedulingService: { getInstance: () => ({ listActiveSchedules: mocks.listActiveSchedules }) },
}));

import { ScheduleCalendarService } from "../../services/scheduleCalendar.service.js";

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub-1",
    userAddress: "GUSER",
    email: "user@example.com",
    dailyEnabled: true,
    weeklyEnabled: true,
    timezone: "UTC",
    preferredHour: 9,
    preferredDayOfWeek: 1,
    quietHours: { start: 22, end: 7 },
    includedAlertTypes: [],
    includedSeverities: [],
    includeTrends: true,
    includeUnresolved: true,
    isActive: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function reportSchedule(overrides: Record<string, unknown> = {}) {
  return {
    id: "sched-1",
    templateId: "template-1",
    frequency: "daily",
    userAddress: "GUSER",
    email: "user@example.com",
    timezone: "UTC",
    preferredHour: 9,
    preferredDayOfWeek: undefined,
    quietHours: { start: 22, end: 7 },
    destinations: ["email"],
    isActive: true,
    dailyEnabled: true,
    weeklyEnabled: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("ScheduleCalendarService (#1899)", () => {
  let service: ScheduleCalendarService;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRepeatableJobs.mockResolvedValue([]);
    mocks.listActiveSubscriptions.mockResolvedValue([]);
    mocks.listActiveSchedules.mockResolvedValue([]);
    service = ScheduleCalendarService.getInstance();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns repeatable jobs with cron cadence and no timezone pinning", async () => {
    const nextRunAt = new Date("2026-06-01T10:30:00Z");
    mocks.getRepeatableJobs.mockResolvedValue([
      { queue: "bridge-watch-jobs-critical", name: "price-aggregate", pattern: "*/5 * * * *", every: null, nextRunAt },
    ]);

    const calendar = await service.getCalendar();

    expect(calendar.repeatableJobs).toEqual([
      {
        kind: "repeatable-job",
        name: "bridge-watch-jobs-critical/price-aggregate",
        cadence: "*/5 * * * *",
        timezone: null,
        nextRunAt,
      },
    ]);
  });

  it("falls back to an every-N-ms cadence and then to unknown when no pattern is stored", async () => {
    mocks.getRepeatableJobs.mockResolvedValue([
      { queue: "bridge-watch-jobs", name: "heartbeat", pattern: null, every: 60000, nextRunAt: null },
      { queue: "bridge-watch-jobs", name: "orphan", pattern: null, every: null, nextRunAt: null },
    ]);

    const calendar = await service.getCalendar();

    expect(calendar.repeatableJobs.map((j) => j.cadence)).toEqual(["every 60000ms", "unknown"]);
    expect(calendar.repeatableJobs.every((j) => j.timezone === null)).toBe(true);
  });

  it("computes the next daily digest run in UTC", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:15:00Z") });
    mocks.listActiveSubscriptions.mockResolvedValue([
      subscription({ dailyEnabled: true, weeklyEnabled: false, timezone: "UTC", preferredHour: 9 }),
    ]);

    const calendar = await service.getCalendar();

    expect(calendar.digestSchedules).toHaveLength(1);
    expect(calendar.digestSchedules[0]).toMatchObject({
      kind: "digest",
      name: "digest/daily/GUSER",
      cadence: "daily at 9:00",
      timezone: "UTC",
      nextRunAt: new Date("2026-06-02T09:00:00Z"),
    });
  });

  it("skips the nonexistent local hour when the next daily run crosses a DST spring-forward", async () => {
    vi.useFakeTimers({ now: new Date("2026-03-07T20:00:00Z") });
    mocks.listActiveSubscriptions.mockResolvedValue([
      subscription({ dailyEnabled: true, weeklyEnabled: false, timezone: "America/New_York", preferredHour: 2 }),
    ]);

    const calendar = await service.getCalendar();
    const nextRunAt = calendar.digestSchedules[0].nextRunAt as Date;

    expect(nextRunAt).toEqual(new Date("2026-03-09T06:00:00Z"));
    const localHour = Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "numeric",
        hourCycle: "h23",
      }).format(nextRunAt)
    );
    expect(localHour).toBe(2);
    expect(nextRunAt.toISOString()).not.toBe("2026-03-08T07:00:00.000Z");
  });

  it("pins the weekly digest to the configured weekday", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:15:00Z") });
    mocks.listActiveSubscriptions.mockResolvedValue([
      subscription({ dailyEnabled: false, weeklyEnabled: true, timezone: "UTC", preferredHour: 9, preferredDayOfWeek: 0 }),
    ]);

    const calendar = await service.getCalendar();

    expect(calendar.digestSchedules).toHaveLength(1);
    expect(calendar.digestSchedules[0]).toMatchObject({
      name: "digest/weekly/GUSER",
      cadence: "weekly on day 0 at 9:00",
      nextRunAt: new Date("2026-06-07T09:00:00Z"),
    });
  });

  it("emits both daily and weekly entries when a subscription enables both", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:15:00Z") });
    mocks.listActiveSubscriptions.mockResolvedValue([subscription()]);

    const calendar = await service.getCalendar();

    expect(calendar.digestSchedules.map((d) => d.name)).toEqual([
      "digest/daily/GUSER",
      "digest/weekly/GUSER",
    ]);
  });

  it("rejects an invalid IANA timezone by reporting a null next run", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:15:00Z") });
    mocks.listActiveSubscriptions.mockResolvedValue([
      subscription({ timezone: "Not/AZone", dailyEnabled: true, weeklyEnabled: false }),
    ]);

    const calendar = await service.getCalendar();

    expect(calendar.digestSchedules).toHaveLength(1);
    expect(calendar.digestSchedules[0].timezone).toBe("Not/AZone");
    expect(calendar.digestSchedules[0].nextRunAt).toBeNull();
  });

  it("skips subscriptions that have neither digest enabled", async () => {
    mocks.listActiveSubscriptions.mockResolvedValue([
      subscription({ dailyEnabled: false, weeklyEnabled: false }),
    ]);

    const calendar = await service.getCalendar();

    expect(calendar.digestSchedules).toEqual([]);
  });

  it("describes daily report cadence and resolves the next run", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:15:00Z") });
    mocks.listActiveSchedules.mockResolvedValue([reportSchedule({ frequency: "daily", preferredHour: 9 })]);

    const calendar = await service.getCalendar();

    expect(calendar.reportSchedules).toHaveLength(1);
    expect(calendar.reportSchedules[0]).toMatchObject({
      kind: "report",
      name: "report/daily/sched-1",
      cadence: "daily at 9:00",
      timezone: "UTC",
      nextRunAt: new Date("2026-06-02T09:00:00Z"),
    });
  });

  it("defaults a weekly report without an explicit weekday to day 1", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:15:00Z") });
    mocks.listActiveSchedules.mockResolvedValue([
      reportSchedule({ frequency: "weekly", preferredDayOfWeek: undefined, preferredHour: 9 }),
    ]);

    const calendar = await service.getCalendar();

    expect(calendar.reportSchedules[0]).toMatchObject({
      name: "report/weekly/sched-1",
      cadence: "weekly on day 1 at 9:00",
      nextRunAt: new Date("2026-06-08T09:00:00Z"),
    });
  });

  it("returns empty collections when no jobs or schedules exist", async () => {
    const calendar = await service.getCalendar();

    expect(calendar).toEqual({ repeatableJobs: [], digestSchedules: [], reportSchedules: [] });
  });
});
