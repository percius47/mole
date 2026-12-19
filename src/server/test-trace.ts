import { randomBytes } from "node:crypto";
import { normalizeEnvironment } from "../shared/config.js";
import type { MoleDb } from "./db.js";
import { normalizeOtlpExport } from "./otlp.js";
import type { EventBus } from "./sse.js";
import { evaluateTriggersForSpans } from "../agent/triggers.js";

function hex(n: number): string {
  return randomBytes(n).toString("hex");
}

function attr(key: string, value: string | number | boolean) {
  if (typeof value === "number") {
    return {
      key,
      value: Number.isInteger(value) ? { intValue: value } : { doubleValue: value },
    };
  }
  if (typeof value === "boolean") return { key, value: { boolValue: value } };
  return { key, value: { stringValue: value } };
}

export interface TestTraceOptions {
  environment?: string;
  multiEnv?: boolean;
  endpoint?: string;
  apiKey?: string | null;
  db?: MoleDb;
  bus?: EventBus;
}

/** Build a realistic multi-span agent trace payload (and optionally a prod variant). */
export function buildTestTracePayloads(opts: TestTraceOptions = {}): unknown[] {
  const now = Date.now();
  const sessionId = `sess_${hex(6)}`;
  const envs = opts.multiEnv
    ? ["dev", "prod"]
    : [normalizeEnvironment(opts.environment ?? "dev")];

  return envs.map((environment, envIdx) => {
    const traceId = hex(16);
    const agentId = hex(8);
    const retrieverId = hex(8);
    const llm1Id = hex(8);
    const toolId = hex(8);
    const llm2Id = hex(8);
    const errId = hex(8);
    const base = now * 1e6 + envIdx * 1e9;

    const service = environment === "prod" ? "support-agent" : "demo-agent";

    return {
      resourceSpans: [
        {
          resource: {
            attributes: [
              attr("service.name", service),
              attr("project.name", "mole-demo"),
              attr("deployment.environment", environment),
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId,
                  spanId: agentId,
                  name: "support_agent.run",
                  kind: 1,
                  startTimeUnixNano: String(base),
                  endTimeUnixNano: String(base + 4200e6),
                  attributes: [
                    attr("openinference.span.kind", "agent"),
                    attr("session.id", sessionId),
                    attr("input.value", "How do I reset my API key?"),
                    attr("output.value", "I rotated the key and emailed the user."),
                    attr("deployment.environment", environment),
                  ],
                  status: { code: 1 },
                },
                {
                  traceId,
                  spanId: retrieverId,
                  parentSpanId: agentId,
                  name: "knowledge.retrieve",
                  kind: 1,
                  startTimeUnixNano: String(base + 50e6),
                  endTimeUnixNano: String(base + 380e6),
                  attributes: [
                    attr("openinference.span.kind", "retriever"),
                    attr("session.id", sessionId),
                    attr(
                      "retrieval.documents",
                      JSON.stringify([
                        { id: "doc-1", content: "API keys can be rotated in Settings → Keys." },
                        { id: "doc-2", content: "Never share live keys in chat logs." },
                      ])
                    ),
                    attr("output.value", "2 chunks"),
                  ],
                  status: { code: 1 },
                },
                {
                  traceId,
                  spanId: llm1Id,
                  parentSpanId: agentId,
                  name: "chat.completions",
                  kind: 1,
                  startTimeUnixNano: String(base + 400e6),
                  endTimeUnixNano: String(base + 1800e6),
                  attributes: [
                    attr("openinference.span.kind", "llm"),
                    attr("gen_ai.system", "openai"),
                    attr("gen_ai.request.model", "gpt-4o-mini"),
                    attr("gen_ai.usage.input_tokens", 420),
                    attr("gen_ai.usage.output_tokens", 160),
                    attr("session.id", sessionId),
                    attr("input.value", "User asked about API key reset. Docs attached."),
                    attr("output.value", "Call rotate_api_key then confirm."),
                    attr("llm.input_messages.0.message.role", "system"),
                    attr("llm.input_messages.0.message.content", "You are a helpful support agent."),
                    attr("llm.input_messages.1.message.role", "user"),
                    attr("llm.input_messages.1.message.content", "How do I reset my API key?"),
                    attr("llm.output_messages.0.message.role", "assistant"),
                    attr(
                      "llm.output_messages.0.message.content",
                      "I'll rotate your key with the tool."
                    ),
                  ],
                  status: { code: 1 },
                },
                {
                  traceId,
                  spanId: toolId,
                  parentSpanId: agentId,
                  name: "rotate_api_key",
                  kind: 1,
                  startTimeUnixNano: String(base + 1850e6),
                  endTimeUnixNano: String(base + 2200e6),
                  attributes: [
                    attr("openinference.span.kind", "tool"),
                    attr("tool.name", "rotate_api_key"),
                    attr("session.id", sessionId),
                    attr("input.value", JSON.stringify({ userId: "u_42" })),
                    attr("output.value", JSON.stringify({ ok: true, suffix: "a9f3" })),
                  ],
                  status: { code: 1 },
                },
                {
                  traceId,
                  spanId: llm2Id,
                  parentSpanId: agentId,
                  name: "chat.completions",
                  kind: 1,
                  startTimeUnixNano: String(base + 2250e6),
                  endTimeUnixNano: String(base + 3600e6),
                  attributes: [
                    attr("openinference.span.kind", "llm"),
                    attr("gen_ai.system", "openai"),
                    attr("gen_ai.request.model", "gpt-4o-mini"),
                    attr("gen_ai.usage.input_tokens", 510),
                    attr("gen_ai.usage.output_tokens", 90),
                    attr("session.id", sessionId),
                    attr("input.value", "Tool succeeded. Draft final reply."),
                    attr(
                      "output.value",
                      "Your API key was rotated. The new key ends in a9f3."
                    ),
                  ],
                  status: { code: 1 },
                },
                {
                  traceId,
                  spanId: errId,
                  parentSpanId: agentId,
                  name: "notify_slack",
                  kind: 1,
                  startTimeUnixNano: String(base + 3650e6),
                  endTimeUnixNano: String(base + 4100e6),
                  attributes: [
                    attr("openinference.span.kind", "tool"),
                    attr("tool.name", "notify_slack"),
                    attr("session.id", sessionId),
                    attr("input.value", JSON.stringify({ channel: "#support" })),
                    attr("output.value", "upstream 503"),
                  ],
                  events: [
                    {
                      name: "exception",
                      timeUnixNano: String(base + 4000e6),
                      attributes: [
                        attr("exception.type", "HttpError"),
                        attr("exception.message", "Slack API returned 503"),
                      ],
                    },
                  ],
                  status: { code: 2, message: "Slack API returned 503" },
                },
              ],
            },
          ],
        },
      ],
    };
  });
}

