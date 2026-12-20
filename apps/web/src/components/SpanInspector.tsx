import { useEffect, useState } from "react";
import { api } from "../api";
import {
  formatMs,
  formatTokens,
  formatUsd,
  prettyJson,
  resolveSpanErrorMessage,
} from "../format";
import { extractDocuments, extractMessages, extractToolArgs, spanAttrs, spanEvents } from "../spanParse";
import type { AnnotationRow, DiagnoseResult, SpanRow } from "../types";

const TABS = [
  { id: "io", label: "Messages / IO" },
  { id: "tool", label: "Tool" },
  { id: "docs", label: "Docs" },
  { id: "metrics", label: "Latency / Cost" },
  { id: "events", label: "Events" },
  { id: "raw", label: "Attributes" },
  { id: "notes", label: "Notes" },
] as const;

type TabId = (typeof TABS)[number]["id"];

export function SpanInspector(props: { span: SpanRow | null }) {
  const [tab, setTab] = useState<TabId>("io");
  const [notes, setNotes] = useState<AnnotationRow[]>([]);
  const [label, setLabel] = useState("");
  const [score, setScore] = useState("");
  const [note, setNote] = useState("");
  const [diag, setDiag] = useState<DiagnoseResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setDiag(null);
    setErr(null);
    setTab("io");
    if (!props.span) {
      setNotes([]);
      return;
    }
    api
      .listAnnotations(props.span.span_id)
      .then((r) => setNotes(r.items))
      .catch(() => setNotes([]));
  }, [props.span?.span_id]);

  if (!props.span) {
    return (
      <div className="inspector empty-inspector">
        <p>Select a span in the waterfall or graph. Use j / k to walk the tree.</p>
      </div>
    );
  }

  const span = props.span;
  const messages = extractMessages(span);
  const tool = extractToolArgs(span);
  const docs = extractDocuments(span);
  const events = spanEvents(span);
  const attrs = spanAttrs(span);
  const errorMessage = resolveSpanErrorMessage(span);

  const saveNote = async () => {
    setBusy(true);
    try {
      await api.addAnnotation(span.span_id, {
        label: label || undefined,
        score: score ? Number(score) : undefined,
        note: note || undefined,
        annotatorKind: "human",
      });
      const r = await api.listAnnotations(span.span_id);
      setNotes(r.items);
      setLabel("");
      setScore("");
      setNote("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const digDeeper = async () => {
    setBusy(true);
    setErr(null);
    try {
      const result = await api.diagnose(span.span_id);
      setDiag(result);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="inspector">
      <header className="inspector-head">
        <div>
          <div className="muted mono">{span.span_kind}</div>
          <h3>{span.name}</h3>
          <div className="muted">
            {span.status_code}
            {span.status_message ? ` · ${span.status_message}` : ""} · {formatMs(span.duration_ms)}
          </div>
        </div>
        <button className="btn amber" disabled={busy} onClick={() => void digDeeper()}>
          Dig Deeper
        </button>
      </header>
      {err && <div className="banner error">{err}</div>}
      {span.status_code === "error" && errorMessage && (
        <div className="banner error span-error-banner" role="alert">
          <strong>Error</strong>
          <pre className="span-error-text">{errorMessage}</pre>
        </div>
      )}
      {span.status_code === "error" && !errorMessage && (
        <div className="banner error span-error-banner" role="alert">
          <strong>Error</strong>
          <span>Span status is error (no message recorded).</span>
        </div>
      )}
      {diag && (
        <div className="diag-card">
          <strong>{diag.summary}</strong>
          <ul>
            {diag.causes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="muted">Suggestions</div>
          <ul>
            {diag.suggestions.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="tabs burrow-tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`burrow-pill${tab === t.id ? " active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {tab === "io" && (
          <div className="msg-list io-payload">
            {[...messages.input, ...messages.output].map((m, i) => (
              <article key={i} className="msg">
                <div className="msg-role">{m.role}</div>
                <pre className="io-pre">{m.content}</pre>
              </article>
            ))}
            {(span.input_preview || span.output_preview) && (
              <>
                {span.input_preview && (
                  <article className="msg">
                    <div className="msg-role">input</div>
                    <pre className="io-pre">{span.input_preview}</pre>
                  </article>
                )}
                {span.output_preview && (
                  <article className="msg">
                    <div className="msg-role">output</div>
                    <pre className="io-pre">{span.output_preview}</pre>
                  </article>
                )}
              </>
            )}
            {messages.input.length + messages.output.length === 0 &&
              !span.input_preview &&
              !span.output_preview && (
                <p className="muted">No message payloads on this span.</p>
              )}
          </div>
        )}
        {tab === "tool" && (
          <div>
            <div className="kv">
              <span>Tool</span>
              <strong>{tool.name ?? "—"}</strong>
            </div>
            <div className="muted">Arguments</div>
            <pre className="json">{prettyJson(tool.input ?? {})}</pre>
            <div className="muted">Output</div>
            <pre className="json">{prettyJson(tool.output ?? {})}</pre>
          </div>
        )}
        {tab === "docs" && (
          <div className="doc-list">
            {docs.length === 0 && <p className="muted">No retrieved documents on this span.</p>}
            {docs.map((d, i) => (
              <article key={i} className="doc">
                <div className="mono muted">{String(d.id ?? `doc-${i}`)}</div>
                <pre>{String(d.content ?? d.text ?? prettyJson(d))}</pre>
              </article>
            ))}
          </div>
        )}
        {tab === "metrics" && (
          <div className="metric-grid">
            <Metric label="Latency" value={formatMs(span.duration_ms)} />
            <Metric label="Input tokens" value={formatTokens(span.input_tokens)} />
            <Metric label="Output tokens" value={formatTokens(span.output_tokens)} />
            <Metric label="Total tokens" value={formatTokens(span.total_tokens)} />
            <Metric label="Est. cost" value={formatUsd(span.estimated_cost_usd)} />
            <Metric label="Model" value={span.model ?? "—"} />
            <Metric label="Provider" value={span.provider ?? "—"} />
            <Metric label="Environment" value={span.environment} />
          </div>
        )}
        {tab === "events" && (
          <div>
            {events.length === 0 && <p className="muted">No events recorded.</p>}
            {events.map((ev, i) => (
              <article key={i} className="event">
                <strong>{ev.name ?? "event"}</strong>
                <pre className="json">{prettyJson(ev.attributes ?? {})}</pre>
              </article>
            ))}
          </div>
        )}
        {tab === "raw" && <pre className="json">{prettyJson(attrs)}</pre>}
        {tab === "notes" && (
          <div>
            <div className="note-form">
              <input placeholder="Label" value={label} onChange={(e) => setLabel(e.target.value)} />
              <input placeholder="Score" value={score} onChange={(e) => setScore(e.target.value)} />
              <textarea placeholder="Note" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn" disabled={busy} onClick={() => void saveNote()}>
                Save annotation
              </button>
            </div>
            {notes.map((n) => (
              <article key={n.id} className="note">
                <strong>{n.label ?? "note"}</strong>
                {n.score != null && <span className="muted"> · {n.score}</span>}
                <p>{n.note}</p>
                <div className="muted">{n.created_at}</div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Metric(props: { label: string; value: string }) {
  return (
    <div className="metric">
      <div className="muted">{props.label}</div>
      <strong>{props.value}</strong>
    </div>
  );
}
