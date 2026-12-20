import type { MoleDb } from "../server/db.js";
import { diagnoseSpanDeterministic } from "../agent/triggers.js";
import type { NormalizedSpan, SpanRow } from "../shared/types.js";

export type McpToolName =
  | "list_traces"
  | "get_trace"
  | "get_errors"
  | "get_trigger_alerts"
  | "get_analytics"
  | "setup_guide";

export interface McpToolDef {
  name: McpToolName;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: McpToolDef[] = [
  {
    name: "list_traces",
    description:
      "List recent Mole traces with filters for environment, status, span kind, and text query.",
    inputSchema: {
      type: "object",
      properties: {
        env: { type: "string", enum: ["prod", "staging", "dev", "all"], default: "all" },
        status: { type: "string", enum: ["ok", "error", "all"], default: "all" },
        kind: {
          type: "string",
          description: "Span kind filter (agent|llm|tool|retriever|chain|internal)",
        },
        query: { type: "string" },
        limit: { type: "number", default: 20 },
      },
    },
  },
  {
    name: "get_trace",
    description:
      "Fetch a Mole trace. Use summaryOnly to omit raw prompt/completion bodies; maxChars caps total payload size.",
    inputSchema: {
      type: "object",
      required: ["traceId"],
      properties: {
        traceId: { type: "string" },
        summaryOnly: {
          type: "boolean",
          description:
            "When true, return metadata + compact per-span summaries without full prompt/completion bodies.",
        },
        maxChars: {
          type: "number",
          description: "Cap total serialized response size (adds a truncation notice).",
        },
      },
    },
  },
  {
    name: "get_errors",
    description: "List recent error traces and failing spans with messages and parent context.",
    inputSchema: {
      type: "object",
      properties: {
        env: { type: "string", enum: ["prod", "staging", "dev", "all"], default: "all" },
        sinceMinutes: { type: "number", default: 60 },
        limit: { type: "number", default: 20 },
      },
    },
  },
  {
    name: "get_trigger_alerts",
    description: "Return configured deterministic trigger rules and recent fired alert history.",
    inputSchema: {
      type: "object",
      properties: {
        env: { type: "string", enum: ["prod", "staging", "dev", "all"], default: "all" },
        limit: { type: "number", default: 20 },
      },
    },
  },
  {
    name: "get_analytics",
    description:
      "Return analytics rollups: trace count, p50/p95 latency, error rate, tokens, cost, by env and model.",
    inputSchema: {
      type: "object",
      properties: {
        env: { type: "string", enum: ["prod", "staging", "dev", "all"], default: "all" },
        sinceHours: { type: "number", default: 24 },
      },
    },
  },
  {
    name: "setup_guide",
    description:
      "Return copy-ready mole_tracing setup and selective withMoleTrace / @mole.trace snippets for TS or Python.",
    inputSchema: {
      type: "object",
      properties: {
        language: { type: "string", enum: ["ts", "py"], default: "ts" },
        mode: { type: "string", enum: ["auto", "selective"], default: "selective" },
        targetDescription: { type: "string" },
      },
    },
  },
];

function attrsOf(span: SpanRow): Record<string, unknown> {
  try {
    return JSON.parse(span.attributes_json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function eventsOf(span: SpanRow): unknown[] {
  try {
    return JSON.parse(span.events_json) as unknown[];
  } catch {
    return [];
  }
}

function toNormalized(span: SpanRow): NormalizedSpan {
  return {
    spanId: span.span_id,
    traceId: span.trace_id,
    parentSpanId: span.parent_span_id,
    name: span.name,
    spanKind: span.span_kind,
    serviceName: span.service_name,
    projectName: span.project_name,
    sessionId: span.session_id,
    environment: span.environment,
    startTimeNs: span.start_time_ns,
    endTimeNs: span.end_time_ns,
    durationMs: span.duration_ms,
    statusCode: span.status_code,
    statusMessage: span.status_message,
    model: span.model,
    provider: span.provider,
    inputTokens: span.input_tokens,
    outputTokens: span.output_tokens,
    totalTokens: span.total_tokens,
    estimatedCostUsd: span.estimated_cost_usd,
    inputPreview: span.input_preview,
    outputPreview: span.output_preview,
    attributes: attrsOf(span),
    events: eventsOf(span),
    resource: {},
  };
}

function extractMessages(attrs: Record<string, unknown>) {
  const input: Array<{ role: string; content: string }> = [];
  const output: Array<{ role: string; content: string }> = [];
  for (let i = 0; i < 40; i++) {
    const ir = attrs[`llm.input_messages.${i}.message.role`];
    const ic = attrs[`llm.input_messages.${i}.message.content`];
    if (ir != null || ic != null) {
      input.push({ role: String(ir ?? "user"), content: String(ic ?? "") });
    }
    const or_ = attrs[`llm.output_messages.${i}.message.role`];
    const oc = attrs[`llm.output_messages.${i}.message.content`];
    if (or_ != null || oc != null) {
      output.push({
        role: String(or_ ?? "assistant"),
        content: String(oc ?? ""),
      });
    }
  }
  return { input, output };
}

/** Resolve a human-readable error message from span columns + attributes. */
export function resolveErrorMessage(
  span: Pick<SpanRow, "status_message" | "attributes_json">
): string | null {
  if (span.status_message && span.status_message.trim()) {
    return span.status_message;
  }
  let attrs: Record<string, unknown> = {};
  try {
    attrs = JSON.parse(span.attributes_json) as Record<string, unknown>;
  } catch {
    attrs = {};
  }
  for (const key of [
    "error.message",
    "exception.message",
    "status_message",
    "otel.status_description",
  ]) {
    const v = attrs[key];
    if (typeof v === "string" && v.trim()) return v;
  }
  return null;
}

function spanTriggers(span: SpanRow): string[] {
  const diag = diagnoseSpanDeterministic(toNormalized(span));
  // Omit boilerplate "No deterministic anomaly heuristics matched"
  if (
    diag.causes.length === 1 &&
    diag.causes[0] === "No deterministic anomaly heuristics matched."
  ) {
    return [];
  }
  return diag.causes;
}

function capJson(value: unknown, maxChars: number): unknown {
  const raw = JSON.stringify(value);
  if (raw.length <= maxChars) return value;
  const notice = `…truncated (${raw.length} chars → ${maxChars})`;
  // Progressively strip heavy fields
  if (value && typeof value === "object" && "spans" in (value as object)) {
    const v = value as {
      trace: unknown;
      spans: Array<Record<string, unknown>>;
      truncated?: string;
    };
    const slimSpans = v.spans.map((s) => ({
      spanId: s.spanId,
      parentSpanId: s.parentSpanId,
      name: s.name,
      status: s.status,
      durationMs: s.durationMs,
      model: s.model,
      tokens: s.totalTokens ?? s.tokens,
      errorMessage: s.errorMessage ?? s.statusMessage ?? null,
      triggers: s.triggers ?? [],
    }));
    const slim = { trace: v.trace, spans: slimSpans, truncated: notice };
    const slimRaw = JSON.stringify(slim);
    if (slimRaw.length <= maxChars) return slim;
    // Hard cut of spans list
    const kept: typeof slimSpans = [];
    for (const s of slimSpans) {
      const trial = {
        trace: v.trace,
        spans: [...kept, s],
        truncated: notice,
      };
      if (JSON.stringify(trial).length > maxChars) break;
      kept.push(s);
    }
    return {
      trace: v.trace,
      spans: kept,
      truncated: notice,
    };
  }
  return { truncated: notice, preview: raw.slice(0, Math.max(0, maxChars - 80)) };
}

export function listErrorItems(
  db: MoleDb,
  opts: { env?: string; sinceMinutes?: number; limit?: number } = {}
): { items: unknown[]; sinceMinutes: number; env: string } {
  const env = opts.env ?? "all";
  const sinceMinutes = opts.sinceMinutes ?? 60;
  const limit = Math.min(opts.limit ?? 20, 100);
  const sinceNs = (Date.now() - sinceMinutes * 60_000) * 1e6;
  const traces = db.listTraces({
    environment: env === "all" ? undefined : env,
    status: "error",
    limit: 100,
  });
  const items: unknown[] = [];
  for (const t of traces.items) {
    if (t.start_time_ns < sinceNs) continue;
    const detail = db.getTrace(t.trace_id);
    if (!detail) continue;
    for (const s of detail.spans) {
      if (s.status_code !== "error") continue;
      const parent = detail.spans.find((p) => p.span_id === s.parent_span_id);
      items.push({
        traceId: t.trace_id,
        traceName: t.root_span_name,
        env: t.environment,
        spanId: s.span_id,
        spanName: s.name,
        kind: s.span_kind,
        errorMessage: resolveErrorMessage(s),
        durationMs: s.duration_ms,
        attributes: attrsOf(s),
        events: eventsOf(s),
        parent: parent
          ? { spanId: parent.span_id, name: parent.name, kind: parent.span_kind }
          : null,
      });
      if (items.length >= limit) break;
    }
    if (items.length >= limit) break;
  }
  return { items, sinceMinutes, env };
}

export function callMcpTool(
  db: MoleDb,
  name: string,
  rawArgs: Record<string, unknown> = {}
): unknown {
  switch (name as McpToolName) {
    case "list_traces": {
      const env = String(rawArgs.env ?? "all");
      const status = String(rawArgs.status ?? "all");
      const limit = Math.min(Number(rawArgs.limit ?? 20) || 20, 100);
      const result = db.listTraces({
        environment: env === "all" ? undefined : env,
        status: status === "all" ? undefined : status,
        kind: rawArgs.kind ? String(rawArgs.kind) : undefined,
        q: rawArgs.query ? String(rawArgs.query) : undefined,
        limit,
      });
      return {
        items: result.items.map((t) => ({
          id: t.trace_id,
          name: t.root_span_name,
          env: t.environment,
          status: t.status,
          durationMs: t.duration_ms,
          totalTokens: t.total_tokens,
          estCostUsd: t.estimated_cost_usd,
          spanCount: t.span_count,
          startedAt: new Date(t.start_time_ns / 1e6).toISOString(),
        })),
        nextCursor: result.nextCursor,
      };
    }
    case "get_trace": {
      const traceId = String(rawArgs.traceId ?? "");
      if (!traceId) throw new Error("traceId is required");
      const data = db.getTrace(traceId);
      if (!data) throw new Error(`trace not found: ${traceId}`);
      const summaryOnly = Boolean(rawArgs.summaryOnly);
      const maxChars =
        rawArgs.maxChars != null ? Number(rawArgs.maxChars) : undefined;

      const spans = data.spans.map((s) => {
        const attrs = attrsOf(s);
        const triggers = spanTriggers(s);
        const errorMessage = resolveErrorMessage(s);
        if (summaryOnly) {
          return {
            spanId: s.span_id,
            parentSpanId: s.parent_span_id,
            name: s.name,
            status: s.status_code,
            durationMs: s.duration_ms,
            model: s.model,
            tokens: s.total_tokens,
            errorMessage,
            ...(triggers.length ? { triggers } : {}),
          };
        }
        const messages = extractMessages(attrs);
        const diag = diagnoseSpanDeterministic(toNormalized(s));
        const hasAnomaly =
          !(
            diag.causes.length === 1 &&
            diag.causes[0] === "No deterministic anomaly heuristics matched."
          );
        return {
          spanId: s.span_id,
          parentSpanId: s.parent_span_id,
          name: s.name,
          kind: s.span_kind,
          env: s.environment,
          status: s.status_code,
          statusMessage: s.status_message,
          errorMessage,
          durationMs: s.duration_ms,
          model: s.model,
          provider: s.provider,
          inputTokens: s.input_tokens,
          outputTokens: s.output_tokens,
          totalTokens: s.total_tokens,
          estCostUsd: s.estimated_cost_usd,
          inputPreview: s.input_preview,
          outputPreview: s.output_preview,
          messages,
          tool:
            s.span_kind === "tool"
              ? {
                  input: s.input_preview,
                  output: s.output_preview,
                  name: attrs["tool.name"] ?? s.name,
                }
              : null,
          retrieval:
            s.span_kind === "retriever"
              ? {
                  documents:
                    attrs["retrieval.documents"] ?? attrs["output.value"] ?? null,
                }
              : null,
          events: eventsOf(s),
          attributes: attrs,
          annotations: db.listAnnotations(s.span_id),
          ...(hasAnomaly
            ? { analysis: diag, triggers }
            : triggers.length
              ? { triggers }
              : {}),
        };
      });

      const payload = {
        trace: {
          id: data.trace.trace_id,
          name: data.trace.root_span_name,
          env: data.trace.environment,
          status: data.trace.status,
          durationMs: data.trace.duration_ms,
          totalTokens: data.trace.total_tokens,
          estCostUsd: data.trace.estimated_cost_usd,
          spanCount: data.trace.span_count,
          service: data.trace.service_name,
          project: data.trace.project_name,
          sessionId: data.trace.session_id,
          models: JSON.parse(data.trace.models_json),
        },
        spans,
      };

      if (maxChars != null && Number.isFinite(maxChars) && maxChars > 0) {
        return capJson(payload, maxChars);
      }
      return payload;
    }
    case "get_errors": {
      return listErrorItems(db, {
        env: String(rawArgs.env ?? "all"),
        sinceMinutes: Number(rawArgs.sinceMinutes ?? 60) || 60,
        limit: Math.min(Number(rawArgs.limit ?? 20) || 20, 100),
      });
    }
    case "get_trigger_alerts": {
      const env = String(rawArgs.env ?? "all");
      const limit = Math.min(Number(rawArgs.limit ?? 20) || 20, 100);
      const triggers = db.listTriggers().map((t) => {
        let match: Record<string, unknown> = {};
        try {
          match = JSON.parse(t.match_json) as Record<string, unknown>;
        } catch {
          /* ignore */
        }
        return {
          id: t.id,
          name: t.name,
          enabled: Boolean(t.enabled),
          actionType: t.action_type,
          cooldownSec: t.cooldown_sec,
          lastFiredAt: t.last_fired_at,
          match,
        };
      });
      const filtered =
        env === "all"
          ? triggers
          : triggers.filter(
              (t) => !t.match.environment || t.match.environment === env
            );
      const runs = db.listTriggerRuns(limit).map((r) => ({
        id: r.id,
        triggerId: r.trigger_id,
        traceId: r.trace_id,
        spanId: r.span_id,
        status: r.status,
        output: r.output_json ? JSON.parse(r.output_json) : null,
        firedAt: r.fired_at,
      }));
      return { triggers: filtered, recentRuns: runs };
    }
    case "get_analytics": {
      const env = String(rawArgs.env ?? "all");
      const sinceHours = Number(rawArgs.sinceHours ?? 24) || 24;
      const sinceNs = (Date.now() - sinceHours * 3600_000) * 1e6;
      const summary = db.analytics({
        environment: env === "all" ? undefined : env,
        sinceNs,
      });
      return { ...summary, env, sinceHours };
    }
    case "setup_guide": {
      const language = String(rawArgs.language ?? "ts") === "py" ? "py" : "ts";
      const mode =
        String(rawArgs.mode ?? "selective") === "auto" ? "auto" : "selective";
      const target = String(rawArgs.targetDescription ?? "").trim();
      return buildSetupGuide(language, mode, target);
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function buildSetupGuide(
  language: "ts" | "py",
  mode: "auto" | "selective",
  targetDescription: string
): unknown {
  if (language === "py") {
    return {
      language: "py",
      mode,
      files: ["mole_tracing.py"],
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
        MOLE_MODE: mode,
        MOLE_ENVIRONMENT: "dev",
        MOLE_INCLUDE_SPANS: mode === "selective" ? "planner.*,tool.*" : "",
        MOLE_EXCLUDE_SPANS: "health.*,metrics.*",
        MOLE_SAMPLE_RATE: "1.0",
        MOLE_EXPORT_TIMEOUT_MS: "1500",
      },
      bootstrap: "from mole_tracing import init_mole_tracing\ninit_mole_tracing()\n",
      selectiveSnippet: `from mole_tracing import mole, init_mole_tracing
init_mole_tracing()  # respects MOLE_MODE=selective (no global monkey-patch)

@mole.trace(name="planner.run"${targetDescription ? `, attrs={"target": ${JSON.stringify(targetDescription)}}` : ""})
def plan(user_query: str):
    ...

with mole.span("tool.search", {"query": user_query}):
    results = search(user_query)
`,
      notes: [
        "Set MOLE_MODE=selective to skip global auto-instrumentation.",
        "Use MOLE_INCLUDE_SPANS / MOLE_EXCLUDE_SPANS as comma-separated glob/prefix patterns.",
        targetDescription
          ? `Focus instrumentation around: ${targetDescription}`
          : "Describe target modules to your coding agent for selective wiring.",
      ],
    };
  }

  return {
    language: "ts",
    mode,
    files: ["mole_tracing.ts"],
    env: {
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
      MOLE_MODE: mode,
      MOLE_ENVIRONMENT: "dev",
      MOLE_INCLUDE_SPANS: mode === "selective" ? "planner.*,tool.*" : "",
      MOLE_EXCLUDE_SPANS: "health.*,metrics.*",
      MOLE_INCLUDE_ROUTES: "",
      MOLE_EXCLUDE_ROUTES: "/health*,/metrics*",
      MOLE_SAMPLE_RATE: "1.0",
      MOLE_EXPORT_TIMEOUT_MS: "1500",
    },
    bootstrap: `import { initMoleTracing } from "./mole_tracing.js";\ninitMoleTracing();\n`,
    selectiveSnippet: `import { initMoleTracing, withMoleTrace, moleSpan } from "./mole_tracing.js";
initMoleTracing(); // respects MOLE_MODE=selective

export async function plan(userQuery: string) {
  return withMoleTrace("planner.run", async () => {
    // ${targetDescription || "your planner logic"}
    return moleSpan("tool.search", { query: userQuery }, async () => search(userQuery));
  }${targetDescription ? `, { target: ${JSON.stringify(targetDescription)} }` : ""});
}
`,
    notes: [
      "Set MOLE_MODE=selective to skip global auto-instrumentation.",
      "Use MOLE_INCLUDE_SPANS / MOLE_EXCLUDE_SPANS and MOLE_INCLUDE_ROUTES / MOLE_EXCLUDE_ROUTES.",
      targetDescription
        ? `Focus instrumentation around: ${targetDescription}`
        : "Pass targetDescription so a coding agent can wire only the requested call sites.",
    ],
  };
}
