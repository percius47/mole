import { useEffect, useMemo, useState } from "react";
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
import { CopyButton } from "./CopyButton";
import { PayloadView } from "./PayloadView";

type TabId = "io" | "tool" | "docs" | "metrics" | "events" | "raw" | "notes";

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

  const span = props.span;
  const messages = useMemo(
    () => (span ? extractMessages(span) : { input: [], output: [] }),
    [span]
  );
  const tool = useMemo(() => (span ? extractToolArgs(span) : { name: null, input: {}, output: {} }), [span]);
  const docs = useMemo(() => (span ? extractDocuments(span) : []), [span]);
  const events = useMemo(() => (span ? spanEvents(span) : []), [span]);
  const attrs = useMemo(() => (span ? spanAttrs(span) : {}), [span]);
  const errorMessage = span ? resolveSpanErrorMessage(span) : null;
  const attrsJson = useMemo(() => prettyJson(attrs), [attrs]);

  const tabs = useMemo(() => {
    const toolLabel = tool.name ? `Tool: ${tool.name}` : "Tool";
    return [
      { id: "io" as const, label: "Messages / IO" },
      { id: "tool" as const, label: toolLabel },
      { id: "docs" as const, label: "Docs" },
      { id: "metrics" as const, label: "Latency / Cost" },
      { id: "events" as const, label: "Events" },
      { id: "raw" as const, label: "Attributes" },
      { id: "notes" as const, label: "Notes" },
    ];
  }, [tool.name]);

  if (!span) {
    return (
      <div className="inspector empty-inspector">
        <p>Select a span in the waterfall or graph. Use j / k to walk the tree.</p>
      </div>
    );
  }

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

  const ioMessages = [...messages.input, ...messages.output];

  return (
    <div className="inspector">
      <header className="inspector-head">
        <div>
          <div className="muted mono">{span.span_kind}</div>
          <h3>{span.name}</h3>
          <div className="muted inspector-ids">
            <span>
              {span.status_code}
              {span.status_message ? ` · ${span.status_message}` : ""} · {formatMs(span.duration_ms)}
            </span>
            <span className="mono id-with-copy">
              span {span.span_id}
              <CopyButton text={span.span_id} label="Copy span" />
            </span>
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
        {tabs.map((t) => (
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
            {ioMessages.map((m, i) => (
              <article key={`${m.role}-${i}`} className="msg">
                <div className="msg-role-row">
                  <div className="msg-role">{m.role}</div>
                </div>
                <PayloadView content={m.content} />
              </article>
            ))}
            {ioMessages.length === 0 && (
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
            <PayloadView content={prettyJson(tool.input ?? {})} className="json payload-pre" />
            <div className="muted">Output</div>
            <PayloadView content={prettyJson(tool.output ?? {})} className="json payload-pre" />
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
                <PayloadView content={prettyJson(ev.attributes ?? {})} className="json payload-pre" />
              </article>
            ))}
          </div>
        )}
        {tab === "raw" && (
          <div>
            <div className="payload-view-actions">
              <CopyButton text={attrsJson} label="Copy JSON" />
            </div>
            <PayloadView content={attrsJson} showCopy={false} className="json payload-pre" />
          </div>
        )}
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
