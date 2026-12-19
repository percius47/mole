import { formatMs } from "../format";
import { flattenTreeNodes, type SpanNode } from "../spanParse";
import type { SpanRow } from "../types";

export function Waterfall(props: {
  tree: SpanNode[];
  spans: SpanRow[];
  selectedId: string | null;
  onSelect: (spanId: string) => void;
}) {
  const start = Math.min(...props.spans.map((s) => s.start_time_ns), Number.POSITIVE_INFINITY);
  const end = Math.max(...props.spans.map((s) => s.end_time_ns), 0);
  const total = Math.max(1, end - start);
  const nodes = flattenTreeNodes(props.tree);

  return (
    <div className="waterfall">
      <div className="waterfall-scale">
        <span>0</span>
        <span>{formatMs(total / 1e6)}</span>
      </div>
      {nodes.map((node) => {
        const s = node.span;
        const left = ((s.start_time_ns - start) / total) * 100;
        const width = Math.max(0.8, ((s.end_time_ns - s.start_time_ns) / total) * 100);
        const selected = props.selectedId === s.span_id;
        return (
          <button
            key={s.span_id}
            className={`wf-row ${selected ? "selected" : ""} ${s.status_code === "error" ? "error" : ""}`}
            onClick={() => props.onSelect(s.span_id)}
            style={{ paddingLeft: 8 + node.depth * 14 }}
          >
            <div className="wf-label" title={s.name}>
              <span className={`kind-dot kind-${s.span_kind}`} />
              <span className="wf-name">{s.name}</span>
              <span className="muted mono wf-kind">{s.span_kind}</span>
            </div>
            <div className="wf-track">
              <div
                className={`wf-bar kind-${s.span_kind} ${s.status_code === "error" ? "error" : ""}`}
                style={{ left: `${left}%`, width: `${width}%` }}
                title={`${s.name} · ${formatMs(s.duration_ms)}`}
              />
            </div>
            <div className="wf-dur">{formatMs(s.duration_ms)}</div>
          </button>
        );
      })}
    </div>
  );
}
