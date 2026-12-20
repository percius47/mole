/**
 * Autonomous health & span-silence watchdog.
 * Fires alerts via configured channels; records insights for the dashboard.
 */

import type {
  AlertsConfig,
  HttpHealthMonitor,
  MonitorConfig,
  SpanSilenceMonitor,
} from "../shared/alerts-config.js";
import { buildTraceDeepLink } from "../shared/alerts-config.js";
import type { MoleDb } from "../server/db.js";
import {
  dispatchAlert,
  redactAlertMessage,
  type AlertMessage,
  type SendAlertOptions,
  type SendResult,
} from "./notifiers.js";
import { redactSecrets } from "./redact.js";

export type SseBus = {
  emit: (event: string, data: unknown) => void;
};

export type MonitorRuntimeStatus =
  | "up"
  | "down"
  | "silent"
  | "unknown"
  | "ok";

export type MonitorStatus = {
  id: string;
  name: string;
  type: MonitorConfig["type"];
  status: MonitorRuntimeStatus;
  lastCheckAt: string | null;
  consecutiveFailures: number;
  lastError?: string | null;
  lastAlertAt?: string | null;
  details?: Record<string, unknown>;
};

export type WatchdogOptions = {
  db: MoleDb;
  bus: SseBus;
  config: AlertsConfig;
  sendOpts?: SendAlertOptions;
  /** Override timers for tests. */
  now?: () => number;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
};

type HttpState = {
  consecutiveFailures: number;
  status: MonitorRuntimeStatus;
  lastCheckAt: string | null;
  lastError: string | null;
  /** Cooldown for repeat down alerts only (not recovery). */
  lastAlertAt: number | null;
  wasDown: boolean;
  /** True after a down alert was actually dispatched (gates recovery). */
  failureAlertSent: boolean;
};

type SilenceState = {
  status: MonitorRuntimeStatus;
  lastCheckAt: string | null;
  lastError: string | null;
  /** Cooldown for repeat silence alerts only (not recovery). */
  lastAlertAt: number | null;
  wasSilent: boolean;
  lastSeenNs: number | null;
  /** True after a silence alert was actually dispatched (gates recovery). */
  failureAlertSent: boolean;
};

export class Watchdog {
  private readonly db: MoleDb;
  private readonly bus: SseBus;
  private readonly config: AlertsConfig;
  private readonly sendOpts: SendAlertOptions;
  private readonly now: () => number;
  private readonly setIntervalFn: typeof setInterval;
  private readonly clearIntervalFn: typeof clearInterval;

  private timers = new Set<ReturnType<typeof setInterval>>();
  private abort = new AbortController();
  private stopped = false;
  private inFlight = new Set<Promise<unknown>>();

  private httpState = new Map<string, HttpState>();
  private silenceState = new Map<string, SilenceState>();

  constructor(opts: WatchdogOptions) {
    this.db = opts.db;
    this.bus = opts.bus;
    this.config = opts.config;
    this.sendOpts = opts.sendOpts ?? {};
    this.now = opts.now ?? Date.now;
    this.setIntervalFn = opts.setIntervalFn ?? setInterval;
    this.clearIntervalFn = opts.clearIntervalFn ?? clearInterval;
  }

  start(): void {
    if (this.stopped) {
      this.stopped = false;
      this.abort = new AbortController();
    }
    for (const monitor of this.config.monitors) {
      if (monitor.type === "http_health") {
        this.httpState.set(monitor.id, {
          consecutiveFailures: 0,
          status: "unknown",
          lastCheckAt: null,
          lastError: null,
          lastAlertAt: null,
          wasDown: false,
          failureAlertSent: false,
        });
        this.schedule(monitor.intervalSec * 1000, () =>
          this.runHttpHealth(monitor)
        );
        // Immediate first probe
        void this.track(this.runHttpHealth(monitor));
      } else if (monitor.type === "span_silence") {
        this.silenceState.set(monitor.id, {
          status: "unknown",
          lastCheckAt: null,
          lastError: null,
          lastAlertAt: null,
          wasSilent: false,
          lastSeenNs: null,
          failureAlertSent: false,
        });
        this.schedule(monitor.checkIntervalSec * 1000, () =>
          this.runSpanSilence(monitor)
        );
        void this.track(this.runSpanSilence(monitor));
      }
    }
  }

  stop(): void {
    this.stopped = true;
    this.abort.abort();
    for (const t of this.timers) this.clearIntervalFn(t);
    this.timers.clear();
  }

