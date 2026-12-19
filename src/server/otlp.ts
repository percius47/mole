import { estimateCostUsd } from "../shared/costs.js";
import { normalizeEnvironment } from "../shared/config.js";
import { toNanos, truncate } from "../shared/ids.js";
import type {
  CostModelRow,
  NormalizedSpan,
  SpanKind,
  StatusCode,
} from "../shared/types.js";
import { decodeOtlpProtobuf } from "./otlp-protobuf.js";

type AnyObj = Record<string, unknown>;

function asObj(v: unknown): AnyObj {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as AnyObj) : {};
}

function attrValue(v: unknown): unknown {
  if (v == null) return null;
  if (typeof v !== "object") return v;
  const o = v as AnyObj;
  if ("stringValue" in o) return o.stringValue;
  if ("intValue" in o) return Number(o.intValue);
  if ("doubleValue" in o) return Number(o.doubleValue);
  if ("boolValue" in o) return Boolean(o.boolValue);
  if ("arrayValue" in o) {
    const vals = asObj(o.arrayValue).values;
    return Array.isArray(vals) ? vals.map(attrValue) : [];
  }
  if ("kvlistValue" in o) {
    return attrsToMap(asObj(o.kvlistValue).values);
  }
  if ("bytesValue" in o) return o.bytesValue;
  return v;
}

function attrsToMap(list: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const o = asObj(item);
    const key = String(o.key ?? "");
    if (!key) continue;
    out[key] = attrValue(o.value);
  }
  return out;
}

function hexId(value: unknown): string {
  if (typeof value === "string") {
    // Already hex or base64-ish — if looks like hex keep it
    if (/^[0-9a-fA-F]+$/.test(value) && value.length >= 8) return value.toLowerCase();
    // Try base64 decode to hex
    try {
      const buf = Buffer.from(value, "base64");
      if (buf.length > 0) return buf.toString("hex");
    } catch {
      /* fallthrough */
    }
    return value;
  }
  if (Buffer.isBuffer(value)) return value.toString("hex");
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  return String(value ?? "");
}

function pickString(attrs: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = attrs[k];
    if (typeof v === "string" && v.trim()) return v;
    if (typeof v === "number") return String(v);
  }
  return null;
}

