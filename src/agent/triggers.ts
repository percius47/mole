import { exec as execCb } from "node:child_process";
import { promisify } from "node:util";
import type { MoleDb } from "../server/db.js";
import {
  buildTraceDeepLink,
  interpolateEnv,
  type AlertsConfig,
} from "../shared/alerts-config.js";
import type { NormalizedSpan, TriggerMatch, TriggerRow } from "../shared/types.js";
import {
  resolveChannelConfig,
  sendAlert,
  type AlertMessage,
  type SendAlertOptions,
} from "./notifiers.js";
import { findPiiKinds } from "./redact.js";

const exec = promisify(execCb);

let alertsConfigRef: AlertsConfig | null = null;
let sendAlertOptsRef: SendAlertOptions = {};

/** Wire loaded alerts config into the trigger engine (named channels). */
export function setTriggerAlertsRuntime(
  config: AlertsConfig | null,
  sendOpts: SendAlertOptions = {}
): void {
  alertsConfigRef = config;
  sendAlertOptsRef = sendOpts;
}

export function getTriggerAlertsConfig(): AlertsConfig | null {
  return alertsConfigRef;
}

function interpolateActionConfig(
  config: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    if (typeof v === "string") out[k] = interpolateEnv(v);
    else if (Array.isArray(v)) {
      out[k] = v.map((x) => (typeof x === "string" ? interpolateEnv(x) : x));
    } else if (v && typeof v === "object") {
      out[k] = interpolateActionConfig(v as Record<string, unknown>);
    } else out[k] = v;
  }
  return out;
}

export type TriggerEvent = {
  type: "trigger.fired";
  triggerId: string;
  triggerName: string;
  traceId?: string | null;
  spanId?: string | null;
  output: unknown;
};

export type SseBus = {
  emit: (event: string, data: unknown) => void;
};

function parseMatch(row: TriggerRow): TriggerMatch {
  try {
    return JSON.parse(row.match_json) as TriggerMatch;
  } catch {
    return {};
  }
}

function inCooldown(row: TriggerRow): boolean {
  if (!row.last_fired_at) return false;
  const last = Date.parse(row.last_fired_at);
  if (!Number.isFinite(last)) return false;
  return Date.now() - last < row.cooldown_sec * 1000;
}

function textBlob(span: NormalizedSpan): string {
  return [
    span.inputPreview ?? "",
    span.outputPreview ?? "",
    JSON.stringify(span.attributes),
  ].join("\n");
}

export function matchSpan(span: NormalizedSpan, match: TriggerMatch, db: MoleDb): boolean {
  if (match.environment && span.environment !== match.environment) return false;
  if (match.span_kind && span.spanKind !== match.span_kind) return false;
  if (match.status && span.statusCode !== match.status) return false;
  if (match.service_name && span.serviceName !== match.service_name) return false;
  if (match.project_name && span.projectName !== match.project_name) return false;
  if (match.model_contains && !(span.model ?? "").includes(match.model_contains)) return false;
  if (match.min_duration_ms != null && span.durationMs < match.min_duration_ms) return false;
  if (match.min_tokens != null && (span.totalTokens ?? 0) < match.min_tokens) return false;

  switch (match.rule) {
    case "latency_spike": {
      const thr = match.threshold ?? match.min_duration_ms ?? 5000;
      return span.durationMs >= thr;
    }
    case "token_budget": {
      const thr = match.threshold ?? match.min_tokens ?? 8000;
      return (span.totalTokens ?? 0) >= thr;
    }
    case "error_burst": {
      if (span.statusCode !== "error") return false;
      const window = match.window_sec ?? 120;
      const thr = match.threshold ?? 3;
      const count = db.countRecentErrors({
        environment: match.environment,
        windowSec: window,
      });
      return count >= thr;
    }
    case "tool_loop": {
      if (span.spanKind !== "tool") return false;
      const thr = match.threshold ?? 4;
      return db.countToolCallsInTrace(span.traceId, span.name) >= thr;
    }
    case "pii_secret": {
      return findPiiKinds(textBlob(span)).length > 0;
    }
    default:
      return true;
  }
}

