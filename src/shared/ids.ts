import { randomBytes } from "node:crypto";

export function newId(prefix = ""): string {
  const hex = randomBytes(12).toString("hex");
  return prefix ? `${prefix}_${hex}` : hex;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Convert OTLP nano timestamp (string | number | {low,high}) to number. */
export function toNanos(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  if (value && typeof value === "object") {
    const v = value as { low?: number; high?: number };
    if (typeof v.low === "number" && typeof v.high === "number") {
      return v.high * 2 ** 32 + (v.low >>> 0);
    }
  }
  return Date.now() * 1e6;
}

export function truncate(text: string | null | undefined, max = 500): string | null {
  if (text == null) return null;
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}
