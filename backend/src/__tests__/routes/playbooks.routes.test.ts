import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import type { AlertPlaybook, PlaybookSearchResult } from "../../services/playbook.service.js";

const serviceMocks = vi.hoisted(() => ({
  searchPlaybooks: vi.fn(),
  getPlaybook: vi.fn(),
}));

vi.mock("../../services/playbook.service.js", () => ({
  playbookService: serviceMocks,
}));

import { playbooksRoutes } from "../../api/routes/playbooks.routes.js";

const PREFIX = "/api/v1/playbooks";

const SAMPLE_PLAYBOOK: AlertPlaybook = {
  id: "bridge-supply-mismatch",
  alertType: "supply_mismatch",
  title: "Bridge Supply Mismatch",
  severity: ["critical", "high"],
  summary: "Steps to diagnose and contain cross-chain supply divergence.",
  steps: [
    {
      order: 1,
      title: "Verify bridge reserve snapshot",
      body: "Compare locked collateral on Ethereum against minted supply on Stellar.",
    },
    {
      order: 2,
      title: "Pause bridge minting if drift persists",
      body: "Trigger emergency circuit breaker until reconciliation completes.",
    },
  ],
  tags: ["bridge", "supply", "critical"],
};

const SECOND_PLAYBOOK: AlertPlaybook = {
  id: "oracle-stale-feed",
  alertType: "oracle_stale",
  title: "Oracle Feed Stale",
  severity: ["warning"],
  summary: "Restore stale price feeds from secondary oracle sources.",
  steps: [
    {
      order: 1,
      title: "Check primary oracle heartbeat",
      body: "Inspect latest ledger timestamp and fallback source quorum.",
    },
  ],
  tags: ["oracle", "latency"],
};

describe("playbooksRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    const defaultSearch: PlaybookSearchResult = {
      playbooks: [SAMPLE_PLAYBOOK, SECOND_PLAYBOOK],
      total: 2,
    };
    serviceMocks.searchPlaybooks.mockResolvedValue(defaultSearch);
    serviceMocks.getPlaybook.mockResolvedValue(SAMPLE_PLAYBOOK);

    app = Fastify();
    await app.register(playbooksRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /api/v1/playbooks", () => {
    it("returns all playbooks when no filters are supplied", async () => {
      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/`,
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.total).toBe(2);
      expect(body.playbooks).toHaveLength(2);
      expect(body.playbooks[0]).toMatchObject({
        id: "bridge-supply-mismatch",
        alertType: "supply_mismatch",
      });
      expect(serviceMocks.searchPlaybooks).toHaveBeenCalledWith(
        undefined,
        undefined,
        undefined,
      );
    });

    it("forwards q, alertType, and severity query filters to playbookService", async () => {
      serviceMocks.searchPlaybooks.mockResolvedValueOnce({
        playbooks: [SAMPLE_PLAYBOOK],
        total: 1,
        query: "supply",
      });

      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/?q=supply&alertType=supply_mismatch&severity=critical`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        playbooks: [SAMPLE_PLAYBOOK],
        total: 1,
        query: "supply",
      });
      expect(serviceMocks.searchPlaybooks).toHaveBeenCalledWith(
        "supply",
        "supply_mismatch",
        "critical",
      );
    });

    it("filters by alertType alone", async () => {
      serviceMocks.searchPlaybooks.mockResolvedValueOnce({
        playbooks: [SECOND_PLAYBOOK],
        total: 1,
      });

      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/?alertType=oracle_stale`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().playbooks).toEqual([SECOND_PLAYBOOK]);
      expect(serviceMocks.searchPlaybooks).toHaveBeenCalledWith(
        undefined,
        "oracle_stale",
        undefined,
      );
    });

    it("returns an empty list when no playbooks match the filters", async () => {
      serviceMocks.searchPlaybooks.mockResolvedValueOnce({
        playbooks: [],
        total: 0,
        query: "nonexistent",
      });

      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/?q=nonexistent`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        playbooks: [],
        total: 0,
        query: "nonexistent",
      });
    });

    it("returns 500 when playbookService.searchPlaybooks rejects", async () => {
      serviceMocks.searchPlaybooks.mockRejectedValueOnce(new Error("Runbook read error"));

      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/`,
      });

      expect(response.statusCode).toBe(500);
    });
  });

  describe("GET /api/v1/playbooks/:id", () => {
    it("returns the matching playbook by id or alert type", async () => {
      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/bridge-supply-mismatch`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual(SAMPLE_PLAYBOOK);
      expect(serviceMocks.getPlaybook).toHaveBeenCalledWith("bridge-supply-mismatch");
    });

    it("returns 404 when playbook is not found", async () => {
      serviceMocks.getPlaybook.mockResolvedValueOnce(null);

      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/unknown-playbook`,
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: "Playbook not found" });
      expect(serviceMocks.getPlaybook).toHaveBeenCalledWith("unknown-playbook");
    });

    it("handles concurrent lookups independently", async () => {
      serviceMocks.getPlaybook
        .mockResolvedValueOnce(SAMPLE_PLAYBOOK)
        .mockResolvedValueOnce(SECOND_PLAYBOOK);

      const [resA, resB] = await Promise.all([
        app.inject({ method: "GET", url: `${PREFIX}/bridge-supply-mismatch` }),
        app.inject({ method: "GET", url: `${PREFIX}/oracle-stale-feed` }),
      ]);

      expect(resA.statusCode).toBe(200);
      expect(resB.statusCode).toBe(200);
      expect(resA.json().id).toBe("bridge-supply-mismatch");
      expect(resB.json().id).toBe("oracle-stale-feed");
    });

    it("returns 500 when playbookService.getPlaybook rejects", async () => {
      serviceMocks.getPlaybook.mockRejectedValueOnce(new Error("Unexpected parse failure"));

      const response = await app.inject({
        method: "GET",
        url: `${PREFIX}/bridge-supply-mismatch`,
      });

      expect(response.statusCode).toBe(500);
    });
  });

  describe("read-only route protection", () => {
    it("rejects unsupported write methods without invoking playbookService", async () => {
      const [postRes, putRes, deleteRes] = await Promise.all([
        app.inject({
          method: "POST",
          url: `${PREFIX}/`,
          payload: { id: "injected", steps: [] },
        }),
        app.inject({
          method: "PUT",
          url: `${PREFIX}/bridge-supply-mismatch`,
          payload: { steps: [] },
        }),
        app.inject({
          method: "DELETE",
          url: `${PREFIX}/bridge-supply-mismatch`,
        }),
      ]);

      expect(postRes.statusCode).toBe(404);
      expect(putRes.statusCode).toBe(404);
      expect(deleteRes.statusCode).toBe(404);
      expect(serviceMocks.searchPlaybooks).not.toHaveBeenCalled();
      expect(serviceMocks.getPlaybook).not.toHaveBeenCalled();
    });
  });
});