async function runAction(
  row: TriggerRow,
  span: NormalizedSpan,
  bus: SseBus
): Promise<{ status: "ok" | "error" | "skipped"; output: unknown }> {
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(row.action_config_json) as Record<string, unknown>;
  } catch {
    config = {};
  }

  switch (row.action_type) {
    case "notify_ui": {
      const output = {
        message: `Trigger "${row.name}" fired on span ${span.name}`,
        environment: span.environment,
        spanKind: span.spanKind,
        status: span.statusCode,
        durationMs: span.durationMs,
      };
      bus.emit("trigger.fired", {
        triggerId: row.id,
        triggerName: row.name,
        traceId: span.traceId,
        spanId: span.spanId,
        output,
      });
      return { status: "ok", output };
    }
    case "webhook": {
      const url = String(config.url ?? "");
      if (!url) return { status: "error", output: { error: "missing webhook url" } };
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            trigger: row.name,
            traceId: span.traceId,
            spanId: span.spanId,
            environment: span.environment,
            span,
          }),
          signal: AbortSignal.timeout(Number(config.timeoutMs ?? 5000)),
        });
        return {
          status: res.ok ? "ok" : "error",
          output: { status: res.status, ok: res.ok },
        };
      } catch (err) {
        return { status: "error", output: { error: String(err) } };
      }
    }
    case "shell_command": {
      const cmd = String(config.command ?? "");
      if (!cmd) return { status: "error", output: { error: "missing command" } };
      try {
        const { stdout, stderr } = await exec(cmd, {
          timeout: Number(config.timeoutMs ?? 10_000),
          env: {
            ...process.env,
            MOLE_TRACE_ID: span.traceId,
            MOLE_SPAN_ID: span.spanId,
            MOLE_ENVIRONMENT: span.environment,
          },
        });
        return { status: "ok", output: { stdout, stderr } };
      } catch (err) {
        return { status: "error", output: { error: String(err) } };
      }
    }
    case "llm_diagnose": {
      const diag = diagnoseSpanDeterministic(span);
      bus.emit("trigger.fired", {
        triggerId: row.id,
        triggerName: row.name,
        traceId: span.traceId,
        spanId: span.spanId,
        output: diag,
      });
      return { status: "ok", output: diag };
    }
    case "email":
    case "slack":
    case "whatsapp": {
      return runChannelAlertAction(row.action_type, config, row, span, bus);
    }
    default:
      return { status: "skipped", output: { reason: "unknown action" } };
  }
}

async function runChannelAlertAction(
  actionType: "email" | "slack" | "whatsapp",
  rawConfig: Record<string, unknown>,
  row: TriggerRow,
  span: NormalizedSpan,
  bus: SseBus
): Promise<{ status: "ok" | "error" | "skipped"; output: unknown }> {
  const config = interpolateActionConfig(rawConfig);
  const resolved = resolveChannelConfig(alertsConfigRef, actionType, config);
  if ("error" in resolved) {
    return { status: "error", output: { error: resolved.error } };
  }

  const includeLlm = config.includeLlmDiagnosis === true;
  const diagnosis = includeLlm
    ? await diagnoseSpanOptionalLlm(span)
    : diagnoseSpanDeterministic(span);

  const diagObj =
    diagnosis && typeof diagnosis === "object"
      ? (diagnosis as {
          summary?: string;
          causes?: string[];
          suggestions?: string[];
        })
      : {};

  const deepLink = buildTraceDeepLink(
    alertsConfigRef?.uiBaseUrl ?? "http://127.0.0.1:4318",
    span.traceId,
    span.spanId
  );

  const details = [
    ...(Array.isArray(diagObj.causes) ? diagObj.causes : []),
    ...(Array.isArray(diagObj.suggestions)
      ? diagObj.suggestions.map((s) => `Suggestion: ${s}`)
      : []),
  ].slice(0, 8);

  const message: AlertMessage = {
    severity: span.statusCode === "error" ? "error" : "warn",
    event: "trigger",
    title: `Trigger "${row.name}" fired`,
    summary:
      typeof diagObj.summary === "string"
        ? diagObj.summary
        : `Trigger "${row.name}" matched span "${span.name}"`,
    details: details.length
      ? details
      : [`Span: ${span.name}`, `Status: ${span.statusCode}`],
    traceId: span.traceId,
    spanId: span.spanId,
    deepLink,
    timestamp: new Date().toISOString(),
    environment: span.environment,
    serviceName: span.serviceName ?? undefined,
  };

  try {
    const result = await sendAlert(
      resolved.name,
      resolved.channel,
      message,
      sendAlertOptsRef
    );
    bus.emit("trigger.fired", {
      triggerId: row.id,
      triggerName: row.name,
      traceId: span.traceId,
      spanId: span.spanId,
      output: { channel: resolved.name, result, diagnosis },
    });
    return {
      status: result.ok ? "ok" : "error",
      output: { channel: resolved.name, result, diagnosis },
    };
  } catch (err) {
    return { status: "error", output: { error: String(err) } };
  }
}

