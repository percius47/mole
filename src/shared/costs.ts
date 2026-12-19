export interface CostRate {
  inputPer1M: number;
  outputPer1M: number;
}

/** Default editable model cost estimates (USD per 1M tokens). */
export const DEFAULT_COST_MODELS: Array<{
  model_pattern: string;
  input_per_1m: number;
  output_per_1m: number;
}> = [
  { model_pattern: "gpt-4o-mini", input_per_1m: 0.15, output_per_1m: 0.6 },
  { model_pattern: "gpt-4o", input_per_1m: 2.5, output_per_1m: 10 },
  { model_pattern: "gpt-4.1", input_per_1m: 2.0, output_per_1m: 8.0 },
  { model_pattern: "gpt-4", input_per_1m: 30, output_per_1m: 60 },
  { model_pattern: "o1", input_per_1m: 15, output_per_1m: 60 },
  { model_pattern: "o3", input_per_1m: 10, output_per_1m: 40 },
  { model_pattern: "claude-3-5-haiku", input_per_1m: 0.8, output_per_1m: 4 },
  { model_pattern: "claude-3-5-sonnet", input_per_1m: 3, output_per_1m: 15 },
  { model_pattern: "claude-3-opus", input_per_1m: 15, output_per_1m: 75 },
  { model_pattern: "claude-sonnet-4", input_per_1m: 3, output_per_1m: 15 },
  { model_pattern: "claude-opus-4", input_per_1m: 15, output_per_1m: 75 },
  { model_pattern: "gemini-2.0-flash", input_per_1m: 0.1, output_per_1m: 0.4 },
  { model_pattern: "gemini-1.5-pro", input_per_1m: 1.25, output_per_1m: 5 },
  { model_pattern: "default", input_per_1m: 1.0, output_per_1m: 3.0 },
];

export function estimateCostUsd(
  model: string | null | undefined,
  inputTokens: number | null | undefined,
  outputTokens: number | null | undefined,
  rates: Array<{ model_pattern: string; input_per_1m: number; output_per_1m: number }> = DEFAULT_COST_MODELS
): number {
  const inTok = inputTokens ?? 0;
  const outTok = outputTokens ?? 0;
  if (inTok === 0 && outTok === 0) return 0;
  const rate = resolveRate(model, rates);
  return (inTok / 1_000_000) * rate.inputPer1M + (outTok / 1_000_000) * rate.outputPer1M;
}

function resolveRate(
  model: string | null | undefined,
  rates: Array<{ model_pattern: string; input_per_1m: number; output_per_1m: number }>
): CostRate {
  const m = (model ?? "").toLowerCase();
  let best: { model_pattern: string; input_per_1m: number; output_per_1m: number } | null = null;
  for (const r of rates) {
    if (r.model_pattern === "default") continue;
    if (m.includes(r.model_pattern.toLowerCase())) {
      if (!best || r.model_pattern.length > best.model_pattern.length) best = r;
    }
  }
  if (!best) {
    best = rates.find((r) => r.model_pattern === "default") ?? {
      model_pattern: "default",
      input_per_1m: 1,
      output_per_1m: 3,
    };
  }
  return { inputPer1M: best.input_per_1m, outputPer1M: best.output_per_1m };
}
