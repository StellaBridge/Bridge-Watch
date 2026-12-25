import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const {
  mockSlackSendAlert,
  mockSlackIsConfigured,
  mockTelegramDeliverAlert,
  mockWebhookListEndpoints,
  mockWebhookQueueDelivery,
  mockEmailSendAlertEmail,
  mockEnqueueNotification,
  mockGetDatabase,
} = vi.hoisted(() => ({
  mockSlackSendAlert: vi.fn(),
  mockSlackIsConfigured: vi.fn(),
  mockTelegramDeliverAlert: vi.fn(),
  mockWebhookListEndpoints: vi.fn(),
  mockWebhookQueueDelivery: vi.fn(),
  mockEmailSendAlertEmail: vi.fn(),
  mockEnqueueNotification: vi.fn(),
  mockGetDatabase: vi.fn(),
}));

vi.mock("../../src/database/connection.js", () => ({
  getDatabase: mockGetDatabase,
}));

vi.mock("../../src/utils/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../src/services/slack.notification.service.js", () => ({
  slackNotificationService: {
    isConfigured: mockSlackIsConfigured,
    sendAlert: mockSlackSendAlert,
  },
}));

vi.mock("../../src/services/telegram.bot.service.js", () => ({
  getTelegramBotService: () => ({
    deliverAlert: mockTelegramDeliverAlert,
  }),
}));

vi.mock("../../src/services/webhook.service.js", () => ({
  webhookService: {
    listEndpoints: mockWebhookListEndpoints,
    queueDelivery: mockWebhookQueueDelivery,
  },
}));

vi.mock("../../src/services/email.service.js", () => ({
  emailNotificationService: {
    sendAlertEmail: mockEmailSendAlertEmail,
  },
}));

vi.mock("../../src/workers/notificationQueue.worker.js", () => ({
  enqueueNotification: mockEnqueueNotification,
}));

import {
  AlertEscalationService,
  buildEscalationIncidentLink,
  formatElapsedSlaDuration,
} from "../../src/services/alertEscalation.service.js";

function createEscalationDbMock(options?: {
  channels?: string[];
  totalDurationMinutes?: number;
  existingEscalationHistory?: unknown[];
  ownerAddress?: string;
}) {
  const channels = options?.channels ?? ["slack", "telegram", "pagerduty", "webhook"];
  const totalDurationMinutes = options?.totalDurationMinutes ?? 45;
  const firstOccurrenceAt = new Date(Date.now() - totalDurationMinutes * 60_000);

  const historyRow: Record<string, any> = {
    id: "hist-1",
    alert_rule_id: "rule-1",
    asset_code: "USDC",
    alert_type: "depeg",
    occurrence_count: 3,
    first_occurrence_at: firstOccurrenceAt,
    last_occurrence_at: new Date(),
    total_duration_minutes: totalDurationMinutes,
    current_severity: "high",
    escalated_severity: null,
    escalation_history: JSON.stringify(options?.existingEscalationHistory ?? []),
    is_active: true,
    created_at: firstOccurrenceAt,
    updated_at: new Date(),
  };

  const ruleRow = {
    id: "esc-rule-1",
    asset_code: "USDC",
    alert_type: "depeg",
    from_severity: "high",
    to_severity: "critical",
    trigger_type: "frequency",
    frequency_threshold: 3,
    time_window_minutes: 60,
    notification_channels: JSON.stringify(channels),
    is_active: true,
  };

  const alertRuleRow = {
    id: "rule-1",
    owner_address: options?.ownerAddress ?? "GOWNER123",
    webhook_url: "https://hooks.example.com/escalation",
  };

  const db: any = vi.fn((table: string) => {
    if (table === "alert_condition_history") {
      return {
        where: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(historyRow),
          update: vi.fn().mockResolvedValue(1),
        }),
      };
    }
    if (table === "alert_escalation_rules") {
      return {
        where: vi.fn().mockResolvedValue([ruleRow]),
      };
    }
    if (table === "alert_escalation_events") {
      return {
        insert: vi.fn().mockResolvedValue([1]),
      };
    }
    if (table === "alert_rules") {
      return {
        where: vi.fn().mockReturnValue({
          first: vi.fn().mockResolvedValue(alertRuleRow),
        }),
      };
    }
    return {
      where: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue(null),
    };
  });

  return db;
}

