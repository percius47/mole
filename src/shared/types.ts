export type SpanKind =
  | "llm"
  | "tool"
  | "agent"
  | "chain"
  | "retriever"
  | "internal";

export type StatusCode = "ok" | "error" | "unset";

export type Environment = "prod" | "staging" | "dev" | string;

export type AnnotatorKind = "human" | "llm" | "system";

export type TriggerActionType =
  | "notify_ui"
  | "webhook"
  | "shell_command"
  | "llm_diagnose"
  | "email"
  | "slack"
  | "whatsapp";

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
  annotator_kind: AnnotatorKind;
  created_at: string;
}

export interface TriggerMatch {
  span_kind?: SpanKind;
  status?: StatusCode;
  min_duration_ms?: number;
  min_tokens?: number;
  service_name?: string;
  model_contains?: string;
  project_name?: string;
  environment?: string;
  rule?:
    | "latency_spike"
    | "token_budget"
    | "error_burst"
    | "tool_loop"
    | "pii_secret";
  threshold?: number;
  window_sec?: number;
}

export interface TriggerRow {
  id: string;
  name: string;
  enabled: number;
  match_json: string;
  action_type: TriggerActionType;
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
  status: "ok" | "error" | "skipped";
  output_json: string | null;
  fired_at: string;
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

export interface CostModelRow {
  id: string;
  model_pattern: string;
  input_per_1m: number;
  output_per_1m: number;
  updated_at: string;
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

export interface RepoProfile {
  repoPath: string;
  languages: string[];
  packageManager?: string;
  sdks: DetectedSdk[];
  entrypoints: EntrypointHit[];
  callSites: CallSiteHit[];
  scannedFiles: number;
  scannedAt: string;
}

export interface DetectedSdk {
  name: string;
  ecosystem: "npm" | "python" | "other";
  source: string;
  version?: string;
}

export interface EntrypointHit {
  file: string;
  reason: string;
}

export interface CallSiteHit {
  file: string;
  line: number;
  snippet: string;
  sdkHint?: string;
}

export interface NormalizedSpan {
  spanId: string;
  traceId: string;
  parentSpanId: string | null;
  name: string;
  spanKind: SpanKind;
  serviceName: string | null;
  projectName: string | null;
  sessionId: string | null;
  environment: string;
  startTimeNs: number;
  endTimeNs: number;
  durationMs: number;
  statusCode: StatusCode;
  statusMessage: string | null;
  model: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
  inputPreview: string | null;
  outputPreview: string | null;
  attributes: Record<string, unknown>;
  events: unknown[];
  resource: Record<string, unknown>;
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

export interface ServerConfig {
  host: string;
  port: number;
  dbPath: string;
  retentionDays: number | null;
  /** Soft SQLite size cap in megabytes (default 250). Oldest traces pruned when exceeded. */
  maxDbMb?: number;
  corsOrigin: string | null;
  apiKey: string | null;
  uiDir: string | null;
  openBrowser: boolean;
}
