/**
 * Issue #1780 — Relationship Explorer Route Tests
 *
 * Repository alignment note:
 * The issue text references `backend/src/api/routes/relationshipExplorer.routes.ts`
 * and `GET /api/v1/explorer/graph` with `maxDepth` (1..3), which do not exist in
 * this repository (the frontend RelationshipExplorer page calls `/metadata/dependencies`,
 * which is also not implemented on the backend, and `dependencyGraph.service.ts` is
 * unmounted).
 *
 * The actual graph/relationship route module with nodes, edges, orphan detection,
 * and cycle detection is:
 *   - `backend/src/api/routes/alertRuleDependencyGraph.routes.ts`
 *     (mounted at `/api/v1/alert-rules/dependency-graph`)
 *
 * This suite exercises the real `alertRuleDependencyGraphRoutes`,
 * `AlertRuleDependencyGraphService`, `computeGraph`, and `detectCycles` against an
 * in-memory Knex mock and mocked `alertRulesService.listRules()`.
 *
 * Observed gaps vs. issue #1780 acceptance criteria (not fabricated here):
 *   - No `GET /api/v1/explorer/graph` route or `maxDepth` boundary validation (1..3).
 *   - `computeGraph` produces a bipartite DAG (non-rule nodes -> `alert_rule` nodes),
 *     so runtime cycles are empty unless `detectCycles` is invoked with cyclic edges.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createInMemoryDb, type InMemoryDb } from "./helpers/routeTestHelpers.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown as InMemoryDb }));
const listRulesMock = vi.hoisted(() => vi.fn());
const loggerMock = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => (table: string) => dbHolder.current(table),
}));

vi.mock("../../services/alertRules.service.js", () => ({
  alertRulesService: { listRules: listRulesMock },
}));

vi.mock("../../utils/logger.js", () => ({
  logger: loggerMock,
  createChildLogger: () => loggerMock,
}));

import { alertRuleDependencyGraphRoutes } from "../../api/routes/alertRuleDependencyGraph.routes.js";
import {
  detectCycles,
  type GraphNode,
  type GraphEdge,
} from "../../services/alertRuleDependencyGraph.service.js";

const PREFIX = "/api/v1/alert-rules/dependency-graph";

const RULES = [
  { id: "r1", name: "USDC Supply Drift", assetCode: "USDC", status: "active" },
  { id: "r2", name: "EURC Peg Alert", assetCode: "EURC", status: "paused" },
  { id: "r-orphan", name: "Orphan XLM Alert", assetCode: "XLM", status: "active" },
];

const SUPPRESSIONS = [
  {
    id: "s1",
    name: "USDC Maintenance Mute",
    is_active: true,
    asset_codes: JSON.stringify(["USDC"]),
    alert_types: JSON.stringify(["supply_drift"]),
  },
];

const ESCALATIONS = [
  { id: "e1", asset_code: "USDC", alert_type: "supply_drift", is_active: true },
];

const AUTOMATIONS = [
  {
    id: "a1",
    name: "Pause EURC on Drift",
    asset_code: "USDC",
    status: "active",
    actions: JSON.stringify([{ type: "toggle_rule", config: { targetRuleId: "r2" } }]),
  },
];

function seedGraphFixtures(db: InMemoryDb) {
  db.seed("alert_suppression_rules", SUPPRESSIONS);
  db.seed("alert_escalation_rules", ESCALATIONS);
  db.seed("automation_rules", AUTOMATIONS);
}

describe("alertRuleDependencyGraphRoutes (#1780)", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    dbHolder.current = createInMemoryDb();
    seedGraphFixtures(dbHolder.current);
    listRulesMock.mockResolvedValue(RULES);

    app = Fastify();
    await app.register(alertRuleDependencyGraphRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /api/v1/alert-rules/dependency-graph", () => {
    it("returns expected nodes, edges, orphans, and conforms to graph JSON schema", async () => {
      const res = await app.inject({ method: "GET", url: PREFIX });

      expect(res.statusCode).toBe(200);
      const body = res.json();

      expect(typeof body.generatedAt).toBe("string");
      expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false);
      expect(Array.isArray(body.nodes)).toBe(true);
      expect(Array.isArray(body.edges)).toBe(true);
      expect(Array.isArray(body.cycles)).toBe(true);
      expect(Array.isArray(body.orphanRuleIds)).toBe(true);

      for (const node of body.nodes) {
        expect(node).toEqual(
          expect.objectContaining({
            id: expect.any(String),
            type: expect.stringMatching(/^(alert_rule|suppression_rule|escalation_rule|automation_rule)$/),
            label: expect.any(String),
            isActive: expect.any(Boolean),
          })
        );
        expect(node.assetCode === null || typeof node.assetCode === "string").toBe(true);
      }

      const nodeIds = new Set(body.nodes.map((n: GraphNode) => n.id));
      for (const edge of body.edges) {
        expect(edge).toEqual(
          expect.objectContaining({
            source: expect.any(String),
            target: expect.any(String),
            type: expect.stringMatching(/^(suppresses|escalates|automates|controls)$/),
          })
        );
        expect(nodeIds.has(edge.source)).toBe(true);
        expect(nodeIds.has(edge.target)).toBe(true);
      }

      // Verify specific relationships constructed from fixtures
      expect(body.edges).toEqual(
        expect.arrayContaining([
          { source: "suppression_rule:s1", target: "alert_rule:r1", type: "suppresses" },
          { source: "escalation_rule:e1", target: "alert_rule:r1", type: "escalates" },
          { source: "automation_rule:a1", target: "alert_rule:r1", type: "automates" },
          { source: "automation_rule:a1", target: "alert_rule:r2", type: "controls" },
        ])
      );

      expect(body.cycles).toEqual([]);
      expect(body.orphanRuleIds).toEqual(["alert_rule:r-orphan"]);
    });

    it("handles global suppressions with null asset_codes matching all rules", async () => {
      dbHolder.current.reset();
      dbHolder.current.seed("alert_suppression_rules", [
        { id: "s-all", name: "Global Freeze", is_active: true, asset_codes: null, alert_types: null },
      ]);

      const res = await app.inject({ method: "GET", url: PREFIX });
      expect(res.statusCode).toBe(200);
      const body = res.json();

      const suppressEdges = body.edges.filter((e: GraphEdge) => e.source === "suppression_rule:s-all");
      expect(suppressEdges).toHaveLength(RULES.length);
      expect(body.orphanRuleIds).toEqual([]);
    });

    it("handles malformed JSON columns safely without failing", async () => {
      dbHolder.current.reset();
      dbHolder.current.seed("alert_suppression_rules", [
        { id: "s-bad", name: "Broken JSON", is_active: false, asset_codes: "{not-json", alert_types: null },
      ]);
      dbHolder.current.seed("automation_rules", [
        { id: "a-bad", name: "Broken Actions", asset_code: "USDC", status: "paused", actions: "{not-json" },
      ]);

      const res = await app.inject({ method: "GET", url: PREFIX });
      expect(res.statusCode).toBe(200);
      expect(res.json().nodes.some((n: GraphNode) => n.id === "suppression_rule:s-bad")).toBe(true);
    });

    it("returns an empty graph when no rules exist", async () => {
      dbHolder.current.reset();
      listRulesMock.mockResolvedValue([]);

      const res = await app.inject({ method: "GET", url: PREFIX });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.nodes).toEqual([]);
      expect(body.edges).toEqual([]);
      expect(body.cycles).toEqual([]);
      expect(body.orphanRuleIds).toEqual([]);
    });

    it("returns 500 when building the graph fails", async () => {
      listRulesMock.mockRejectedValue(new Error("db unavailable"));

      const res = await app.inject({ method: "GET", url: PREFIX });
      expect(res.statusCode).toBe(500);
      expect(loggerMock.error).toHaveBeenCalled();
    });
  });

  describe("GET /api/v1/alert-rules/dependency-graph/:ruleId", () => {
    it("returns only the subgraph connected to the given rule ID", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/r1` });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      const ids = body.nodes.map((n: GraphNode) => n.id).sort();

      expect(ids).toEqual([
        "alert_rule:r1",
        "automation_rule:a1",
        "escalation_rule:e1",
        "suppression_rule:s1",
      ]);
      expect(body.edges).toHaveLength(3);
      expect(body.edges.every((e: GraphEdge) => e.target === "alert_rule:r1")).toBe(true);
      expect(body.orphanRuleIds).toEqual([]);
    });

    it("handles orphan entities with zero relationships", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/r-orphan` });

      expect(res.statusCode).toBe(200);
      const body = res.json();

      expect(body.nodes).toEqual([
        {
          id: "alert_rule:r-orphan",
          type: "alert_rule",
          label: "Orphan XLM Alert",
          assetCode: "XLM",
          isActive: true,
        },
      ]);
      expect(body.edges).toEqual([]);
      expect(body.cycles).toEqual([]);
      expect(body.orphanRuleIds).toEqual(["alert_rule:r-orphan"]);
    });

    it("returns empty nodes and edges for an unknown rule ID", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/does-not-exist` });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.nodes).toEqual([]);
      expect(body.edges).toEqual([]);
      expect(body.orphanRuleIds).toEqual([]);
    });

    it("returns 500 when subgraph query fails", async () => {
      dbHolder.current.failNext(new Error("query timeout"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/r1` });
      expect(res.statusCode).toBe(500);
      expect(loggerMock.error).toHaveBeenCalled();
    });
  });

  describe("detectCycles (cycle handling)", () => {
    const makeNode = (id: string): GraphNode => ({
      id,
      type: "alert_rule",
      label: id,
      assetCode: "USDC",
      isActive: true,
    });

    it("detects directed cycles without infinite recursion", () => {
      const nodes = [makeNode("A"), makeNode("B"), makeNode("C")];
      const edges: GraphEdge[] = [
        { source: "A", target: "B", type: "controls" },
        { source: "B", target: "C", type: "controls" },
        { source: "C", target: "A", type: "controls" },
      ];

      const cycles = detectCycles(nodes, edges);
      expect(cycles).toEqual([["A", "B", "C", "A"]]);
    });

    it("detects self-loops", () => {
      const nodes = [makeNode("A")];
      const edges: GraphEdge[] = [{ source: "A", target: "A", type: "controls" }];

      expect(detectCycles(nodes, edges)).toEqual([["A", "A"]]);
    });

    it("does not misclassify a diamond DAG as a cycle", () => {
      const nodes = [makeNode("A"), makeNode("B"), makeNode("C"), makeNode("D")];
      const edges: GraphEdge[] = [
        { source: "A", target: "B", type: "controls" },
        { source: "A", target: "C", type: "controls" },
        { source: "B", target: "D", type: "controls" },
        { source: "C", target: "D", type: "controls" },
      ];

      expect(detectCycles(nodes, edges)).toEqual([]);
    });
  });
});
