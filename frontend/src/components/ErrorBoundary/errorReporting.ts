import type { ErrorInfo, ErrorSeverity } from "./types";

const isDev = import.meta.env.DEV;
const isTest = import.meta.env.MODE === "test";

const ERROR_REPORT_ENDPOINT = "/api/v1/frontend-errors";

const errorLog: ErrorInfo[] = [];
const MAX_LOG_SIZE = 50;

function generateId(): string {
  return `err-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function reportErrorToBackend(entry: ErrorInfo): void {
  if (isTest || typeof fetch !== "function") {
    return;
  }

  const payload = {
    id: entry.id,
    severity: entry.severity,
    context: entry.context ?? null,
    message: entry.error.message,
    stack: entry.error.stack ?? null,
    componentStack: entry.componentStack ?? null,
    timestamp: new Date(entry.timestamp).toISOString(),
    page: typeof window !== "undefined" ? window.location.href : null,
    userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
  };

  void fetch(ERROR_REPORT_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(() => undefined);
}

export function logError(
  error: Error,
  componentStack?: string,
  severity: ErrorSeverity = "medium",
  context?: string
): ErrorInfo {
  const entry: ErrorInfo = {
    error,
    componentStack,
    severity,
    timestamp: Date.now(),
    id: generateId(),
    context,
    recovered: false,
  };

  errorLog.push(entry);
  if (errorLog.length > MAX_LOG_SIZE) {
    errorLog.shift();
  }

  if (isDev) {
    console.error(
      `[ErrorBoundary] ${severity.toUpperCase()} — ${context ?? "Unknown"}`,
      error
    );
    if (componentStack) {
      console.debug("Component stack:", componentStack);
    }
  }

  reportErrorToBackend(entry);

  return entry;
}

export function getErrorLog(): ReadonlyArray<ErrorInfo> {
  return errorLog;
}

export function clearErrorLog(): void {
  errorLog.length = 0;
}

export function getErrorSummary(): { total: number; bySeverity: Record<ErrorSeverity, number> } {
  const bySeverity: Record<ErrorSeverity, number> = {
    low: 0,
    medium: 0,
    high: 0,
    critical: 0,
  };
  for (const entry of errorLog) {
    bySeverity[entry.severity]++;
  }
  return { total: errorLog.length, bySeverity };
}