function pickNumber(attrs: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    const v = attrs[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

function mapSpanKind(attrs: Record<string, unknown>, otelKind?: unknown): SpanKind {
  const oi = pickString(attrs, ["openinference.span.kind", "span.kind"]);
  if (oi) {
    const k = oi.toLowerCase();
    if (k === "llm" || k === "tool" || k === "agent" || k === "chain" || k === "retriever")
      return k;
    if (k === "embedding" || k === "reranker") return "retriever";
  }
  if (attrs["gen_ai.operation.name"] || attrs["gen_ai.request.model"] || attrs["llm.model_name"])
    return "llm";
  if (attrs["tool.name"] || attrs["gen_ai.tool.name"]) return "tool";
  if (attrs["retrieval.documents"] || attrs["db.statement"]) return "retriever";
  // OTel span kind enum: 1 INTERNAL, 2 SERVER, 3 CLIENT, 4 PRODUCER, 5 CONSUMER
  if (otelKind === 3 || otelKind === "SPAN_KIND_CLIENT" || otelKind === "CLIENT") return "internal";
  return "internal";
}

function mapStatus(status: unknown): { code: StatusCode; message: string | null } {
  const s = asObj(status);
  const codeRaw = s.code ?? s.status_code;
  const msg = typeof s.message === "string" ? s.message : null;
  if (codeRaw === 2 || codeRaw === "STATUS_CODE_ERROR" || codeRaw === "ERROR" || codeRaw === "error")
    return { code: "error", message: msg };
  if (codeRaw === 1 || codeRaw === "STATUS_CODE_OK" || codeRaw === "OK" || codeRaw === "ok")
    return { code: "ok", message: msg };
  return { code: "unset", message: msg };
}

function previewFromAttrs(attrs: Record<string, unknown>, side: "input" | "output"): string | null {
  if (side === "input") {
    const direct = pickString(attrs, [
      "input.value",
      "gen_ai.prompt",
      "gen_ai.input.messages",
      "llm.input_messages",
      "llm.prompts",
    ]);
    if (direct) return truncate(direct, 500);
    // reconstruct from numbered prompts
    const parts: string[] = [];
    for (let i = 0; i < 20; i++) {
      const p = pickString(attrs, [`gen_ai.prompt.${i}.content`, `llm.input_messages.${i}.message.content`]);
      if (p) parts.push(p);
    }
    return parts.length ? truncate(parts.join("\n"), 500) : null;
  }
  const direct = pickString(attrs, [
    "output.value",
    "gen_ai.completion",
    "gen_ai.output.messages",
    "llm.output_messages",
    "llm.completions",
  ]);
  if (direct) return truncate(direct, 500);
  const parts: string[] = [];
  for (let i = 0; i < 20; i++) {
    const p = pickString(attrs, [
      `gen_ai.completion.${i}.content`,
      `llm.output_messages.${i}.message.content`,
    ]);
    if (p) parts.push(p);
  }
  return parts.length ? truncate(parts.join("\n"), 500) : null;
}

function eventsFromSpan(span: AnyObj): unknown[] {
  const events = span.events ?? span.timeEvents;
  if (Array.isArray(events)) {
    return events.map((e) => {
      const o = asObj(e);
      return {
        name: o.name ?? o.event_name,
        timeUnixNano: toNanos(o.timeUnixNano ?? o.time_unix_nano),
        attributes: Array.isArray(o.attributes) ? attrsToMap(o.attributes) : asObj(o.attributes),
      };
    });
  }
  return [];
}

export function normalizeOtlpExport(
  payload: unknown,
  costModels: CostModelRow[] = []
): NormalizedSpan[] {
  const root = asObj(payload);
  const resourceSpans = (root.resourceSpans ?? root.resource_spans) as unknown;
  if (!Array.isArray(resourceSpans)) return [];

  const out: NormalizedSpan[] = [];

  for (const rs of resourceSpans) {
    const rsObj = asObj(rs);
    const resourceAttrs = Array.isArray(asObj(rsObj.resource).attributes)
      ? attrsToMap(asObj(rsObj.resource).attributes)
      : asObj(asObj(rsObj.resource).attributes);
    const serviceName =
      pickString(resourceAttrs, ["service.name"]) ??
      pickString(resourceAttrs, ["service_name"]);
    const projectName =
      pickString(resourceAttrs, ["project.name", "mole.project"]) ?? serviceName;
    const resourceEnv = pickString(resourceAttrs, [
      "deployment.environment",
      "deployment.environment.name",
      "mole.environment",
      "env",
    ]);

    const scopeSpans = (rsObj.scopeSpans ?? rsObj.scope_spans ?? rsObj.instrumentationLibrarySpans) as unknown;
    if (!Array.isArray(scopeSpans)) continue;

    for (const ss of scopeSpans) {
      const spans = asObj(ss).spans;
      if (!Array.isArray(spans)) continue;
      for (const raw of spans) {
        const span = asObj(raw);
        const attrs = Array.isArray(span.attributes)
          ? attrsToMap(span.attributes)
          : asObj(span.attributes);

        const start = toNanos(span.startTimeUnixNano ?? span.start_time_unix_nano);
        const end = toNanos(span.endTimeUnixNano ?? span.end_time_unix_nano);
        const status = mapStatus(span.status);
        const model = pickString(attrs, [
          "gen_ai.request.model",
          "gen_ai.response.model",
          "llm.model_name",
          "model",
        ]);
        const provider = pickString(attrs, [
          "gen_ai.system",
          "llm.provider",
          "llm.system",
          "provider",
        ]);
        const inputTokens = pickNumber(attrs, [
          "gen_ai.usage.input_tokens",
          "gen_ai.usage.prompt_tokens",
          "llm.token_count.prompt",
          "llm.usage.prompt_tokens",
        ]);
        const outputTokens = pickNumber(attrs, [
          "gen_ai.usage.output_tokens",
          "gen_ai.usage.completion_tokens",
          "llm.token_count.completion",
          "llm.usage.completion_tokens",
        ]);
        const totalTokens =
          pickNumber(attrs, ["gen_ai.usage.total_tokens", "llm.token_count.total"]) ??
          (inputTokens != null || outputTokens != null
            ? (inputTokens ?? 0) + (outputTokens ?? 0)
            : null);

        const sessionId = pickString(attrs, [
          "session.id",
          "gen_ai.conversation.id",
          "mole.session_id",
        ]);
        const spanEnv = pickString(attrs, [
          "deployment.environment",
          "deployment.environment.name",
          "mole.environment",
          "env",
        ]);
        const environment = normalizeEnvironment(spanEnv ?? resourceEnv ?? "dev");

        const cost = estimateCostUsd(model, inputTokens, outputTokens, costModels);

        out.push({
          spanId: hexId(span.spanId ?? span.span_id),
          traceId: hexId(span.traceId ?? span.trace_id),
          parentSpanId: span.parentSpanId || span.parent_span_id
            ? hexId(span.parentSpanId ?? span.parent_span_id)
            : null,
          name: String(span.name ?? "span"),
          spanKind: mapSpanKind(attrs, span.kind),
          serviceName: serviceName ?? pickString(attrs, ["service.name"]),
          projectName:
            pickString(attrs, ["project.name", "mole.project"]) ?? projectName ?? serviceName,
          sessionId,
          environment,
          startTimeNs: start,
          endTimeNs: end >= start ? end : start,
          durationMs: Math.max(0, (end - start) / 1e6),
          statusCode: status.code,
          statusMessage: status.message,
          model,
          provider,
          inputTokens,
          outputTokens,
          totalTokens,
          estimatedCostUsd: cost,
          inputPreview: previewFromAttrs(attrs, "input"),
          outputPreview: previewFromAttrs(attrs, "output"),
          attributes: attrs,
          events: eventsFromSpan(span),
          resource: resourceAttrs,
        });
      }
    }
  }

  return out;
}

export async function parseOtlpBody(
  contentType: string | undefined,
  body: ArrayBuffer | Uint8Array | string
): Promise<unknown> {
  const ct = (contentType ?? "").toLowerCase();
  const bytes =
    typeof body === "string"
      ? Buffer.from(body)
      : body instanceof ArrayBuffer
        ? Buffer.from(body)
        : Buffer.from(body);

  if (ct.includes("protobuf") || ct.includes("application/x-protobuf")) {
    return decodeOtlpProtobuf(bytes);
  }

  // JSON (default)
  const text = bytes.toString("utf8");
  if (!text.trim()) return { resourceSpans: [] };
  return JSON.parse(text);
}
