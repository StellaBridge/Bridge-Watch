/**
 * Alert Severity Escalation Engine
 * Automatically escalates alert severity based on condition frequency, persistence, and recurrence patterns.
 * Supports escalation rules, frequency tracking, time windows, manual overrides, and metrics collection.
 */

import { getDatabase } from "../database/connection.js";
import { logger } from "../utils/logger.js";
import { config } from "../config/index.js";
import { randomBytes } from "crypto";
import { retryPolicyService } from "./retryPolicy.service.js";
import type { NotificationChannel } from "../workers/notificationQueue.worker.js";
import type { RouteableAlert } from "./alertRouting.service.js";

// ─── Types ───────────────────────────────────────────────────────────────────

export type AlertSeverity = "low" | "medium" | "high" | "critical";
export type EscalationTrigger = "frequency" | "duration" | "recurrence" | "manual";

/**
 * Escalation rule defines how an alert severity should progress
 */
export interface AlertEscalationRule {
  id: string;
  assetCode: string;
  alertType: string;
  fromSeverity: AlertSeverity;
  toSeverity: AlertSeverity;
  triggerType: EscalationTrigger;
  // For frequency-based escalation: how many occurrences within the time window
  frequencyThreshold?: number;
  // For duration-based escalation: how long (minutes) the condition must persist
  durationMinutes?: number;
  // For recurrence-based escalation: how many separate incidents within the time window
  recurrenceCount?: number;
  // Time window to track occurrences/duration (minutes)
  timeWindowMinutes: number;
  // Whether to allow manual override (skip this escalation)
  allowManualOverride: boolean;
  // Notification channels when escalation occurs
  notificationChannels: string[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Tracks condition history for escalation decisions
 */
export interface ConditionHistory {
  id: string;
  alertRuleId: string;
  assetCode: string;
  alertType: string;
  occurrenceCount: number;
  firstOccurrenceAt: Date;
  lastOccurrenceAt: Date;
  totalDurationMinutes: number;
  currentSeverity: AlertSeverity;
  escalatedSeverity: AlertSeverity | null;
  escalationHistory: EscalationEvent[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Individual escalation event
 */
export interface EscalationEvent {
  id: string;
  conditionHistoryId: string;
  fromSeverity: AlertSeverity;
  toSeverity: AlertSeverity;
  trigger: EscalationTrigger;
  reason: string;
  escalatedAt: Date;
  escalatedBy: "system" | "manual";
  manualOverrideBy?: string;
  manualOverrideReason?: string;
}

/**
 * A single step in a previewed escalation policy chain
 */
export interface EscalationPolicyPreviewStep {
  ruleId: string;
  fromSeverity: AlertSeverity;
  toSeverity: AlertSeverity;
  triggerType: EscalationTrigger;
  thresholdDescription: string;
  notificationChannels: string[];
}

/**
 * Result of previewing an alert escalation policy for an asset/alert type,
 * without recording any occurrences or mutating escalation state.
 */
export interface EscalationPolicyPreviewResult {
  assetCode: string;
  alertType: string;
  startingSeverity: AlertSeverity;
  activeConditionHistoryId: string | null;
  steps: EscalationPolicyPreviewStep[];
  projectedFinalSeverity: AlertSeverity;
  warnings: string[];
}

/**
 * Escalation metrics for monitoring
 */
export interface EscalationMetrics {
  totalEscalations: number;
  escalationsBy24h: number;
  averageTimeToEscalate: number;
  escalationsByTrigger: Record<EscalationTrigger, number>;
  escalationsBySeverity: Record<AlertSeverity, number>;
  activeConditions: number;
  manualOverrides: number;
}

type CountRow = { count?: string | number };
type EscalationTimeRow = { minutes_to_escalate?: string | number | null };
type TriggerCountRow = { trigger: EscalationTrigger; count?: string | number };
type SeverityCountRow = { to_severity: AlertSeverity; count?: string | number };

const countValue = (value: string | number | null | undefined): number =>
  Number(value ?? 0);

interface EscalationRuleLike {
  id: string;
  fromSeverity: AlertSeverity;
  toSeverity: AlertSeverity;
  triggerType: EscalationTrigger;
  frequencyThreshold?: number | null;
  durationMinutes?: number | null;
  recurrenceCount?: number | null;
  timeWindowMinutes: number;
  notificationChannels: string[];
}

/** Pure: human-readable description of what triggers a given escalation rule. */
export function describeEscalationThreshold(rule: EscalationRuleLike): string {
  switch (rule.triggerType) {
    case "frequency":
      return `${rule.frequencyThreshold ?? "?"} occurrence(s) within ${rule.timeWindowMinutes}m`;
    case "duration":
      return `condition persists for ${rule.durationMinutes ?? "?"}m`;
    case "recurrence":
      return `${rule.recurrenceCount ?? "?"} recurrence(s) within ${rule.timeWindowMinutes}m`;
    case "manual":
      return "manual escalation only";
    default:
      return "unknown trigger";
  }
}

/**
 * Pure: walks the rule chain starting from `startSeverity`, following each
 * rule's fromSeverity -> toSeverity link, stopping when no further rule
 * applies or a severity is revisited (to guard against misconfigured cycles).
 */
export function buildEscalationChain(
  rules: EscalationRuleLike[],
  startSeverity: AlertSeverity
): EscalationPolicyPreviewStep[] {
  const steps: EscalationPolicyPreviewStep[] = [];
  const visited = new Set<AlertSeverity>([startSeverity]);
  let current = startSeverity;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const rule = rules.find((r) => r.fromSeverity === current);
    if (!rule) break;

    steps.push({
      ruleId: rule.id,
      fromSeverity: rule.fromSeverity,
      toSeverity: rule.toSeverity,
      triggerType: rule.triggerType,
      thresholdDescription: describeEscalationThreshold(rule),
      notificationChannels: rule.notificationChannels,
    });

    if (visited.has(rule.toSeverity)) break;
    visited.add(rule.toSeverity);
    current = rule.toSeverity;
  }

  return steps;
}

export interface EscalationNotificationContext {
  conditionHistoryId: string;
  alertRuleId: string;
  eventId: string;
  assetCode: string;
  alertType: string;
  fromSeverity: AlertSeverity;
  severity: AlertSeverity;
  reason: string;
  channels: string[];
  escalationTier: number;
  incidentLink: string;
  elapsedDurationMinutes: number;
  elapsedSlaDuration: string;
  escalatedAt: Date;
}

export function buildEscalationIncidentLink(conditionHistoryId: string): string {
  const baseUrl = (
    process.env.FRONTEND_URL ||
    process.env.APP_URL ||
    "https://app.bridgewatch.io"
  ).replace(/\/+$/, "");
  return `${baseUrl}/incidents/${conditionHistoryId}`;
}

export function formatElapsedSlaDuration(minutes: number): string {
  const safeMinutes = Math.max(0, Math.floor(minutes));
  if (safeMinutes < 60) {
    return `${safeMinutes}m`;
  }
  const hours = Math.floor(safeMinutes / 60);
  const remainingMinutes = safeMinutes % 60;
  return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
}

// ─── Alert Escalation Service ─────────────────────────────────────────────────

export class AlertEscalationService {
  private readonly CHECK_INTERVAL_MS = 60000; // Check escalation conditions every 1 minute
  private isRunning = false;
  private checkInterval: NodeJS.Timeout | null = null;

  /**
   * Start the escalation monitoring loop
   */
  start(): void {
    if (this.isRunning) {
      logger.warn("AlertEscalationService is already running");
      return;
    }

    this.isRunning = true;
    logger.info("Starting AlertEscalationService");

    this.checkInterval = setInterval(async () => {
      try {
        await this.checkPendingEscalations();
      } catch (error) {
        logger.error(
          { error },
          "Error checking pending escalations"
        );
      }
    }, this.CHECK_INTERVAL_MS);
  }

  /**
   * Stop the escalation monitoring loop
   */
  stop(): void {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
    this.isRunning = false;
    logger.info("AlertEscalationService stopped");
  }

  /**
   * Create an escalation rule
   */
  async createEscalationRule(
    rule: Omit<AlertEscalationRule, "id" | "createdAt" | "updatedAt">
  ): Promise<AlertEscalationRule> {
    const db = getDatabase();
    const id = randomBytes(16).toString("hex");

    try {
      const newRule: AlertEscalationRule = {
        id,
        ...rule,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      await db("alert_escalation_rules").insert({
        id: newRule.id,
        asset_code: newRule.assetCode,
        alert_type: newRule.alertType,
        from_severity: newRule.fromSeverity,
        to_severity: newRule.toSeverity,
        trigger_type: newRule.triggerType,
        frequency_threshold: newRule.frequencyThreshold,
        duration_minutes: newRule.durationMinutes,
        recurrence_count: newRule.recurrenceCount,
        time_window_minutes: newRule.timeWindowMinutes,
        allow_manual_override: newRule.allowManualOverride,
        notification_channels: JSON.stringify(newRule.notificationChannels),
        is_active: newRule.isActive,
        created_at: newRule.createdAt,
        updated_at: newRule.updatedAt,
      });

      logger.info(
        {
          ruleId: id,
          assetCode: rule.assetCode,
          alertType: rule.alertType,
          escalation: `${rule.fromSeverity} → ${rule.toSeverity}`,
        },
        "Alert escalation rule created"
      );

      return newRule;
    } catch (error) {
      logger.error({ error, rule }, "Failed to create escalation rule");
      throw error;
    }
  }

  /**
   * Record an alert occurrence and track condition history
   */
  async recordAlertOccurrence(
    alertRuleId: string,
    assetCode: string,
    alertType: string,
    severity: AlertSeverity
  ): Promise<ConditionHistory> {
    const db = getDatabase();

    try {
      // Get or create condition history
      let history = await db("alert_condition_history")
        .where({
          alert_rule_id: alertRuleId,
          asset_code: assetCode,
          is_active: true,
        })
        .first();

      const now = new Date();

      if (!history) {
        // Create new history entry
        const historyId = randomBytes(16).toString("hex");
        const newHistory = {
          id: historyId,
          alert_rule_id: alertRuleId,
          asset_code: assetCode,
          alert_type: alertType,
          occurrence_count: 1,
          first_occurrence_at: now,
          last_occurrence_at: now,
          total_duration_minutes: 0,
          current_severity: severity,
          escalated_severity: null,
          escalation_history: JSON.stringify([]),
          is_active: true,
          created_at: now,
          updated_at: now,
        };

        await db("alert_condition_history").insert(newHistory);
        history = newHistory;
      } else {
        // Update existing history
        const timeDiffMinutes = Math.floor(
          (now.getTime() - new Date(history.first_occurrence_at).getTime()) /
            60000
        );

        await db("alert_condition_history")
          .where({ id: history.id })
          .update({
            occurrence_count: history.occurrence_count + 1,
            last_occurrence_at: now,
            total_duration_minutes: timeDiffMinutes,
            current_severity: severity,
            updated_at: now,
          });

        history.occurrence_count += 1;
        history.last_occurrence_at = now;
        history.total_duration_minutes = timeDiffMinutes;
        history.current_severity = severity;
      }

      // Check if escalation should occur
      await this.evaluateEscalationCriteria(history.id, severity);

      return this.formatConditionHistory(history);
    } catch (error) {
      logger.error(
        { error, alertRuleId, assetCode },
        "Failed to record alert occurrence"
      );
      throw error;
    }
  }

  /**
   * Evaluate if an alert should be escalated
   */
  private async evaluateEscalationCriteria(
    conditionHistoryId: string,
    currentSeverity: AlertSeverity
  ): Promise<void> {
    const db = getDatabase();

    try {
      const history = await db("alert_condition_history")
        .where({ id: conditionHistoryId })
        .first();

      if (!history) return;

      // Get applicable escalation rules
      const rules = await db("alert_escalation_rules")
        .where({
          asset_code: history.asset_code,
          alert_type: history.alert_type,
          from_severity: currentSeverity,
          is_active: true,
        });

      for (const rule of rules) {
        let shouldEscalate = false;
        let reason = "";

        const now = new Date();
        const timeWindowStart = new Date(
          now.getTime() - rule.time_window_minutes * 60000
        );

        if (rule.trigger_type === "frequency") {
          // Check if frequency threshold is met
          if (
            rule.frequency_threshold &&
            history.occurrence_count >= rule.frequency_threshold
          ) {
            shouldEscalate = true;
            reason = `Alert triggered ${history.occurrence_count} times (threshold: ${rule.frequency_threshold})`;
          }
        } else if (rule.trigger_type === "duration") {
          // Check if condition persisted long enough
          if (
            rule.duration_minutes &&
            history.total_duration_minutes >= rule.duration_minutes
          ) {
            shouldEscalate = true;
            reason = `Condition persisted for ${history.total_duration_minutes} minutes (threshold: ${rule.duration_minutes})`;
          }
        } else if (rule.trigger_type === "recurrence") {
          // Check for separate recurring incidents
          const recentIncidents = await db("alert_condition_history")
            .where({
              alert_rule_id: history.alert_rule_id,
              asset_code: history.asset_code,
              created_at: { ">=": timeWindowStart },
            })
            .count("id as count")
            .first();

          if (
            rule.recurrence_count &&
            recentIncidents?.count >= rule.recurrence_count
          ) {
            shouldEscalate = true;
            reason = `Condition recurred ${recentIncidents?.count} times (threshold: ${rule.recurrence_count})`;
          }
        }

        if (shouldEscalate) {
          await this.escalateAlert(
            conditionHistoryId,
            currentSeverity,
            rule.to_severity,
            rule.trigger_type as EscalationTrigger,
            reason,
            JSON.parse(rule.notification_channels)
          );
        }
      }
    } catch (error) {
      logger.error(
        { error, conditionHistoryId },
        "Error evaluating escalation criteria"
      );
    }
  }

  /**
   * Execute alert escalation
   */
  private async escalateAlert(
    conditionHistoryId: string,
    fromSeverity: AlertSeverity,
    toSeverity: AlertSeverity,
    trigger: EscalationTrigger,
    reason: string,
    notificationChannels: string[]
  ): Promise<void> {
    const db = getDatabase();

    try {
      const history = await db("alert_condition_history")
        .where({ id: conditionHistoryId })
        .first();

      if (!history) return;

      // Check if already escalated to this severity
      if (history.escalated_severity === toSeverity) {
        logger.debug(
          { conditionHistoryId },
          "Already escalated to this severity"
        );
        return;
      }

      // Create escalation event
      const eventId = randomBytes(16).toString("hex");
      const escalationEvent: EscalationEvent = {
        id: eventId,
        conditionHistoryId,
        fromSeverity,
        toSeverity,
        trigger,
        reason,
        escalatedAt: new Date(),
        escalatedBy: "system",
      };

      // Update history with escalation
      const currentHistory = JSON.parse(history.escalation_history || "[]");
      currentHistory.push(escalationEvent);

      await db("alert_condition_history")
        .where({ id: conditionHistoryId })
        .update({
          escalated_severity: toSeverity,
          escalation_history: JSON.stringify(currentHistory),
          updated_at: new Date(),
        });

      // Record escalation event
      await db("alert_escalation_events").insert({
        id: eventId,
        condition_history_id: conditionHistoryId,
        from_severity: fromSeverity,
        to_severity: toSeverity,
        trigger,
        reason,
        escalated_at: new Date(),
        escalated_by: "system",
      });

      logger.info(
        {
          conditionHistoryId,
          escalation: `${fromSeverity} → ${toSeverity}`,
          trigger,
          reason,
        },
        "Alert escalated"
      );

      const firstOccurrenceAt = history.first_occurrence_at
        ? new Date(history.first_occurrence_at)
        : escalationEvent.escalatedAt;
      const computedElapsedMinutes = Math.max(
        0,
        Math.floor(
          (escalationEvent.escalatedAt.getTime() - firstOccurrenceAt.getTime()) /
            60000
        )
      );
      const elapsedDurationMinutes =
        typeof history.total_duration_minutes === "number" &&
        history.total_duration_minutes > 0
          ? history.total_duration_minutes
          : computedElapsedMinutes;
      const elapsedSlaDuration = formatElapsedSlaDuration(elapsedDurationMinutes);
      const escalationTier = currentHistory.length;
      const incidentLink = buildEscalationIncidentLink(conditionHistoryId);

      // Send notifications
      await this.sendEscalationNotifications({
        conditionHistoryId,
        alertRuleId: history.alert_rule_id,
        eventId,
        assetCode: history.asset_code,
        alertType: history.alert_type,
        fromSeverity,
        severity: toSeverity,
        reason,
        channels: notificationChannels,
        escalationTier,
        incidentLink,
        elapsedDurationMinutes,
        elapsedSlaDuration,
        escalatedAt: escalationEvent.escalatedAt,
      });
    } catch (error) {
      logger.error({ error, conditionHistoryId }, "Failed to escalate alert");
      throw error;
    }
  }

  /**
   * Apply manual override to escalation
   */
  async applyManualOverride(
    conditionHistoryId: string,
    overrideBy: string,
    reason: string,
    newSeverity?: AlertSeverity
  ): Promise<void> {
    const db = getDatabase();

    try {
      const history = await db("alert_condition_history")
        .where({ id: conditionHistoryId })
        .first();

      if (!history) {
        throw new Error("Condition history not found");
      }

      // Record manual override event
      const overrideId = randomBytes(16).toString("hex");
      const currentHistory = JSON.parse(history.escalation_history || "[]");

      const overrideEvent: Partial<EscalationEvent> = {
        id: overrideId,
        conditionHistoryId,
        fromSeverity: history.current_severity,
        toSeverity: newSeverity || history.current_severity,
        trigger: "manual" as EscalationTrigger,
        reason,
        escalatedAt: new Date(),
        escalatedBy: "manual",
        manualOverrideBy: overrideBy,
        manualOverrideReason: reason,
      };

      currentHistory.push(overrideEvent);

      // Update history
      const updateData: any = {
        escalation_history: JSON.stringify(currentHistory),
        updated_at: new Date(),
      };

      if (newSeverity) {
        updateData.escalated_severity = newSeverity;
      }

      await db("alert_condition_history")
        .where({ id: conditionHistoryId })
        .update(updateData);

      logger.info(
        {
          conditionHistoryId,
          overrideBy,
          newSeverity: newSeverity || "unchanged",
        },
        "Manual override applied"
      );
    } catch (error) {
      logger.error(
        { error, conditionHistoryId },
        "Failed to apply manual override"
      );
      throw error;
    }
  }

  /**
   * Check pending escalations (called by monitoring loop)
   */
  private async checkPendingEscalations(): Promise<void> {
    const db = getDatabase();

    try {
      const activeConditions = await db("alert_condition_history")
        .where({ is_active: true })
        .select();

      for (const condition of activeConditions) {
        await this.evaluateEscalationCriteria(
          condition.id,
          condition.current_severity
        );
      }
    } catch (error) {
      logger.error({ error }, "Error in checkPendingEscalations");
    }
  }

  /**
   * Get escalation metrics
   */
  async getEscalationMetrics(): Promise<EscalationMetrics> {
    const db = getDatabase();

    try {
      const now = new Date();
      const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

      const [
        totalEscalations,
        escalationsBy24h,
        escalationsByTrigger,
        escalationsBySeverity,
        activeConditions,
        manualOverrides,
      ] = await Promise.all([
        db("alert_escalation_events").count("id as count").first<CountRow>(),
        db("alert_escalation_events")
          .where({ escalated_at: { ">=": oneDayAgo } })
          .count("id as count")
          .first<CountRow>(),
        db("alert_escalation_events")
          .select("trigger")
          .count("id as count")
          .groupBy("trigger") as Promise<TriggerCountRow[]>,
        db("alert_escalation_events")
          .select("to_severity")
          .count("id as count")
          .groupBy("to_severity") as Promise<SeverityCountRow[]>,
        db("alert_condition_history")
          .where({ is_active: true })
          .count("id as count")
          .first<CountRow>(),
        db("alert_escalation_events")
          .where({ escalated_by: "manual" })
          .count("id as count")
          .first<CountRow>(),
      ]);

      // Calculate average time to escalate
      const escalationTimes = (await db("alert_condition_history")
        .select(
          db.raw(
            "EXTRACT(EPOCH FROM (MIN(ae.escalated_at) - ach.created_at))/60 as minutes_to_escalate"
          )
        )
        .join("alert_escalation_events as ae", "ach.id", "ae.condition_history_id")
        .groupBy("ach.id")) as EscalationTimeRow[];

      const avgTimeToEscalate =
        escalationTimes.length > 0
          ? escalationTimes.reduce(
              (sum, row) => sum + countValue(row.minutes_to_escalate),
              0
            ) / escalationTimes.length
          : 0;

      // Build metrics object
      const metrics: EscalationMetrics = {
        totalEscalations: countValue(totalEscalations?.count),
        escalationsBy24h: countValue(escalationsBy24h?.count),
        averageTimeToEscalate: Math.round(avgTimeToEscalate * 100) / 100,
        escalationsByTrigger: {
          frequency: 0,
          duration: 0,
          recurrence: 0,
          manual: 0,
        },
        escalationsBySeverity: {
          low: 0,
          medium: 0,
          high: 0,
          critical: 0,
        },
        activeConditions: countValue(activeConditions?.count),
        manualOverrides: countValue(manualOverrides?.count),
      };

      // Populate trigger counts
      for (const row of escalationsByTrigger) {
        if (row.trigger in metrics.escalationsByTrigger) {
          metrics.escalationsByTrigger[row.trigger] = countValue(row.count);
        }
      }

      // Populate severity counts
      for (const row of escalationsBySeverity) {
        if (row.to_severity in metrics.escalationsBySeverity) {
          metrics.escalationsBySeverity[row.to_severity] = countValue(row.count);
        }
      }

      return metrics;
    } catch (error) {
      logger.error({ error }, "Failed to get escalation metrics");
      throw error;
    }
  }

  /**
   * Close/resolve a condition history
   */
  async closeConditionHistory(conditionHistoryId: string): Promise<void> {
    const db = getDatabase();

    try {
      await db("alert_condition_history")
        .where({ id: conditionHistoryId })
        .update({
          is_active: false,
          updated_at: new Date(),
        });

      logger.info(
        { conditionHistoryId },
        "Condition history closed"
      );
    } catch (error) {
      logger.error(
        { error, conditionHistoryId },
        "Failed to close condition history"
      );
      throw error;
    }
  }

  /**
   * Preview the escalation policy that would apply to an asset/alert type.
   * Walks the configured rule chain from the current (or "low") severity to
   * show every step an alert would pass through, without recording any
   * occurrences or mutating escalation state.
   */
  async previewEscalationPolicy(
    assetCode: string,
    alertType: string
  ): Promise<EscalationPolicyPreviewResult> {
    const db = getDatabase();

    try {
      const [ruleRows, activeHistory] = await Promise.all([
        db("alert_escalation_rules").where({
          asset_code: assetCode,
          alert_type: alertType,
          is_active: true,
        }),
        db("alert_condition_history")
          .where({ asset_code: assetCode, alert_type: alertType, is_active: true })
          .first(),
      ]);

      const rules: EscalationRuleLike[] = ruleRows.map((row: any) => ({
        id: row.id,
        fromSeverity: row.from_severity,
        toSeverity: row.to_severity,
        triggerType: row.trigger_type,
        frequencyThreshold: row.frequency_threshold,
        durationMinutes: row.duration_minutes,
        recurrenceCount: row.recurrence_count,
        timeWindowMinutes: row.time_window_minutes,
        notificationChannels:
          typeof row.notification_channels === "string"
            ? JSON.parse(row.notification_channels || "[]")
            : row.notification_channels ?? [],
      }));

      const startingSeverity: AlertSeverity = activeHistory?.current_severity ?? "low";
      const steps = buildEscalationChain(rules, startingSeverity);

      const projectedFinalSeverity: AlertSeverity =
        steps.length > 0 ? steps[steps.length - 1].toSeverity : startingSeverity;

      const warnings: string[] = [];
      if (rules.length === 0) {
        warnings.push("No active escalation rules configured for this asset/alert type.");
      }
      if (steps.length === 0 && rules.length > 0) {
        warnings.push(`No rule starts from severity "${startingSeverity}".`);
      }

      return {
        assetCode,
        alertType,
        startingSeverity,
        activeConditionHistoryId: activeHistory?.id ?? null,
        steps,
        projectedFinalSeverity,
        warnings,
      };
    } catch (error) {
      logger.error({ error, assetCode, alertType }, "Failed to preview escalation policy");
      throw error;
    }
  }

  /**
   * Send escalation notifications across configured channels with retry queue fallback
   */
  private async sendEscalationNotifications(
    context: EscalationNotificationContext
  ): Promise<void> {
    const uniqueChannels = [
      ...new Set(
        (context.channels || [])
          .map((channel) => channel.trim().toLowerCase())
          .filter(Boolean)
      ),
    ];

    if (uniqueChannels.length === 0) {
      return;
    }

    logger.info(
      {
        conditionHistoryId: context.conditionHistoryId,
        assetCode: context.assetCode,
        alertType: context.alertType,
        severity: context.severity,
        escalationTier: context.escalationTier,
        incidentLink: context.incidentLink,
        elapsedSlaDuration: context.elapsedSlaDuration,
        channels: uniqueChannels,
        reason: context.reason,
      },
      "Sending escalation notification"
    );

    let ownerAddress = "system";
    let ruleWebhookUrl: string | null = null;
    try {
      const db = getDatabase();
      const alertRule = await db("alert_rules")
        .where({ id: context.alertRuleId })
        .first();
      if (alertRule) {
        ownerAddress = alertRule.owner_address || "system";
        ruleWebhookUrl = alertRule.webhook_url || null;
      }
    } catch (lookupError) {
      logger.debug(
        { error: lookupError, alertRuleId: context.alertRuleId },
        "Could not load alert rule metadata for escalation notification"
      );
    }

    for (const channel of uniqueChannels) {
      try {
        await this.dispatchToChannel(channel, context, ownerAddress, ruleWebhookUrl);
      } catch (error) {
        const retryable = retryPolicyService.isRetryable(error);
        const failureClass = retryPolicyService.classifyFailure(error);

        logger.error(
          {
            error: error instanceof Error ? error.message : String(error),
            channel,
            conditionHistoryId: context.conditionHistoryId,
            escalationTier: context.escalationTier,
            failureClass,
            retryable,
          },
          "Failed to dispatch escalation notification"
        );

        if (retryable) {
          await this.enqueueRetryFallback(channel, context, ownerAddress, ruleWebhookUrl);
        }
      }
    }
  }

  /**
   * Dispatch an escalation notification to a single channel
   */
  private async dispatchToChannel(
    channel: string,
    context: EscalationNotificationContext,
    ownerAddress: string,
    ruleWebhookUrl: string | null
  ): Promise<void> {
    if (channel === "slack") {
      const { slackNotificationService } = await import(
        "./slack.notification.service.js"
      );
      if (!slackNotificationService.isConfigured()) {
        logger.warn(
          { conditionHistoryId: context.conditionHistoryId },
          "SLACK_WEBHOOK_URL not configured, skipping Slack escalation notification"
        );
        return;
      }

      const slackAlert = this.buildSlackAlertPayload(context, ownerAddress);
      await slackNotificationService.sendAlert(slackAlert);
      return;
    }

    if (channel === "telegram") {
      const { getTelegramBotService } = await import(
        "./telegram.bot.service.js"
      );
      const telegramAlert = this.buildTelegramAlertPayload(context);
      await getTelegramBotService().deliverAlert(telegramAlert);
      return;
    }

    if (channel === "pagerduty") {
      const routingKey =
        process.env.PAGERDUTY_ROUTING_KEY || config.PAGERDUTY_ROUTING_KEY;
      if (!routingKey) {
        logger.warn(
          { conditionHistoryId: context.conditionHistoryId },
          "PAGERDUTY_ROUTING_KEY not configured, skipping PagerDuty escalation notification"
        );
        return;
      }

      const eventsUrl =
        process.env.PAGERDUTY_EVENTS_URL ||
        config.PAGERDUTY_EVENTS_URL ||
        "https://events.pagerduty.com/v2/enqueue";
      const pagerdutyEvent = this.buildPagerDutyPayload(context, routingKey);

      const response = await fetch(eventsUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pagerdutyEvent),
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => "Unknown error");
        throw new Error(
          `PagerDuty Events API responded with ${response.status}: ${errorText}`
        );
      }
      return;
    }

    if (channel === "webhook") {
      const { webhookService } = await import("./webhook.service.js");
      const webhookPayload = this.buildWebhookPayload(context);
      const endpoints = (await webhookService.listEndpoints(ownerAddress)).filter(
        (endpoint) =>
          endpoint.isActive &&
          (endpoint.filterEventTypes.length === 0 ||
            endpoint.filterEventTypes.includes("alert.triggered"))
      );

      if (endpoints.length > 0) {
        let queuedCount = 0;
        let lastError: unknown = null;
        for (const endpoint of endpoints) {
          try {
            await webhookService.queueDelivery({
              webhookEndpointId: endpoint.id,
              eventType: "alert.triggered",
              payload: webhookPayload,
            });
            queuedCount += 1;
          } catch (err) {
            lastError = err;
            logger.warn(
              { endpointId: endpoint.id, error: err },
              "Failed to queue escalation webhook delivery"
            );
          }
        }
        if (queuedCount === 0 && lastError) {
          throw lastError;
        }
        return;
      }

      if (ruleWebhookUrl) {
        const response = await fetch(ruleWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(webhookPayload),
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) {
          throw new Error(`Direct webhook responded with ${response.status}`);
        }
        return;
      }

      logger.warn(
        { conditionHistoryId: context.conditionHistoryId, ownerAddress },
        "No active webhook endpoints configured, skipping webhook escalation notification"
      );
      return;
    }

    if (channel === "email") {
      if (!ownerAddress.includes("@")) {
        logger.warn(
          { conditionHistoryId: context.conditionHistoryId },
          "Email channel requested but alert rule owner is not an email address"
        );
        return;
      }

      const { emailNotificationService } = await import("./email.service.js");
      await emailNotificationService.sendAlertEmail(
        { email: ownerAddress },
        {
          alertType: context.alertType,
          severity: context.severity,
          assetCode: context.assetCode,
          message: `[Tier ${context.escalationTier}] ${context.reason} | Elapsed SLA: ${context.elapsedSlaDuration} | Incident: ${context.incidentLink}`,
          triggeredAt: context.escalatedAt.toISOString(),
          metadata: {
            conditionHistoryId: context.conditionHistoryId,
            escalationTier: context.escalationTier,
            incidentLink: context.incidentLink,
            elapsedSlaDuration: context.elapsedSlaDuration,
            elapsedDurationMinutes: context.elapsedDurationMinutes,
          },
        }
      );
      return;
    }

    logger.warn(
      { channel, conditionHistoryId: context.conditionHistoryId },
      "Unsupported escalation notification channel, skipping"
    );
  }

  /**
   * Enqueue failed transient notification to the retry queue worker
   */
  private async enqueueRetryFallback(
    channel: string,
    context: EscalationNotificationContext,
    ownerAddress: string,
    ruleWebhookUrl: string | null
  ): Promise<void> {
    const queueChannelMap: Record<string, NotificationChannel> = {
      slack: "slack",
      telegram: "telegram",
      pagerduty: "pagerduty",
      webhook: "webhook",
      email: "email",
    };

    const mappedChannel = queueChannelMap[channel];
    if (!mappedChannel) {
      return;
    }

    let payload: Record<string, any> = {};
    if (mappedChannel === "slack") {
      payload = { alert: this.buildSlackAlertPayload(context, ownerAddress) };
    } else if (mappedChannel === "telegram") {
      payload = { alert: this.buildTelegramAlertPayload(context) };
    } else if (mappedChannel === "pagerduty") {
      const routingKey =
        process.env.PAGERDUTY_ROUTING_KEY || config.PAGERDUTY_ROUTING_KEY || "";
      const eventsUrl =
        process.env.PAGERDUTY_EVENTS_URL ||
        config.PAGERDUTY_EVENTS_URL ||
        "https://events.pagerduty.com/v2/enqueue";
      payload = {
        eventsUrl,
        pagerdutyEvent: this.buildPagerDutyPayload(context, routingKey),
      };
    } else if (mappedChannel === "webhook") {
      payload = {
        webhookUrl: ruleWebhookUrl,
        body: this.buildWebhookPayload(context),
      };
    } else if (mappedChannel === "email") {
      payload = {
        recipient: { email: ownerAddress },
        alertPayload: {
          alertType: context.alertType,
          severity: context.severity,
          assetCode: context.assetCode,
          message: `[Tier ${context.escalationTier}] ${context.reason} | Elapsed SLA: ${context.elapsedSlaDuration} | Incident: ${context.incidentLink}`,
          triggeredAt: context.escalatedAt.toISOString(),
          metadata: {
            conditionHistoryId: context.conditionHistoryId,
            escalationTier: context.escalationTier,
            incidentLink: context.incidentLink,
            elapsedSlaDuration: context.elapsedSlaDuration,
          },
        },
      };
    }

    try {
      const { enqueueNotification } = await import(
        "../workers/notificationQueue.worker.js"
      );
      await enqueueNotification({
        notificationId: `escalation:${context.eventId}:${channel}`,
        channel: mappedChannel,
        priority: context.severity,
        payload,
        metadata: {
          conditionHistoryId: context.conditionHistoryId,
          eventId: context.eventId,
          escalationTier: context.escalationTier,
          incidentLink: context.incidentLink,
          elapsedSlaDuration: context.elapsedSlaDuration,
          elapsedDurationMinutes: context.elapsedDurationMinutes,
          reason: context.reason,
        },
      });
    } catch (queueError) {
      logger.error(
        {
          error:
            queueError instanceof Error ? queueError.message : String(queueError),
          channel,
          conditionHistoryId: context.conditionHistoryId,
        },
        "Failed to enqueue escalation notification to retry queue"
      );
    }
  }

  private buildSlackAlertPayload(
    context: EscalationNotificationContext,
    ownerAddress: string
  ): RouteableAlert {
    return {
      eventTime: context.escalatedAt,
      alertRuleId: context.alertRuleId,
      ownerAddress,
      ruleName: `Tier ${context.escalationTier} Escalation (${context.fromSeverity} → ${context.severity})`,
      assetCode: context.assetCode,
      sourceType: context.alertType,
      severity: context.severity,
      triggeredValue: context.elapsedDurationMinutes,
      threshold: context.escalationTier,
      metric: `SLA Elapsed: ${context.elapsedSlaDuration} | Incident: ${context.incidentLink} | ${context.reason}`,
    };
  }

  private buildTelegramAlertPayload(context: EscalationNotificationContext) {
    return {
      id: context.eventId,
      ruleId: context.alertRuleId,
      assetCode: context.assetCode,
      alertType: context.alertType,
      priority: context.severity,
      triggeredValue: context.elapsedSlaDuration,
      threshold: `Tier ${context.escalationTier}`,
      metric: `${context.alertType} escalated (${context.fromSeverity} -> ${context.severity}) | Tier ${context.escalationTier} | SLA: ${context.elapsedSlaDuration} | ${context.incidentLink}`,
      time: context.escalatedAt,
    };
  }

  private buildPagerDutyPayload(
    context: EscalationNotificationContext,
    routingKey: string
  ) {
    const severityMap: Record<AlertSeverity, string> = {
      critical: "critical",
      high: "error",
      medium: "warning",
      low: "info",
    };

    return {
      routing_key: routingKey,
      event_action: "trigger",
      dedup_key: `bridge-watch-escalation-${context.conditionHistoryId}-tier-${context.escalationTier}`,
      payload: {
        summary: `[Tier ${context.escalationTier}] ${context.severity.toUpperCase()} ${context.assetCode} ${context.alertType}: ${context.reason} (SLA: ${context.elapsedSlaDuration})`,
        source: "bridge-watch",
        severity: severityMap[context.severity],
        timestamp: context.escalatedAt.toISOString(),
        custom_details: {
          conditionHistoryId: context.conditionHistoryId,
          alertRuleId: context.alertRuleId,
          assetCode: context.assetCode,
          alertType: context.alertType,
          fromSeverity: context.fromSeverity,
          toSeverity: context.severity,
          escalationTier: context.escalationTier,
          incidentLink: context.incidentLink,
          elapsedSlaDuration: context.elapsedSlaDuration,
          elapsedDurationMinutes: context.elapsedDurationMinutes,
          reason: context.reason,
        },
      },
      links: [
        {
          href: context.incidentLink,
          text: "View Incident in Bridge Watch",
        },
      ],
    };
  }

  private buildWebhookPayload(context: EscalationNotificationContext) {
    return {
      eventType: "alert.escalated",
      eventId: context.eventId,
      conditionHistoryId: context.conditionHistoryId,
      alertRuleId: context.alertRuleId,
      assetCode: context.assetCode,
      alertType: context.alertType,
      fromSeverity: context.fromSeverity,
      severity: context.severity,
      escalationTier: context.escalationTier,
      incidentLink: context.incidentLink,
      elapsedSlaDuration: context.elapsedSlaDuration,
      elapsedDurationMinutes: context.elapsedDurationMinutes,
      reason: context.reason,
      timestamp: context.escalatedAt.toISOString(),
    };
  }

  /**
   * Format condition history for API response
   */
  private formatConditionHistory(history: any): ConditionHistory {
    return {
      id: history.id,
      alertRuleId: history.alert_rule_id,
      assetCode: history.asset_code,
      alertType: history.alert_type,
      occurrenceCount: history.occurrence_count,
      firstOccurrenceAt: new Date(history.first_occurrence_at),
      lastOccurrenceAt: new Date(history.last_occurrence_at),
      totalDurationMinutes: history.total_duration_minutes,
      currentSeverity: history.current_severity,
      escalatedSeverity: history.escalated_severity,
      escalationHistory: JSON.parse(history.escalation_history || "[]"),
      isActive: history.is_active,
      createdAt: new Date(history.created_at),
      updatedAt: new Date(history.updated_at),
    };
  }
}

// ─── Export Singleton ─────────────────────────────────────────────────────────

export const alertEscalationService = new AlertEscalationService();