  getStatuses(): MonitorStatus[] {
    return this.config.monitors.map((m) => {
      if (m.type === "http_health") {
        const s = this.httpState.get(m.id);
        return {
          id: m.id,
          name: m.name,
          type: m.type,
          status: s?.status ?? "unknown",
          lastCheckAt: s?.lastCheckAt ?? null,
          consecutiveFailures: s?.consecutiveFailures ?? 0,
          lastError: s?.lastError ?? null,
          lastAlertAt: s?.lastAlertAt
            ? new Date(s.lastAlertAt).toISOString()
            : null,
          details: { url: m.url, expectedStatus: m.expectedStatus },
        };
      }
      const s = this.silenceState.get(m.id);
      return {
        id: m.id,
        name: m.name,
        type: m.type,
        status: s?.status ?? "unknown",
        lastCheckAt: s?.lastCheckAt ?? null,
        consecutiveFailures: 0,
        lastError: s?.lastError ?? null,
        lastAlertAt: s?.lastAlertAt
          ? new Date(s.lastAlertAt).toISOString()
          : null,
        details: {
          serviceName: m.serviceName ?? null,
          environment: m.environment ?? null,
          maxSilenceSec: m.maxSilenceSec,
          lastSeenNs: s?.lastSeenNs ?? null,
        },
      };
    });
  }

  /** Test helper — run one http probe synchronously. */
  async probeHttp(monitor: HttpHealthMonitor): Promise<MonitorStatus> {
    await this.runHttpHealth(monitor);
    return this.getStatuses().find((s) => s.id === monitor.id)!;
  }

  /** Test helper — run one silence check. */
  async probeSilence(monitor: SpanSilenceMonitor): Promise<MonitorStatus> {
    await this.runSpanSilence(monitor);
    return this.getStatuses().find((s) => s.id === monitor.id)!;
  }

  private schedule(ms: number, fn: () => void): void {
    const timer = this.setIntervalFn(() => {
      if (this.stopped) return;
      void this.track(Promise.resolve().then(fn));
    }, ms);
    // Allow process to exit even if intervals are pending (unless watch mode keeps them).
    timer.unref?.();
    this.timers.add(timer);
  }

  private track<T>(p: Promise<T>): Promise<T> {
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
    return p;
  }

  private inCooldown(lastAlertAt: number | null, cooldownSec: number): boolean {
    if (lastAlertAt == null) return false;
    return this.now() - lastAlertAt < cooldownSec * 1000;
  }

  private async runHttpHealth(monitor: HttpHealthMonitor): Promise<void> {
    if (this.stopped) return;
    let state = this.httpState.get(monitor.id);
    if (!state) {
      state = {
        consecutiveFailures: 0,
        status: "unknown",
        lastCheckAt: null,
        lastError: null,
        lastAlertAt: null,
        wasDown: false,
        failureAlertSent: false,
      };
      this.httpState.set(monitor.id, state);
    }

    const checkedAt = new Date(this.now()).toISOString();
    state.lastCheckAt = checkedAt;

    let ok = false;
    let error: string | null = null;
    try {
      const res = await (this.sendOpts.fetchImpl ?? fetch)(monitor.url, {
        method: monitor.method ?? "GET",
        signal: AbortSignal.any([
          AbortSignal.timeout(monitor.timeoutMs ?? 5000),
          this.abort.signal,
        ]),
      });
      ok = res.status === (monitor.expectedStatus ?? 200);
      if (!ok) error = `HTTP ${res.status}`;
    } catch (err) {
      ok = false;
      error = String(err);
    }

    if (this.stopped) return;

    if (ok) {
      const wasDown = state.wasDown || state.status === "down";
      const shouldRecover =
        wasDown &&
        state.failureAlertSent &&
        monitor.notifyRecovery !== false;
      state.consecutiveFailures = 0;
      state.status = "up";
      state.lastError = null;
      state.wasDown = false;

      // Recovery is never blocked by the failure cooldown — that timer only
      // throttles repeat "down" alerts while still unhealthy.
      if (shouldRecover) {
        state.failureAlertSent = false;
        await this.fireAlert(monitor, {
          severity: "info",
          event: "recovery",
          title: `${monitor.name} recovered`,
          summary: `Endpoint is healthy again: ${monitor.url}`,
          details: [`Expected status ${monitor.expectedStatus ?? 200}`],
          timestamp: checkedAt,
        });
      } else {
        state.failureAlertSent = false;
      }
      return;
    }

    state.consecutiveFailures += 1;
    state.lastError = error;
    if (state.consecutiveFailures >= monitor.consecutiveFailures) {
      state.status = "down";
      state.wasDown = true;
      if (!this.inCooldown(state.lastAlertAt, monitor.cooldownSec)) {
        state.lastAlertAt = this.now();
        state.failureAlertSent = true;
        await this.fireAlert(monitor, {
          severity: "error",
          event: "down",
          title: `${monitor.name} is down`,
          summary: `Health check failed ${state.consecutiveFailures} times: ${monitor.url}`,
          details: [
            error ?? "unknown error",
            `Expected status ${monitor.expectedStatus ?? 200}`,
          ],
          timestamp: checkedAt,
        });
      }
    } else {
      state.status = state.status === "down" ? "down" : "unknown";
    }
  }