export function diagnoseSpanDeterministic(
  span: NormalizedSpan,
  ancestors: NormalizedSpan[] = []
): {
  summary: string;
  causes: string[];
  suggestions: string[];
  mode: "deterministic";
} {
  const causes: string[] = [];
  const suggestions: string[] = [];

  if (span.statusCode === "error") {
    causes.push(`Span status is error${span.statusMessage ? `: ${span.statusMessage}` : ""}`);
    suggestions.push("Inspect Events/Exceptions and upstream tool outputs.");
  }
  if (span.durationMs >= 5000) {
    causes.push(`High latency (${span.durationMs.toFixed(0)}ms)`);
    suggestions.push("Check model choice, prompt size, and downstream tool latency.");
  }
  if ((span.totalTokens ?? 0) >= 8000) {
    causes.push(`Large token usage (${span.totalTokens})`);
    suggestions.push("Trim context / retrieved chunks; consider a smaller model.");
  }
  if (span.spanKind === "tool") {
    const loopish = ancestors.filter((a) => a.spanKind === "tool" && a.name === span.name).length;
    if (loopish >= 2) {
      causes.push(`Repeated tool call pattern for "${span.name}"`);
      suggestions.push("Add a stop condition or cache tool results.");
    }
  }
  const blob = textBlob(span);
  for (const kind of findPiiKinds(blob)) {
    causes.push(`Possible ${kind} pattern in span IO/attributes`);
    suggestions.push("Redact sensitive fields before logging or prompting.");
  }
  if (causes.length === 0) {
    causes.push("No deterministic anomaly heuristics matched.");
    suggestions.push("Compare with sibling spans in the waterfall and agent graph.");
  }

  return {
    mode: "deterministic",
    summary: `${span.spanKind.toUpperCase()} span "${span.name}" in ${span.environment}: ${causes[0]}`,
    causes,
    suggestions,
  };
}

export async function diagnoseSpanOptionalLlm(
  span: NormalizedSpan,
  ancestors: NormalizedSpan[] = []
): Promise<unknown> {
  const base = diagnoseSpanDeterministic(span, ancestors);
  const key = process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY;
  if (!key) return base;

  // Bounded optional LLM diagnosis — never required for core function.
  try {
    if (process.env.OPENAI_API_KEY) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          max_tokens: 300,
          messages: [
            {
              role: "system",
              content:
                "You diagnose AI agent spans. Reply with JSON {summary,causes,suggestions}. Keep under 400 tokens context.",
            },
            {
              role: "user",
              content: JSON.stringify({
                span: {
                  name: span.name,
                  kind: span.spanKind,
                  status: span.statusCode,
                  message: span.statusMessage,
                  durationMs: span.durationMs,
                  model: span.model,
                  tokens: span.totalTokens,
                  input: span.inputPreview,
                  output: span.outputPreview,
                  environment: span.environment,
                },
                ancestors: ancestors.slice(0, 5).map((a) => ({
                  name: a.name,
                  kind: a.spanKind,
                  status: a.statusCode,
                  durationMs: a.durationMs,
                })),
                deterministic: base,
              }).slice(0, 4000),
            },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { ...base, llmError: await res.text() };
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return {
        ...base,
        mode: "llm",
        llm: data.choices?.[0]?.message?.content ?? null,
      };
    }
  } catch (err) {
    return { ...base, llmError: String(err) };
  }
  return base;
}

export async function evaluateTriggersForSpans(
  db: MoleDb,
  spans: NormalizedSpan[],
  bus: SseBus
): Promise<TriggerEvent[]> {
  const triggers = db.listTriggers().filter((t) => t.enabled);
  const fired: TriggerEvent[] = [];

  for (const span of spans) {
    for (const trg of triggers) {
      const match = parseMatch(trg);
      if (!matchSpan(span, match, db)) continue;
      if (inCooldown(trg)) {
        db.addTriggerRun({
          triggerId: trg.id,
          traceId: span.traceId,
          spanId: span.spanId,
          status: "skipped",
          output: { reason: "cooldown" },
        });
        continue;
      }

      const result = await runAction(trg, span, bus);
      // Update in-memory last_fired_at immediately so later spans in this same
      // OTLP batch respect the cooldown (DB write alone wouldn't refresh `trg`).
      const firedAt = new Date().toISOString();
      trg.last_fired_at = firedAt;
      db.updateTrigger(trg.id, { lastFiredAt: firedAt });
      db.addTriggerRun({
        triggerId: trg.id,
        traceId: span.traceId,
        spanId: span.spanId,
        status: result.status,
        output: result.output,
      });

      const insightSeverity =
        span.statusCode === "error" || match.rule === "pii_secret" ? "error" : "warn";
      db.addInsight({
        kind: `trigger:${trg.action_type}`,
        title: trg.name,
        body:
          typeof result.output === "object" && result.output && "message" in (result.output as object)
            ? String((result.output as { message: string }).message)
            : JSON.stringify(result.output).slice(0, 500),
        severity: insightSeverity,
        traceId: span.traceId,
        spanId: span.spanId,
        environment: span.environment,
      });

      fired.push({
        type: "trigger.fired",
        triggerId: trg.id,
        triggerName: trg.name,
        traceId: span.traceId,
        spanId: span.spanId,
        output: result.output,
      });
    }
  }

  return fired;
}
