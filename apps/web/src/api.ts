const KEY_STORAGE = "mole.apiKey";

export function getApiKey(): string | null {
  try {
    return sessionStorage.getItem(KEY_STORAGE);
  } catch {
    return null;
  }
}

export function setApiKey(key: string | null): void {
  try {
    if (key) sessionStorage.setItem(KEY_STORAGE, key);
    else sessionStorage.removeItem(KEY_STORAGE);
  } catch {
    /* ignore quota / private mode */
  }
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  const key = getApiKey();
  if (key) headers.set("Authorization", `Bearer ${key}`);

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && data !== null && "error" in data
        ? String((data as { error: unknown }).error)
        : res.statusText || `HTTP ${res.status}`;
    throw new ApiError(res.status, message, data);
  }
  return data as T;
}

export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export const api = {
  authCheck: () =>
    request<{ required: boolean; ok: boolean }>("/api/auth/check").catch(async (err) => {
      if (err instanceof ApiError && err.status === 401) {
        return { required: true, ok: false };
      }
      throw err;
    }),

  health: () => request<{ ok: boolean; traces: number; spans: number; authRequired: boolean }>("/health"),

  listTraces: (params: Record<string, string | number | undefined>) =>
    request<{
      items: import("./types").TraceSearchHit[];
      nextCursor: number | null;
    }>(`/api/traces${qs(params)}`),

  getTrace: (traceId: string) =>
    request<{ trace: import("./types").TraceRow; spans: import("./types").SpanRow[] }>(
      `/api/traces/${encodeURIComponent(traceId)}`
    ),

  listSessions: (params: Record<string, string | number | undefined>) =>
    request<{ items: import("./types").SessionRow[] }>(`/api/sessions${qs(params)}`),

  analytics: (environment?: string) =>
    request<import("./types").AnalyticsSummary>(`/api/analytics${qs({ environment })}`),

  listAnnotations: (spanId: string) =>
    request<{ items: import("./types").AnnotationRow[] }>(
      `/api/spans/${encodeURIComponent(spanId)}/annotations`
    ),

  addAnnotation: (
    spanId: string,
    body: { label?: string; score?: number; note?: string; annotatorKind?: string }
  ) =>
    request<import("./types").AnnotationRow>(`/api/spans/${encodeURIComponent(spanId)}/annotations`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  diagnose: (spanId: string, llm = false) =>
    request<import("./types").DiagnoseResult>(
      `/api/spans/${encodeURIComponent(spanId)}/diagnose${llm ? "?llm=1" : ""}`,
      { method: "POST", body: "{}" }
    ),

  costModels: () => request<{ items: import("./types").CostModelRow[] }>("/api/cost-models"),

  saveCostModel: (body: { modelPattern: string; inputPer1m: number; outputPer1m: number }) =>
    request<import("./types").CostModelRow>("/api/cost-models", {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  listTriggers: () => request<{ items: import("./types").TriggerRow[] }>("/api/triggers"),

  createTrigger: (body: {
    name: string;
    match: unknown;
    actionType: string;
    actionConfig?: unknown;
    cooldownSec?: number;
    enabled?: boolean;
  }) => request<import("./types").TriggerRow>("/api/triggers", { method: "POST", body: JSON.stringify(body) }),

  patchTrigger: (id: string, body: Record<string, unknown>) =>
    request<import("./types").TriggerRow>(`/api/triggers/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  deleteTrigger: (id: string) =>
    request<{ ok: boolean }>(`/api/triggers/${encodeURIComponent(id)}`, { method: "DELETE" }),

  runTrigger: (id: string, body: { traceId?: string; spanId?: string } = {}) =>
    request(`/api/triggers/${encodeURIComponent(id)}/run`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  triggerRuns: () => request<{ items: import("./types").TriggerRunRow[] }>("/api/trigger-runs"),

  insights: () => request<{ items: import("./types").InsightRow[] }>("/api/insights"),

  scan: (repoPath: string) =>
    request<import("./types").RepoProfile>("/api/agent/scan", {
      method: "POST",
      body: JSON.stringify({ repoPath }),
    }),

  propose: (repoPath: string, mode: "auto" | "selective" = "auto") =>
    request<import("./types").PatchPreview>("/api/agent/propose", {
      method: "POST",
      body: JSON.stringify({ repoPath, mode }),
    }),

  apply: (repoPath: string, force = false, mode: "auto" | "selective" = "auto") =>
    request("/api/agent/apply", {
      method: "POST",
      body: JSON.stringify({ repoPath, force, mode }),
    }),

  undo: (repoPath: string) =>
    request<{ ok: boolean }>("/api/agent/undo", {
      method: "POST",
      body: JSON.stringify({ repoPath }),
    }),

  testTrace: (environment?: string) =>
    request<{ traceIds: string[]; spanCount: number; environments: string[] }>(
      "/api/agent/test-trace",
      {
        method: "POST",
        body: JSON.stringify(environment ? { environment, multiEnv: false } : { multiEnv: true }),
      }
    ),
};

export function eventsUrl(): string {
  const key = getApiKey();
  return key ? `/api/events?apiKey=${encodeURIComponent(key)}` : "/api/events";
}