describe("AlertEscalationService notifications", () => {
  const originalFetch = globalThis.fetch;
  const originalPagerDutyKey = process.env.PAGERDUTY_ROUTING_KEY;
  const originalFrontendUrl = process.env.FRONTEND_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PAGERDUTY_ROUTING_KEY = "pd-routing-key-test";
    process.env.FRONTEND_URL = "https://watch.stellabridge.org";

    mockSlackIsConfigured.mockReturnValue(true);
    mockSlackSendAlert.mockResolvedValue(undefined);
    mockTelegramDeliverAlert.mockResolvedValue(undefined);
    mockWebhookListEndpoints.mockResolvedValue([
      {
        id: "ep-1",
        isActive: true,
        filterEventTypes: ["alert.triggered"],
      },
    ]);
    mockWebhookQueueDelivery.mockResolvedValue({ id: "del-1" });
    mockEnqueueNotification.mockResolvedValue("job-1");
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      text: async () => "accepted",
    } as Response);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalPagerDutyKey === undefined) {
      delete process.env.PAGERDUTY_ROUTING_KEY;
    } else {
      process.env.PAGERDUTY_ROUTING_KEY = originalPagerDutyKey;
    }
    if (originalFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = originalFrontendUrl;
    }
  });

  it("formats incident links and elapsed SLA durations", () => {
    expect(buildEscalationIncidentLink("hist-1")).toBe(
      "https://watch.stellabridge.org/incidents/hist-1"
    );
    expect(formatElapsedSlaDuration(45)).toBe("45m");
    expect(formatElapsedSlaDuration(125)).toBe("2h 5m");
  });

  it("dispatches escalation notifications to Slack, Telegram, PagerDuty, and Webhook with tier, incident link, and elapsed SLA", async () => {
    const db = createEscalationDbMock({
      channels: ["slack", "telegram", "pagerduty", "webhook"],
      totalDurationMinutes: 75,
    });
    mockGetDatabase.mockReturnValue(db);

    const service = new AlertEscalationService();
    await service.recordAlertOccurrence("rule-1", "USDC", "depeg", "high");

    // Slack
    expect(mockSlackSendAlert).toHaveBeenCalledTimes(1);
    const slackPayload = mockSlackSendAlert.mock.calls[0][0];
    expect(slackPayload.assetCode).toBe("USDC");
    expect(slackPayload.severity).toBe("critical");
    expect(slackPayload.ruleName).toContain("Tier 1");
    expect(slackPayload.metric).toContain("1h 15m");
    expect(slackPayload.metric).toContain(
      "https://watch.stellabridge.org/incidents/hist-1"
    );

    // Telegram
    expect(mockTelegramDeliverAlert).toHaveBeenCalledTimes(1);
    const telegramPayload = mockTelegramDeliverAlert.mock.calls[0][0];
    expect(telegramPayload.assetCode).toBe("USDC");
    expect(telegramPayload.priority).toBe("critical");
    expect(telegramPayload.threshold).toBe("Tier 1");
    expect(telegramPayload.triggeredValue).toBe("1h 15m");
    expect(telegramPayload.metric).toContain(
      "https://watch.stellabridge.org/incidents/hist-1"
    );

    // PagerDuty
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [pdUrl, pdInit] = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(pdUrl).toBe("https://events.pagerduty.com/v2/enqueue");
    const pdBody = JSON.parse((pdInit as RequestInit).body as string);
    expect(pdBody.routing_key).toBe("pd-routing-key-test");
    expect(pdBody.payload.custom_details.escalationTier).toBe(1);
    expect(pdBody.payload.custom_details.elapsedSlaDuration).toBe("1h 15m");
    expect(pdBody.payload.custom_details.incidentLink).toBe(
      "https://watch.stellabridge.org/incidents/hist-1"
    );

    // Webhook
    expect(mockWebhookQueueDelivery).toHaveBeenCalledTimes(1);
    const webhookArgs = mockWebhookQueueDelivery.mock.calls[0][0];
    expect(webhookArgs.payload.escalationTier).toBe(1);
    expect(webhookArgs.payload.elapsedSlaDuration).toBe("1h 15m");
    expect(webhookArgs.payload.incidentLink).toBe(
      "https://watch.stellabridge.org/incidents/hist-1"
    );
    expect(mockEnqueueNotification).not.toHaveBeenCalled();
  });

  it("enqueues transient dispatch errors to the retry queue fallback", async () => {
    const db = createEscalationDbMock({
      channels: ["slack", "pagerduty"],
      totalDurationMinutes: 30,
    });
    mockGetDatabase.mockReturnValue(db);

    mockSlackSendAlert.mockRejectedValueOnce(new Error("Slack webhook timeout"));
    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 503,
      text: async () => "Service Unavailable",
    } as Response);

    const service = new AlertEscalationService();
    await service.recordAlertOccurrence("rule-1", "USDC", "depeg", "high");

    expect(mockEnqueueNotification).toHaveBeenCalledTimes(2);
    expect(mockEnqueueNotification.mock.calls[0][0]).toMatchObject({
      channel: "slack",
      priority: "critical",
      metadata: expect.objectContaining({
        escalationTier: 1,
        elapsedSlaDuration: "30m",
        incidentLink: "https://watch.stellabridge.org/incidents/hist-1",
      }),
    });
    expect(mockEnqueueNotification.mock.calls[1][0]).toMatchObject({
      channel: "pagerduty",
      priority: "critical",
      metadata: expect.objectContaining({
        escalationTier: 1,
        elapsedSlaDuration: "30m",
        incidentLink: "https://watch.stellabridge.org/incidents/hist-1",
      }),
    });
  });

  it("does not enqueue permanent dispatch errors to the retry queue", async () => {
    const db = createEscalationDbMock({
      channels: ["slack"],
      totalDurationMinutes: 15,
    });
    mockGetDatabase.mockReturnValue(db);

    mockSlackSendAlert.mockRejectedValueOnce(
      new Error("Slack webhook responded with 401: unauthorized")
    );

    const service = new AlertEscalationService();
    await service.recordAlertOccurrence("rule-1", "USDC", "depeg", "high");

    expect(mockEnqueueNotification).not.toHaveBeenCalled();
  });
});
