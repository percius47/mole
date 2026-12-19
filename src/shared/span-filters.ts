/** Shared span include/exclude + sampling helpers (server ingest + bootstrap mirror). */

export function parseFilterList(raw: string | undefined | null): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function matchGlobOrPrefix(value: string, patterns: string[]): boolean {
  if (!patterns.length) return false;
  const lower = value.toLowerCase();
  return patterns.some((p) => {
    const pat = p.toLowerCase();
    if (pat.endsWith("*")) return lower.startsWith(pat.slice(0, -1));
    if (pat.startsWith("*")) return lower.endsWith(pat.slice(1));
    return lower === pat || lower.startsWith(pat);
  });
}

export function parseSampleRate(raw: string | undefined | null, fallback = 1): number {
  const n = Number(raw ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

export function shouldSample(rate: number, rng: () => number = Math.random): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return rng() < rate;
}

export function shouldExportSpan(opts: {
  name: string;
  route?: string | null;
  includeSpans?: string[];
  excludeSpans?: string[];
  includeRoutes?: string[];
  excludeRoutes?: string[];
  sampleRate?: number;
  rng?: () => number;
}): boolean {
  const rate = opts.sampleRate ?? 1;
  if (!shouldSample(rate, opts.rng)) return false;

  const includeSpans = opts.includeSpans ?? [];
  const excludeSpans = opts.excludeSpans ?? [];
  const includeRoutes = opts.includeRoutes ?? [];
  const excludeRoutes = opts.excludeRoutes ?? [];

  if (excludeSpans.length && matchGlobOrPrefix(opts.name, excludeSpans)) return false;
  if (includeSpans.length && !matchGlobOrPrefix(opts.name, includeSpans)) return false;

  if (opts.route) {
    if (excludeRoutes.length && matchGlobOrPrefix(opts.route, excludeRoutes)) return false;
    if (includeRoutes.length && !matchGlobOrPrefix(opts.route, includeRoutes)) return false;
  }
  return true;
}

/** Server-side ingest filter from MOLE_* env vars. */
export function filterSpansForIngest<T extends { name: string; attributes?: Record<string, unknown> }>(
  spans: T[],
  env: NodeJS.ProcessEnv = process.env
): T[] {
  const includeSpans = parseFilterList(env.MOLE_INCLUDE_SPANS);
  const excludeSpans = parseFilterList(env.MOLE_EXCLUDE_SPANS);
  const includeRoutes = parseFilterList(env.MOLE_INCLUDE_ROUTES);
  const excludeRoutes = parseFilterList(env.MOLE_EXCLUDE_ROUTES);
  const sampleRate = parseSampleRate(env.MOLE_SAMPLE_RATE, 1);

  // No filters configured → pass through
  if (
    !includeSpans.length &&
    !excludeSpans.length &&
    !includeRoutes.length &&
    !excludeRoutes.length &&
    sampleRate >= 1
  ) {
    return spans;
  }

  return spans.filter((s) => {
    const route =
      (s.attributes?.["http.route"] as string | undefined) ??
      (s.attributes?.["http.target"] as string | undefined) ??
      null;
    return shouldExportSpan({
      name: s.name,
      route,
      includeSpans,
      excludeSpans,
      includeRoutes,
      excludeRoutes,
      sampleRate,
    });
  });
}
