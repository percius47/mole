import {
  formatMs,
  formatTime,
  formatTokens,
  formatTraceIdShort,
  modelsFromJson,
} from "../format";
import type { TraceRow } from "../types";

export function TraceTable(props: {
  items: TraceRow[];
  selectedId?: string | null;
  onOpen: (traceId: string) => void;
}) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Service</th>
            <th>Root span</th>
            <th>Env</th>
            <th>Status</th>
            <th>Models</th>
            <th>Tokens</th>
            <th>Latency</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {props.items.map((t) => (
            <tr
              key={t.trace_id}
              className={props.selectedId === t.trace_id ? "selected" : ""}
              onClick={() => props.onOpen(t.trace_id)}
            >
              <td>{t.service_name ?? "—"}</td>
              <td>
                <div className="cell-title">
                  {t.root_span_name ?? formatTraceIdShort(t.trace_id)}
                </div>
                <div className="mono muted" title={t.trace_id}>
                  {formatTraceIdShort(t.trace_id)}
                </div>
              </td>
              <td>
                <span className={`env-chip env-${t.environment}`}>{t.environment}</span>
              </td>
              <td>
                <span className={`status ${t.has_error ? "error" : "ok"}`}>{t.status}</span>
              </td>
              <td className="mono">{modelsFromJson(t.models_json).join(", ") || "—"}</td>
              <td>{formatTokens(t.total_tokens)}</td>
              <td>{formatMs(t.duration_ms)}</td>
              <td className="muted">{formatTime(t.start_time_ns)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
