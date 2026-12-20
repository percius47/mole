export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function formatMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1) return `${ms.toFixed(2)} ms`;
  if (ms < 1000) return `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatTokens(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

export function formatUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n === 0) return "$0";
  if (n < 0.0001) return `$${n.toExponential(1)}`;
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

export function formatTime(ns: number): string {
  if (!ns) return "—";
  const d = new Date(ns / 1e6);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function modelsFromJson(modelsJson: string): string[] {
  const parsed = parseJson<unknown>(modelsJson, []);
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Compact display for short padded hex IDs: `abcd…ef012345` (or last 8 if very short). */
export function formatTraceIdShort(id: string): string {
  if (!id) return "—";
  if (id.length <= 12) return id.length <= 8 ? id : `…${id.slice(-8)}`;
  return `${id.slice(0, 4)}…${id.slice(-6)}`;
}

/** Resolve a human-readable error from span status / attributes. */
export function resolveSpanErrorMessage(span: {
  status_message?: string | null;
  attributes_json?: string;
}): string | null {
  if (span.status_message && span.status_message.trim()) {
    return span.status_message;
  }
  let attrs: Record<string, unknown> = {};
  try {
    attrs = JSON.parse(span.attributes_json ?? "{}") as Record<string, unknown>;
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

export function tryParse(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const t = value.trim();
  if (!t) return value;
  if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
    try {
      return JSON.parse(t);
    } catch {
      return value;
    }
  }
  return value;
}
