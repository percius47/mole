/**
 * Pre-storage PII / secret detection and redaction.
 * Detection and redaction share the same patterns so triggers can fire
 * while SQLite only stores `[REDACTED:<kind>]` placeholders.
 */

export type PiiPattern = { name: string; re: RegExp };

/** Shared detection/redaction regexes (global + sticky-safe via clone). */
export const PII_PATTERNS: PiiPattern[] = [
  { name: "email", re: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g },
  // E.164-style international (+91 98765 43210, +919876543210, +1 415…).
  // Requires leading '+' and 10–15 digits total so timestamps/trace IDs stay clean.
  {
    name: "phone",
    re: /(?<!\w)\+[1-9](?:[\d\s.-]*\d){9,14}(?!\d)/g,
  },
  // NANP / local US-style without requiring '+'.
  {
    name: "phone",
    re: /(?<!\w)(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)\d{3}[-.\s]?\d{4}(?!\w)/g,
  },
  {
    name: "credit_card",
    re: /\b(?:\d[ -]*?){13,19}\b/g,
  },
  { name: "ssn", re: /\b\d{3}-\d{2}-\d{4}\b/g },
  { name: "aws_key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  {
    name: "openai_key",
    re: /\bsk-(?:proj|test|svcacct|ant|live|or)-[A-Za-z0-9_-]{12,}\b/g,
  },
  { name: "openai_key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { name: "github_token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { name: "bearer_token", re: /\bBearer\s+[A-Za-z0-9._\-/+]{16,}/gi },
  {
    name: "env_secret",
    re: /\b[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*[:=]\s*['"]?[A-Za-z0-9._\-/+]{8,}['"]?/g,
  },
  {
    name: "generic_secret",
    re: /\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"]?[A-Za-z0-9_\-]{12,}/gi,
  },
];

function cloneRe(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
}

export function findPiiKinds(text: string): string[] {
  const found = new Set<string>();
  for (const p of PII_PATTERNS) {
    const re = cloneRe(p.re);
    re.lastIndex = 0;
    if (re.test(text)) found.add(p.name);
  }
  return [...found];
}

export function redactSecrets(text: string): { text: string; kinds: string[] } {
  let out = text;
  const kinds = new Set<string>();
  for (const p of PII_PATTERNS) {
    const re = cloneRe(p.re);
    re.lastIndex = 0;
    if (!re.test(out)) continue;
    kinds.add(p.name);
    re.lastIndex = 0;
    out = out.replace(re, `[REDACTED:${p.name}]`);
  }
  return { text: out, kinds: [...kinds] };
}

export function isRedactionEnabled(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env.MOLE_REDACT_SECRETS !== "0";
}

function redactUnknown(value: unknown, kinds: Set<string>): unknown {
  if (typeof value === "string") {
    const r = redactSecrets(value);
    for (const k of r.kinds) kinds.add(k);
    return r.text;
  }
  if (Array.isArray(value)) {
    return value.map((v) => redactUnknown(v, kinds));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactUnknown(v, kinds);
    }
    return out;
  }
  return value;
}

import type { NormalizedSpan } from "../shared/types.js";

/** Redact sensitive fields on a span before SQLite write. Returns kinds found. */
export function redactSpanForStorage(span: NormalizedSpan): {
  span: NormalizedSpan;
  kinds: string[];
} {
  const kinds = new Set<string>();
  const inputPreview =
    span.inputPreview == null
      ? null
      : (() => {
          const r = redactSecrets(span.inputPreview);
          for (const k of r.kinds) kinds.add(k);
          return r.text;
        })();
  const outputPreview =
    span.outputPreview == null
      ? null
      : (() => {
          const r = redactSecrets(span.outputPreview);
          for (const k of r.kinds) kinds.add(k);
          return r.text;
        })();
  const statusMessage =
    span.statusMessage == null
      ? null
      : (() => {
          const r = redactSecrets(span.statusMessage);
          for (const k of r.kinds) kinds.add(k);
          return r.text;
        })();
  const attributes = redactUnknown(span.attributes, kinds) as Record<
    string,
    unknown
  >;
  const events = redactUnknown(span.events, kinds) as unknown[];
  const resource = redactUnknown(span.resource, kinds) as Record<
    string,
    unknown
  >;

  return {
    kinds: [...kinds],
    span: {
      ...span,
      inputPreview,
      outputPreview,
      statusMessage,
      attributes,
      events,
      resource,
    },
  };
}
