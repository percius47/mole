export type SpanKind = "llm" | "tool" | "agent" | "chain" | "retriever" | "internal";
export type StatusCode = "ok" | "error" | "unset";
export type ViewId = "traces" | "sessions" | "analytics" | "agent" | "costs";
export type EnvFilter = "all" | "prod" | "staging" | "dev";

export interface TraceRow {
  trace_id: string;
  service_name: string | null;
  project_name: string | null;
  session_id: string | null;
  environment: string;
  root_span_name: string | null;
  start_time_ns: number;
  end_time_ns: number;
  duration_ms: number;
  span_count: number;
  status: StatusCode;
  total_input_tokens: number;
  total_output_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  models_json: string;
  has_error: number;
  updated_at: string;
}

/** Trace row enriched with optional search match context. */
export interface TraceSearchHit extends TraceRow {
  match_reason?: string | null;
  match_snippet?: string | null;
}

export interface SpanRow {
  span_id: string;
  trace_id: string;
  parent_span_id: string | null;
  name: string;
  span_kind: SpanKind;
  service_name: string | null;
  project_name: string | null;
  session_id: string | null;
  environment: string;
  start_time_ns: number;
  end_time_ns: number;
  duration_ms: number;
  status_code: StatusCode;
  status_message: string | null;
  model: string | null;
  provider: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  estimated_cost_usd: number | null;
  input_preview: string | null;
  output_preview: string | null;
  attributes_json: string;
  events_json: string;
  resource_json: string;
}

export interface AnnotationRow {
  id: string;
  span_id: string;
  trace_id: string;
  label: string | null;
  score: number | null;
  note: string | null;
  annotator_kind: string;
  created_at: string;
}

export interface SessionRow {
  session_id: string;
  project_name: string | null;
  service_name: string | null;
  environment: string;
  trace_count: number;
  span_count: number;
  start_time_ns: number;
  end_time_ns: number;
  has_error: number;
  total_tokens: number;
  estimated_cost_usd: number;
  updated_at: string;
}

export interface AnalyticsSummary {
  totalTraces: number;
  totalSpans: number;
  errorRate: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
  byModel: Array<{ model: string; count: number; tokens: number; cost: number }>;
  byKind: Array<{ kind: string; count: number; errorCount: number; avgMs: number }>;
  byEnvironment: Array<{
    environment: string;
    count: number;
    errors: number;
    tokens: number;
    cost: number;
  }>;
  tracesOverTime: Array<{ bucket: string; count: number; errors: number }>;
}

export interface CostModelRow {
  id: string;
  model_pattern: string;
  input_per_1m: number;
  output_per_1m: number;
  updated_at: string;
}

export interface TriggerRow {
  id: string;
  name: string;
  enabled: number;
  match_json: string;
  action_type: string;
  action_config_json: string;
  cooldown_sec: number;
  last_fired_at: string | null;
  created_at: string;
}

export interface TriggerRunRow {
  id: string;
  trigger_id: string;
  trace_id: string | null;
  span_id: string | null;
  status: string;
  output_json: string | null;
  fired_at: string;
  /** CamelCase aliases for UI / API consumers. */
  traceId?: string | null;
  spanId?: string | null;
  createdAt?: string;
  trigger_name?: string | null;
}

export interface InsightRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  severity: "info" | "warn" | "error";
  trace_id: string | null;
  span_id: string | null;
  environment: string | null;
  created_at: string;
  read: number;
}

export interface RepoProfile {
  repoPath: string;
  languages: string[];
  packageManager?: string;
  sdks: Array<{ name: string; ecosystem: string; source: string; version?: string }>;
  entrypoints: Array<{ file: string; reason: string }>;
  callSites: Array<{ file: string; line: number; snippet: string; sdkHint?: string }>;
  scannedFiles: number;
  scannedAt: string;
}

export interface PatchPreview {
  profile: RepoProfile;
  patch: {
    files: Array<{ path: string; action: string; content: string }>;
    installCommand: string;
    envSnippet: string;
    notes: string[];
  };
  unifiedDiff: string;
  dirtyFiles: string[];
}

export interface DiagnoseResult {
  summary: string;
  causes: string[];
  suggestions: string[];
  mode?: string;
  llm?: string | null;
}

export const SPAN_KINDS: SpanKind[] = [
  "agent",
  "llm",
  "tool",
  "retriever",
  "chain",
  "internal",
];
