import { useMemo } from "react";
import type { SpanRow } from "../types";

const KIND_RANK: Record<string, number> = {
  agent: 0,
  chain: 1,
  retriever: 2,
  llm: 3,
  tool: 4,
  internal: 5,
};

interface NodePos {
  span: SpanRow;
  x: number;
  y: number;
}

export function AgentGraph(props: {
  spans: SpanRow[];
  selectedId: string | null;
  onSelect: (spanId: string) => void;
}) {
  const layout = useMemo(() => layoutGraph(props.spans), [props.spans]);
  const maxMs = Math.max(1, ...props.spans.map((s) => s.duration_ms));

  return (
    <div className="graph-wrap">
      <svg className="agent-graph" viewBox={`0 0 ${layout.width} ${layout.height}`} role="img">
        {layout.edges.map((e) => {
          const from = layout.nodes.get(e.from);
          const to = layout.nodes.get(e.to);
          if (!from || !to) return null;
          const selected = props.selectedId === e.from || props.selectedId === e.to;
          const hot = e.error || e.durationMs >= maxMs * 0.6;
          return (
            <g key={`${e.from}-${e.to}`}>
              <line
                x1={from.x}
                y1={from.y}
                x2={to.x}
                y2={to.y}
                className={`graph-edge ${e.error ? "error" : hot ? "hot" : ""} ${selected ? "selected" : ""}`}
              />
            </g>
          );
        })}
        {[...layout.nodes.values()].map((n) => {
          const selected = props.selectedId === n.span.span_id;
          return (
            <g
              key={n.span.span_id}
              className={`graph-node kind-${n.span.span_kind} ${selected ? "selected" : ""} ${
                n.span.status_code === "error" ? "error" : ""
              }`}
              transform={`translate(${n.x}, ${n.y})`}
              onClick={() => props.onSelect(n.span.span_id)}
            >
              <rect x={-54} y={-18} width={108} height={36} rx={10} />
              <text textAnchor="middle" y={-2} className="graph-kind">
                {n.span.span_kind}
              </text>
              <text textAnchor="middle" y={12} className="graph-name">
                {truncate(n.span.name, 16)}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="graph-legend muted">
        Agent → Retriever → LLM → Tool. Click a node to sync with the waterfall. Rust edges are errors; amber
        edges are slow.
      </div>
    </div>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function layoutGraph(spans: SpanRow[]) {
  const width = 640;
  const height = Math.max(280, 80 + Math.ceil(spans.length / 3) * 70);
  const columns = new Map<number, SpanRow[]>();
  for (const s of spans) {
    const rank = KIND_RANK[s.span_kind] ?? 5;
    const list = columns.get(rank) ?? [];
    list.push(s);
    columns.set(rank, list);
  }
  const nodes = new Map<string, NodePos>();
  const ranks = [...columns.keys()].sort((a, b) => a - b);
  ranks.forEach((rank, colIdx) => {
    const list = (columns.get(rank) ?? []).sort((a, b) => a.start_time_ns - b.start_time_ns);
    const x = 70 + colIdx * ((width - 140) / Math.max(1, ranks.length - 1 || 1));
    list.forEach((span, i) => {
      const y = 50 + i * 64 + (list.length === 1 ? 70 : 0);
      nodes.set(span.span_id, { span, x, y });
    });
  });

  const byId = new Map(spans.map((s) => [s.span_id, s]));
  const edges: Array<{ from: string; to: string; error: boolean; durationMs: number }> = [];
  for (const s of spans) {
    if (s.parent_span_id && byId.has(s.parent_span_id)) {
      edges.push({
        from: s.parent_span_id,
        to: s.span_id,
        error: s.status_code === "error" || byId.get(s.parent_span_id)?.status_code === "error",
        durationMs: s.duration_ms,
      });
    }
  }

  return { nodes, edges, width, height };
}
