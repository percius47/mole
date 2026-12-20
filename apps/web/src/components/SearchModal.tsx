import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { formatMs, formatTime, modelsFromJson } from "../format";
import type { EnvFilter, TraceSearchHit } from "../types";

export function SearchModal(props: {
  open: boolean;
  environment: EnvFilter;
  onClose: () => void;
  onPick: (traceId: string) => void;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<TraceSearchHit[]>([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!props.open) return;
    setQ("");
    setActive(0);
  }, [props.open]);

  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [props.open, props.onClose]);

  useEffect(() => {
    if (!props.open) return;
    const handle = window.setTimeout(() => {
      setBusy(true);
      api
        .listTraces({
          q: q || undefined,
          environment: props.environment === "all" ? undefined : props.environment,
          limit: 50,
        })
        .then((res) => {
          setItems(res.items);
          setActive(0);
        })
        .catch(() => setItems([]))
        .finally(() => setBusy(false));
    }, 120);
    return () => window.clearTimeout(handle);
  }, [q, props.open, props.environment]);

  const hint = useMemo(() => (busy ? "searching…" : `${items.length} traces`), [busy, items.length]);

  if (!props.open) return null;

  return (
    <div className="modal-backdrop" onClick={props.onClose} role="presentation">
      <div
        className="modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Search traces"
      >
        <div className="modal-head">
          <input
            autoFocus
            value={q}
            placeholder="Search traces, errors, tools, spans, payloads…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                props.onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter" && items[active]) {
                props.onPick(items[active]!.trace_id);
              }
            }}
          />
          <span className="muted">{hint}</span>
        </div>
        <ul className="search-results modal-list">
          {items.map((t, i) => (
            <li key={t.trace_id} className="search-result-item">
              <button
                type="button"
                className={`modal-item search-result-btn${i === active ? " active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => props.onPick(t.trace_id)}
              >
                <div className="search-result-main">
                  <strong>{t.root_span_name ?? t.trace_id}</strong>
                  <span className="muted">
                    {t.service_name} · {t.environment} ·{" "}
                    {modelsFromJson(t.models_json).join(", ") || "no model"}
                  </span>
                  {(t.match_reason || t.match_snippet) && (
                    <span className="search-match muted">
                      {t.match_reason}
                      {t.match_reason && t.match_snippet ? " · " : ""}
                      {t.match_snippet}
                    </span>
                  )}
                </div>
                <div className="search-meta">
                  <span className={t.has_error ? "status error" : "status ok"}>{t.status}</span>
                  <span>{formatMs(t.duration_ms)}</span>
                  <span className="muted">{formatTime(t.start_time_ns)}</span>
                </div>
              </button>
            </li>
          ))}
          {items.length === 0 && !busy && (
            <li className="muted pad search-empty">No matching traces.</li>
          )}
        </ul>
      </div>
    </div>
  );
}
