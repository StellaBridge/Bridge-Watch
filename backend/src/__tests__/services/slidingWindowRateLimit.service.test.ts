import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { redisMock, loggerMock } = vi.hoisted(() => ({
  redisMock: {
    pipeline: vi.fn(),
  },
  loggerMock: {
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("../../utils/redis.js", () => ({ redis: redisMock }));
vi.mock("../../utils/logger.js", () => ({ logger: loggerMock }));

import { SlidingWindowRateLimiter } from "../../services/slidingWindowRateLimit.service.js";

describe("SlidingWindowRateLimiter", () => {
  const events = new Map<string, number[]>();
  let limiter: SlidingWindowRateLimiter;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(15_250));
    vi.clearAllMocks();
    events.clear();

    redisMock.pipeline.mockImplementation(() => {
      let key = "";
      let windowStart = 0;
      let timestamp = 0;

      return {
        zremrangebyscore: vi.fn((targetKey: string, _min: number, max: number) => {
          key = targetKey;
          windowStart = Number(max);
        }),
        zadd: vi.fn((targetKey: string, score: number) => {
          key = targetKey;
          timestamp = score;
        }),
        zcard: vi.fn(),
        expire: vi.fn(),
        exec: vi.fn(async () => {
          const activeEvents = (events.get(key) ?? []).filter(
            (eventTimestamp) => eventTimestamp > windowStart,
          );
          activeEvents.push(timestamp);
          events.set(key, activeEvents);

          return [
            [null, 1],
            [null, 1],
            [null, activeEvents.length],
            [null, 1],
          ];
        }),
      };
    });

    limiter = new SlidingWindowRateLimiter({
      free: { maxRequests: 2, windowMs: 10_000, burstMultiplier: 1 },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows requests up to the configured quota", async () => {
    const first = await limiter.isAllowed("192.0.2.1");
    const second = await limiter.isAllowed("192.0.2.1");

    expect(first).toMatchObject({
      allowed: true,
      currentUsage: 1,
      maxRequests: 2,
    });
    expect(second).toMatchObject({
      allowed: true,
      currentUsage: 2,
      maxRequests: 2,
    });
    expect(second.retryAfterMs).toBeUndefined();
  });

  it("blocks requests over quota and reports the retry delay", async () => {
    await limiter.isAllowed("192.0.2.2");
    await limiter.isAllowed("192.0.2.2");

    const result = await limiter.isAllowed("192.0.2.2");

    expect(result).toMatchObject({
      allowed: false,
      currentUsage: 3,
      maxRequests: 2,
      resetMs: 4_750,
      retryAfterMs: 4_750,
    });
  });

  it("frees capacity as requests expire from the sliding window", async () => {
    vi.setSystemTime(new Date(10_000));
    await limiter.isAllowed("192.0.2.3");

    vi.setSystemTime(new Date(15_000));
    await limiter.isAllowed("192.0.2.3");

    vi.setSystemTime(new Date(20_001));
    const result = await limiter.isAllowed("192.0.2.3");

    expect(result).toMatchObject({
      allowed: true,
      currentUsage: 2,
      maxRequests: 2,
    });
  });

  it("fails open when Redis errors", async () => {
    redisMock.pipeline.mockImplementationOnce(() => ({
      zremrangebyscore: vi.fn(),
      zadd: vi.fn(),
      zcard: vi.fn(),
      expire: vi.fn(),
      exec: vi.fn().mockRejectedValue(new Error("Redis unavailable")),
    }));

    const result = await limiter.isAllowed("192.0.2.4");

    expect(result).toMatchObject({
      allowed: true,
      currentUsage: 0,
      maxRequests: 2,
      resetMs: 10_000,
    });
    expect(result.retryAfterMs).toBeUndefined();
    expect(loggerMock.error).toHaveBeenCalled();
  });
});