export async function emitTestTraces(opts: TestTraceOptions = {}): Promise<{
  traceIds: string[];
  spanCount: number;
  environments: string[];
}> {
  const payloads = buildTestTracePayloads({
    ...opts,
    multiEnv: opts.multiEnv ?? opts.environment == null,
  });

  if (opts.db) {
    const costModels = opts.db.getCostModels();
    const allTraceIds: string[] = [];
    let spanCount = 0;
    const envs = new Set<string>();
    for (const payload of payloads) {
      const spans = normalizeOtlpExport(payload, costModels);
      for (const s of spans) envs.add(s.environment);
      const result = opts.db.ingestSpans(spans);
      spanCount += result.spanCount;
      allTraceIds.push(...result.traceIds);
      if (opts.bus) {
        await evaluateTriggersForSpans(opts.db, spans, opts.bus);
        for (const id of result.traceIds) {
          opts.bus.emit("trace.ingested", { traceId: id });
        }
      }
    }
    return { traceIds: allTraceIds, spanCount, environments: [...envs] };
  }

  // HTTP path
  const endpoint = (opts.endpoint ?? "http://127.0.0.1:4318").replace(/\/$/, "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
  const allTraceIds: string[] = [];
  let spanCount = 0;
  const envs = new Set<string>();
  for (const payload of payloads) {
    const spans = normalizeOtlpExport(payload);
    spanCount += spans.length;
    for (const s of spans) {
      envs.add(s.environment);
      if (!allTraceIds.includes(s.traceId)) allTraceIds.push(s.traceId);
    }
    const res = await fetch(`${endpoint}/v1/traces`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`Failed to emit test trace: ${res.status} ${await res.text()}`);
    }
  }
  return { traceIds: allTraceIds, spanCount, environments: [...envs] };
}
