import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const svc = vi.hoisted(() => ({
  listRuns: vi.fn(),
  getLatestRun: vi.fn(),
  getDriftSummaries: vi.fn(),
  getMismatchDetail: vi.fn(),
  updateTriageStatus: vi.fn(),
}));

const zk = vi.hoisted(() => ({
  verifyReserveProofOffChain: vi.fn(),
  submitProofToSoroban: vi.fn(),
  generateReserveProof: vi.fn(),
  getVerificationHistory: vi.fn(),
  getVerificationById: vi.fn(),
}));

// The routes construct their services with `new`, so the classes return the shared mocks.
vi.mock("../../services/reconciliation.service.js", () => ({
  ReconciliationService: class {
    constructor() {
      return svc;
    }
  },
}));
vi.mock("../../services/zkReserveProof.service.js", () => ({
  ZkReserveProofService: class {
    constructor() {
      return zk;
    }
  },
}));
vi.mock("../../utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { reconciliationRoutes } from "../../api/routes/reconciliation.js";

const PREFIX = "/api/v1/reconciliation";
const RUN_ID = "00000000-0000-4000-8000-000000000001";

const RUN = { id: RUN_ID, assetCode: "USDC", status: "completed", triageStatus: "open" };

describe("reconciliationRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    svc.listRuns.mockResolvedValue([RUN]);
    svc.getLatestRun.mockResolvedValue(RUN);
    svc.getDriftSummaries.mockResolvedValue({ summaries: [] });
    svc.getMismatchDetail.mockResolvedValue({ id: RUN_ID });
    svc.updateTriageStatus.mockResolvedValue({ ...RUN, triageStatus: "resolved" });
    zk.getVerificationHistory.mockResolvedValue([]);

    app = Fastify();
    await app.register(reconciliationRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /runs", () => {
    it("lists reconciliation runs", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/runs` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ runs: [RUN] });
    });

    it("passes assetCode and a coerced numeric limit to the service", async () => {
      await app.inject({ method: "GET", url: `${PREFIX}/runs?assetCode=USDC&limit=25` });
      expect(svc.listRuns).toHaveBeenCalledWith({ assetCode: "USDC", limit: 25 });
    });

    it.each(["limit=0", "limit=501", "limit=abc"])("returns 400 for invalid query (%s)", async (qs) => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/runs?${qs}` });
      expect(res.statusCode).toBe(400);
      expect(svc.listRuns).not.toHaveBeenCalled();
    });

    it("returns 500 when the service fails", async () => {
      svc.listRuns.mockRejectedValue(new Error("db down"));
      const res = await app.inject({ method: "GET", url: `${PREFIX}/runs` });
      expect(res.statusCode).toBe(500);
    });
  });

  describe("GET /drift-summaries", () => {
    it("returns drift summaries for valid filters", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/drift-summaries?assetCode=USDC&bridge=circle&range=7d`,
      });

      expect(res.statusCode).toBe(200);
      expect(svc.getDriftSummaries).toHaveBeenCalledWith({
        assetCode: "USDC",
        bridge: "circle",
        range: "7d",
        startDate: undefined,
        endDate: undefined,
      });
    });

    it("returns 400 for an unsupported range", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/drift-summaries?range=1y` });
      expect(res.statusCode).toBe(400);
      expect(svc.getDriftSummaries).not.toHaveBeenCalled();
    });
  });

  describe("GET /mismatches/:id", () => {
    it("returns mismatch detail", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/mismatches/${RUN_ID}?range=24h` });
      expect(res.statusCode).toBe(200);
      expect(svc.getMismatchDetail).toHaveBeenCalledWith(RUN_ID, { range: "24h" });
    });

    it("returns 404 when no mismatch exists", async () => {
      svc.getMismatchDetail.mockResolvedValue(null);
      const res = await app.inject({ method: "GET", url: `${PREFIX}/mismatches/${RUN_ID}` });
      expect(res.statusCode).toBe(404);
    });

    it("returns 400 for a non-uuid id", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/mismatches/not-a-uuid` });
      expect(res.statusCode).toBe(400);
      expect(svc.getMismatchDetail).not.toHaveBeenCalled();
    });
  });

  describe("PATCH /runs/:id/triage (resolution)", () => {
    it("updates the resolution state with owner and note", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/runs/${RUN_ID}/triage`,
        payload: { status: "resolved", owner: "alice", note: "reserves topped up" },
      });

      expect(res.statusCode).toBe(200);
      expect(svc.updateTriageStatus).toHaveBeenCalledWith(RUN_ID, {
        status: "resolved",
        owner: "alice",
        note: "reserves topped up",
      });
      expect(res.json().run.triageStatus).toBe("resolved");
    });

    it("trims whitespace from the note before storing it", async () => {
      await app.inject({
        method: "PATCH",
        url: `${PREFIX}/runs/${RUN_ID}/triage`,
        payload: { status: "acknowledged", note: "  seen  " },
      });
      expect(svc.updateTriageStatus).toHaveBeenCalledWith(
        RUN_ID,
        expect.objectContaining({ note: "seen" })
      );
    });

    it.each([
      ["missing status", {}],
      ["unknown status", { status: "closed" }],
      ["note over the length limit", { status: "resolved", note: "x".repeat(2001) }],
      ["non-string note", { status: "resolved", note: 42 }],
    ])("returns 400 for %s", async (_name, payload) => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/runs/${RUN_ID}/triage`,
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(svc.updateTriageStatus).not.toHaveBeenCalled();
    });

    it("returns 400 for a non-uuid run id", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/runs/abc/triage`,
        payload: { status: "resolved" },
      });
      expect(res.statusCode).toBe(400);
    });

    it("returns 404 when the run does not exist", async () => {
      svc.updateTriageStatus.mockResolvedValue(null);
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/runs/${RUN_ID}/triage`,
        payload: { status: "resolved" },
      });
      expect(res.statusCode).toBe(404);
    });

    it("returns 500 when the update fails", async () => {
      svc.updateTriageStatus.mockRejectedValue(new Error("boom"));
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/runs/${RUN_ID}/triage`,
        payload: { status: "resolved" },
      });
      expect(res.statusCode).toBe(500);
    });
  });

  describe("GET /latest/:assetCode", () => {
    it("returns the latest run", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/latest/USDC` });
      expect(res.statusCode).toBe(200);
      expect(svc.getLatestRun).toHaveBeenCalledWith("USDC");
      expect(res.json()).toEqual({ run: RUN });
    });

    it("returns 404 when there are no runs", async () => {
      svc.getLatestRun.mockResolvedValue(null);
      const res = await app.inject({ method: "GET", url: `${PREFIX}/latest/XLM` });
      expect(res.statusCode).toBe(404);
    });
  });

  describe("ZK proof endpoints", () => {
    const proof = {
      bridgeId: "b1",
      assetCode: "USDC",
      totalReserves: "100",
      onChainSupply: "90",
      commitmentHash: "0xabc",
      piA: "a",
      piB: "b",
      piC: "c",
    };

    it("returns 400 when verification payload is invalid", async () => {
      const res = await app.inject({ method: "POST", url: `${PREFIX}/verify-zk-proof`, payload: {} });
      expect(res.statusCode).toBe(400);
      expect(zk.verifyReserveProofOffChain).not.toHaveBeenCalled();
    });

    it("returns 400 with the verification result when the proof is invalid", async () => {
      zk.verifyReserveProofOffChain.mockResolvedValue({ isValid: false });
      const res = await app.inject({ method: "POST", url: `${PREFIX}/verify-zk-proof`, payload: proof });
      expect(res.statusCode).toBe(400);
      expect(res.json().verification).toEqual({ isValid: false });
    });

    it("verifies a valid proof without submitting on-chain by default", async () => {
      zk.verifyReserveProofOffChain.mockResolvedValue({ isValid: true });
      const res = await app.inject({ method: "POST", url: `${PREFIX}/verify-zk-proof`, payload: proof });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ verified: true, onChainSubmission: null });
      expect(zk.submitProofToSoroban).not.toHaveBeenCalled();
    });

    it("lists verification history with a capped limit", async () => {
      await app.inject({ method: "GET", url: `${PREFIX}/zk-proofs?bridgeId=b1&limit=9999` });
      expect(zk.getVerificationHistory).toHaveBeenCalledWith("b1", 200);
    });

    it("returns 404 for an unknown ZK proof record", async () => {
      zk.getVerificationById.mockResolvedValue(null);
      const res = await app.inject({ method: "GET", url: `${PREFIX}/zk-proofs/nope` });
      expect(res.statusCode).toBe(404);
    });
  });
});