  private async runSpanSilence(monitor: SpanSilenceMonitor): Promise<void> {
    if (this.stopped) return;
    let state = this.silenceState.get(monitor.id);
    if (!state) {
      state = {
        status: "unknown",
        lastCheckAt: null,
        lastError: null,
        lastAlertAt: null,
        wasSilent: false,
        lastSeenNs: null,
        failureAlertSent: false,
      };
      this.silenceState.set(monitor.id, state);
    }

    const checkedAt = new Date(this.now()).toISOString();
    state.lastCheckAt = checkedAt;

    const latest = this.db.getLatestSpanTimestamp({
      serviceName: monitor.serviceName,
      environment: monitor.environment,
    });
    state.lastSeenNs = latest?.endTimeNs ?? null;

    const nowNs = this.now() * 1e6;
    const silenceSec =
      latest == null
        ? Number.POSITIVE_INFINITY
        : (nowNs - latest.endTimeNs) / 1e9;

    if (silenceSec > monitor.maxSilenceSec) {
      state.status = "silent";
      state.wasSilent = true;
      state.lastError = `No spans for ${Math.floor(silenceSec)}s (max ${monitor.maxSilenceSec}s)`;
      if (!this.inCooldown(state.lastAlertAt, monitor.cooldownSec)) {
        state.lastAlertAt = this.now();
        state.failureAlertSent = true;
        await this.fireAlert(monitor, {
          severity: "warn",
          event: "silence",
          title: `${monitor.name}: span silence`,
          summary: `No fresh spans observed for ${Math.floor(
            Math.min(silenceSec, 1e9)
          )}s`,
          details: [
            monitor.serviceName
              ? `Service filter: ${monitor.serviceName}`
              : "Service filter: (any)",
            monitor.environment
              ? `Environment filter: ${monitor.environment}`
              : "Environment filter: (any)",
            `Threshold: ${monitor.maxSilenceSec}s`,
            latest
              ? `Last span: ${new Date(latest.endTimeNs / 1e6).toISOString()}`
              : "Last span: never",
          ],
          timestamp: checkedAt,
          serviceName: monitor.serviceName,
          environment: monitor.environment,
          traceId: latest?.traceId,
          spanId: latest?.spanId,
          deepLink: buildTraceDeepLink(
            this.config.uiBaseUrl,
            latest?.traceId,
            latest?.spanId
          ),
        });
      }
      return;
    }

    const wasSilent = state.wasSilent || state.status === "silent";
    const shouldRecover =
      wasSilent &&
      state.failureAlertSent &&
      monitor.notifyRecovery !== false;
    state.status = "ok";
    state.lastError = null;
    state.wasSilent = false;

    // Recovery is never blocked by the failure cooldown — that timer only
    // throttles repeat "silence" alerts while still silent.
    if (shouldRecover) {
      state.failureAlertSent = false;
      await this.fireAlert(monitor, {
        severity: "info",
        event: "recovery",
        title: `${monitor.name}: spans resumed`,
        summary: "Fresh spans are arriving again.",
        details: [
          latest
            ? `Last span: ${new Date(latest.endTimeNs / 1e6).toISOString()}`
            : "Last span: unknown",
        ],
        timestamp: checkedAt,
        serviceName: monitor.serviceName,
        environment: monitor.environment,
        traceId: latest?.traceId,
        spanId: latest?.spanId,
        deepLink: buildTraceDeepLink(
          this.config.uiBaseUrl,
          latest?.traceId,
          latest?.spanId
        ),
      });
    } else {
      state.failureAlertSent = false;
    }
  }

  private async fireAlert(
    monitor: MonitorConfig,
    message: AlertMessage
  ): Promise<SendResult[]> {
    const results = await dispatchAlert(
      this.config,
      monitor.channels,
      message,
      this.sendOpts
    );

    const severity =
      message.severity === "critical" || message.severity === "error"
        ? "error"
        : message.severity === "warn"
          ? "warn"
          : "info";

    // Redact before SQLite + SSE so PII/secrets never land unredacted.
    const safeMessage = redactAlertMessage(message);
    const insightTitle = redactSecrets(safeMessage.title).text;
    const insightBody = redactSecrets(
      [safeMessage.summary, ...safeMessage.details].join("\n")
    ).text.slice(0, 500);

    const insight = this.db.addInsight({
      kind: `watchdog:${safeMessage.event}`,
      title: insightTitle,
      body: insightBody,
      severity,
      traceId: safeMessage.traceId ?? null,
      spanId: safeMessage.spanId ?? null,
      environment: safeMessage.environment ?? null,
    });

    this.bus.emit("watchdog.alert", {
      monitorId: monitor.id,
      monitorName: monitor.name,
      event: safeMessage.event,
      message: safeMessage,
      results,
      insightId: insight.id,
    });
    this.bus.emit("insight.created", insight);

    return results;
  }
}
