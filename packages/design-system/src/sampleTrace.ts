export type SampleSpanKind = "agent" | "retriever" | "llm" | "tool" | "chain" | "internal";

export interface SampleSpan {
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: SampleSpanKind;
  startMs: number;
  durationMs: number;
  status: "ok" | "error";
  statusMessage?: string;
  model?: string;
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  inputPreview: string;
  outputPreview: string;
  attributes: Record<string, string | number | boolean>;
  events?: Array<{ name: string; message: string }>;
}

export interface SampleTrace {
  traceId: string;
  serviceName: string;
  environment: "dev" | "staging" | "prod";
  rootName: string;
  durationMs: number;
  totalTokens: number;
  hasError: boolean;
  spans: SampleSpan[];
}

/** Shared interactive sample: agent → retriever → llm → tool → llm + error. */
export const sampleTrace: SampleTrace = {
  traceId: "tr_sample_support_9c2a",
  serviceName: "demo-agent",
  environment: "dev",
  rootName: "support_agent.run",
  durationMs: 4200,
  totalTokens: 1180,
  hasError: true,
  spans: [
    {
      spanId: "sp_agent",
      parentSpanId: null,
      name: "support_agent.run",
      kind: "agent",
      startMs: 0,
      durationMs: 4200,
      status: "ok",
      inputPreview: "How do I reset my API key?",
      outputPreview: "I rotated the key and notified the user.",
      attributes: {
        "openinference.span.kind": "agent",
        "session.id": "sess_sample",
        "deployment.environment": "dev",
      },
    },
    {
      spanId: "sp_retriever",
      parentSpanId: "sp_agent",
      name: "knowledge.retrieve",
      kind: "retriever",
      startMs: 50,
      durationMs: 330,
      status: "ok",
      inputPreview: "API key reset",
      outputPreview: "2 chunks",
      attributes: {
        "openinference.span.kind": "retriever",
        "retrieval.documents": 2,
      },
    },
    {
      spanId: "sp_llm_1",
      parentSpanId: "sp_agent",
      name: "chat.completions",
      kind: "llm",
      startMs: 400,
      durationMs: 1400,
      status: "ok",
      model: "gpt-4o-mini",
      provider: "openai",
      inputTokens: 420,
      outputTokens: 160,
      totalTokens: 580,
      inputPreview: "User asked about API key reset. Docs attached.",
      outputPreview: "I'll rotate your key with the tool.",
      attributes: {
        "openinference.span.kind": "llm",
        "gen_ai.system": "openai",
        "gen_ai.request.model": "gpt-4o-mini",
        "gen_ai.usage.input_tokens": 420,
        "gen_ai.usage.output_tokens": 160,
      },
    },
    {
      spanId: "sp_tool",
      parentSpanId: "sp_agent",
      name: "rotate_api_key",
      kind: "tool",
      startMs: 1850,
      durationMs: 350,
      status: "ok",
      inputPreview: '{"userId":"u_42"}',
      outputPreview: '{"ok":true,"suffix":"a9f3"}',
      attributes: {
        "openinference.span.kind": "tool",
        "tool.name": "rotate_api_key",
      },
    },
    {
      spanId: "sp_llm_2",
      parentSpanId: "sp_agent",
      name: "chat.completions",
      kind: "llm",
      startMs: 2250,
      durationMs: 1350,
      status: "ok",
      model: "gpt-4o-mini",
      provider: "openai",
      inputTokens: 510,
      outputTokens: 90,
      totalTokens: 600,
      inputPreview: "Tool succeeded. Draft final reply.",
      outputPreview: "Your API key was rotated. The new key ends in a9f3.",
      attributes: {
        "openinference.span.kind": "llm",
        "gen_ai.system": "openai",
        "gen_ai.request.model": "gpt-4o-mini",
        "gen_ai.usage.input_tokens": 510,
        "gen_ai.usage.output_tokens": 90,
      },
    },
    {
      spanId: "sp_error",
      parentSpanId: "sp_agent",
      name: "notify_slack",
      kind: "tool",
      startMs: 3650,
      durationMs: 450,
      status: "error",
      statusMessage: "Slack API returned 503",
      inputPreview: '{"channel":"#support"}',
      outputPreview: "upstream 503",
      attributes: {
        "openinference.span.kind": "tool",
        "tool.name": "notify_slack",
      },
      events: [{ name: "exception", message: "Slack API returned 503" }],
    },
  ],
};

export function spanDepth(span: SampleSpan, spans: SampleSpan[]): number {
  let depth = 0;
  let parent = span.parentSpanId;
  while (parent) {
    depth += 1;
    parent = spans.find((s) => s.spanId === parent)?.parentSpanId ?? null;
  }
  return depth;
}
